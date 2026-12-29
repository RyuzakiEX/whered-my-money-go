-- M8-B04 — what a check constraint cannot see, because it is in another table.
-- The same rules every other user-owned table follows, for a new kind of row:
--
--   1. a rule's category has the rule's type     (as transactions, M3-B03)
--   2. a rule is in its account's currency       (as transactions, 20261227090000)
--   3. a payment has its rule's type
--   4. a paid rule keeps its type, start date and frequency
--   5. a row limit per user                      (as every table, 20261227090000)
--
-- None is security definer: each runs as the caller and answers nothing about
-- a row the caller cannot see. Another user's row is left to the policies.
-- Each reads the other row `for share`, so the two halves of a rule cannot
-- pass each other under READ COMMITTED (20261206090000 explains the race).

-- ---------------------------------------------------------------------------
-- 1 and 2. AFTER, so the table's own checks and the policies answer first.
-- ---------------------------------------------------------------------------
create function public.recurring_matches_category_and_account()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_category_type public.category_type;
  v_currency char(3);
begin
  select c.type into v_category_type
    from public.categories c where c.id = new.category_id for share;
  if found and v_category_type::text <> new.type::text then
    raise exception 'rule type % does not match category type % (category %)',
        new.type, v_category_type, new.category_id
      using errcode = 'check_violation',
            constraint = 'recurring_category_type_matches',
            table = 'recurring_transactions',
            schema = 'public';
  end if;

  select a.currency into v_currency
    from public.accounts a where a.id = new.account_id for share;
  if found and new.currency <> v_currency then
    raise exception 'a rule must be in its account''s currency; account % is %, not %',
        new.account_id, v_currency, new.currency
      using errcode = 'check_violation',
            constraint = 'recurring_currency_matches_account',
            table = 'recurring_transactions',
            schema = 'public';
  end if;
  return null;
end;
$$;

comment on function public.recurring_matches_category_and_account() is
  'Enforces recurring_category_type_matches and recurring_currency_matches_account. Not security definer.';

revoke execute on function public.recurring_matches_category_and_account()
  from public, anon, authenticated;

create trigger recurring_matches_category_and_account
  after insert or update of type, category_id, account_id, currency
  on public.recurring_transactions
  for each row execute function public.recurring_matches_category_and_account();

-- The other halves. Second triggers rather than longer copies of the two
-- functions that already guard transactions and budgets.
create function public.recurring_locks_category_type()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if exists (
    select 1 from public.recurring_transactions r where r.category_id = new.id
  ) then
    raise exception 'category type cannot change while recurring rules use it (category %)', new.id
      using errcode = 'check_violation',
            constraint = 'categories_type_locked_when_used',
            table = 'categories',
            schema = 'public';
  end if;
  return new;
end;
$$;

comment on function public.recurring_locks_category_type() is
  'categories_type_locked_when_used, for recurring rules. Not security definer.';

revoke execute on function public.recurring_locks_category_type()
  from public, anon, authenticated;

create trigger recurring_locks_category_type
  before update of type on public.categories
  for each row
  when (old.type is distinct from new.type)
  execute function public.recurring_locks_category_type();

create function public.recurring_locks_account_currency()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if exists (
    select 1 from public.recurring_transactions r where r.account_id = new.id
  ) then
    raise exception 'account currency cannot change while it has recurring rules (account %)', new.id
      using errcode = 'check_violation',
            constraint = 'recurring_currency_matches_account',
            table = 'accounts',
            schema = 'public';
  end if;
  return new;
end;
$$;

comment on function public.recurring_locks_account_currency() is
  'The other half of recurring_currency_matches_account. Not security definer.';

revoke execute on function public.recurring_locks_account_currency()
  from public, anon, authenticated;

create trigger recurring_locks_account_currency
  before update of currency on public.accounts
  for each row
  when (old.currency is distinct from new.currency)
  execute function public.recurring_locks_account_currency();

-- ---------------------------------------------------------------------------
-- 3. Income cannot settle a bill, and a transfer settles nothing.
-- ---------------------------------------------------------------------------
create function public.transactions_match_recurring_rule()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_type public.transaction_type;
begin
  select r.type into v_type
    from public.recurring_transactions r
   where r.id = new.recurring_transaction_id
     for share;
  if found and v_type <> new.type then
    raise exception 'a % cannot settle a recurring % (rule %)',
        new.type, v_type, new.recurring_transaction_id
      using errcode = 'check_violation',
            constraint = 'transactions_match_recurring_rule',
            table = 'transactions',
            schema = 'public';
  end if;
  return null;
end;
$$;

comment on function public.transactions_match_recurring_rule() is
  'Enforces transactions_match_recurring_rule: a payment has its rule''s type. Not security definer.';

revoke execute on function public.transactions_match_recurring_rule()
  from public, anon, authenticated;

-- WHEN: an ordinary transaction costs nothing.
create trigger transactions_match_recurring_rule
  after insert or update of recurring_transaction_id, type on public.transactions
  for each row
  when (new.recurring_transaction_id is not null)
  execute function public.transactions_match_recurring_rule();

-- ---------------------------------------------------------------------------
-- 4. The dedupe matches a payment to its bill by the rule's period, computed
-- from start_on and frequency. Change either after a payment and it settles a
-- different bill: a weekly payment naming Sep 7 would settle all of September
-- once the rule became monthly (docs/domain/recurrence.md#period-keys).
-- ---------------------------------------------------------------------------
create function public.recurring_schedule_locked_when_paid()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if exists (
    select 1 from public.transactions t where t.recurring_transaction_id = new.id
  ) then
    raise exception 'a paid rule keeps its type, start date and frequency (rule %)', new.id
      using errcode = 'check_violation',
            constraint = 'recurring_schedule_locked_when_paid',
            table = 'recurring_transactions',
            schema = 'public';
  end if;
  return new;
end;
$$;

comment on function public.recurring_schedule_locked_when_paid() is
  'Enforces recurring_schedule_locked_when_paid. Not security definer: the transactions policies let only a rule''s owner pay it, so the caller sees every payment.';

revoke execute on function public.recurring_schedule_locked_when_paid()
  from public, anon, authenticated;

create trigger recurring_schedule_locked_when_paid
  before update of type, start_on, frequency on public.recurring_transactions
  for each row
  when (
    (old.type, old.start_on, old.frequency)
      is distinct from (new.type, new.start_on, new.frequency)
  )
  execute function public.recurring_schedule_locked_when_paid();

-- ---------------------------------------------------------------------------
-- 5. 200 weekly rules over the timeline's 90 days are 2,600 occurrences: this
-- is also what bounds the expansion (M8-B06).
-- ---------------------------------------------------------------------------
create trigger recurring_limit_rows
  after insert on public.recurring_transactions referencing new table as new_rows
  for each statement execute function public.limit_rows_per_user(200, 20);
