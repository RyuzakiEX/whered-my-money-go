-- Audit of 2026-12-27 — bound what a signed-in user can write directly.
--
-- The anon key is public, so anyone with an account can POST to PostgREST and
-- skip the app's validation. RLS keeps them to their own rows but says nothing
-- about how many, how big, or whether they make sense: the audit wrote 20,000
-- rows in under two seconds and a 2 MB audit entry, and could have filled the
-- database for everyone. This repeats the app's own limits where they cannot
-- be skipped:
--
--   1. sizes and ranges    the values lib/validation already enforces
--   2. account currency    a transaction is in its account's currency
--   3. row limits          far above real use, low enough to protect the disk
--   4. demo accounts       stay temporary
--
-- Expand-only: the deployed app already writes nothing these refuse.

-- ---------------------------------------------------------------------------
-- 1. Sizes and ranges.
--
-- 9007199254740991 is JavaScript's largest exact integer. A larger amount
-- would be rounded when the app reads it, and shown as a wrong figure.
-- `between` on dates also refuses 'infinity', which is a valid date in
-- Postgres and in nothing that reads it.
-- ---------------------------------------------------------------------------
alter table public.accounts
  -- The older check trims first, so padding was unlimited.
  add constraint accounts_name_size
    check (pg_catalog.char_length(name) <= 60),
  add constraint accounts_opening_balance_range
    check (opening_balance_minor between -9007199254740991 and 9007199254740991);

alter table public.categories
  add constraint categories_name_size
    check (pg_catalog.char_length(name) <= 40);

alter table public.profiles
  add constraint profiles_display_name_size
    check (pg_catalog.char_length(display_name) <= 80);

alter table public.transactions
  add constraint transactions_amount_range
    check (amount_minor <= 9007199254740991),
  add constraint transactions_occurred_on_range
    check (occurred_on between '2000-01-01' and '2099-12-31');

alter table public.budgets
  add constraint budgets_amount_range
    check (amount_minor <= 9007199254740991),
  add constraint budgets_period_start_range
    check (period_start between '2000-01-01' and '2099-12-31');

alter table public.goals
  add constraint goals_name_size
    check (pg_catalog.char_length(name) <= 80),
  add constraint goals_target_range
    check (target_amount_minor <= 9007199254740991),
  add constraint goals_monthly_target_range
    check (monthly_target_minor <= 9007199254740991),
  add constraint goals_target_date_range
    check (target_date between '2000-01-01' and '2099-12-31');

alter table public.goal_contributions
  add constraint goal_contributions_amount_range
    check (amount_minor <= 9007199254740991),
  add constraint goal_contributions_occurred_on_range
    check (occurred_on between '2000-01-01' and '2099-12-31');

alter table public.audit_log
  add constraint audit_log_sizes
    check (
      pg_catalog.octet_length(metadata::text) <= 4096
      and pg_catalog.char_length(entity_type) <= 80
      and pg_catalog.char_length(ip_hash) <= 128
    );

-- ---------------------------------------------------------------------------
-- 2. A transaction is in its account's currency. A balance is a plain sum of
-- the account's rows, so one $100 row in a ₱ account makes it wrong. The same
-- two halves as goal_contributions_currency_matches_goal (20261213090200):
-- the row must match, and the account cannot change under its rows. AFTER, so
-- the table's own checks (the currency allowlist) answer first.
-- ---------------------------------------------------------------------------
create function public.transactions_currency_matches_account()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_currency char(3);
begin
  select a.currency into v_currency
    from public.accounts a
   where a.id = new.account_id
     for share;

  -- Not visible: another user's account, or none. The insert policy and the
  -- foreign key answer that.
  if found and new.currency <> v_currency then
    raise exception 'a transaction must be in its account''s currency; account % is %, not %',
        new.account_id, v_currency, new.currency
      using errcode = 'check_violation',
            constraint = 'transactions_currency_matches_account',
            table = 'transactions',
            schema = 'public';
  end if;
  return new;
end;
$$;

comment on function public.transactions_currency_matches_account() is
  'Enforces transactions_currency_matches_account. Not security definer.';

revoke execute on function public.transactions_currency_matches_account()
  from public, anon, authenticated;

create trigger transactions_currency_matches_account
  after insert or update of account_id, currency on public.transactions
  for each row execute function public.transactions_currency_matches_account();

create function public.accounts_currency_locked_when_used()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if exists (select 1 from public.transactions t where t.account_id = new.id) then
    raise exception 'account currency cannot change while it has transactions (account %)', new.id
      using errcode = 'check_violation',
            constraint = 'transactions_currency_matches_account',
            table = 'accounts',
            schema = 'public';
  end if;
  return new;
end;
$$;

comment on function public.accounts_currency_locked_when_used() is
  'The other half of transactions_currency_matches_account. Not security definer.';

revoke execute on function public.accounts_currency_locked_when_used()
  from public, anon, authenticated;

create trigger accounts_currency_locked_when_used
  before update of currency on public.accounts
  for each row
  when (old.currency is distinct from new.currency)
  execute function public.accounts_currency_locked_when_used();

-- ---------------------------------------------------------------------------
-- 3. Row limits. Arguments: the limit for a registered user, then for a demo.
--
-- After each statement, so one bulk insert is counted once and as a whole.
-- The count stops one past the limit, so it stays an index scan with a bound.
--
-- The lock, per user and table, is held to the end of the transaction. An
-- uncommitted insert is invisible to others, so without it twenty parallel
-- bulk inserts would each see only their own rows and all pass. It delays
-- only the same user's other inserts into the same table.
-- ---------------------------------------------------------------------------
create function public.limit_rows_per_user()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_limit integer := case
    when coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false)
    then tg_argv[1]::integer
    else tg_argv[0]::integer
  end;
  v_user uuid;
  v_rows integer;
begin
  for v_user in
    select distinct n.user_id from new_rows n where n.user_id is not null
  loop
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(tg_table_name || ':' || v_user::text, 0));
    execute pg_catalog.format(
      'select pg_catalog.count(*) from (select 1 from public.%I r where r.user_id = $1 limit $2) s',
      tg_table_name)
      into v_rows
      using v_user, v_limit + 1;
    if v_rows > v_limit then
      raise exception 'too many rows in %: the limit is %', tg_table_name, v_limit
        using errcode = '53400', table = tg_table_name, schema = 'public';
    end if;
  end loop;
  return null;
end;
$$;

comment on function public.limit_rows_per_user() is
  'Refuses an insert that takes a user past the row limit given to its trigger (registered, demo). Not security definer: it counts the caller''s own rows.';

revoke execute on function public.limit_rows_per_user()
  from public, anon, authenticated;

create trigger accounts_limit_rows
  after insert on public.accounts referencing new table as new_rows
  for each statement execute function public.limit_rows_per_user(200, 20);
create trigger categories_limit_rows
  after insert on public.categories referencing new table as new_rows
  for each statement execute function public.limit_rows_per_user(500, 60);
create trigger transactions_limit_rows
  after insert on public.transactions referencing new table as new_rows
  for each statement execute function public.limit_rows_per_user(50000, 2000);
create trigger budgets_limit_rows
  after insert on public.budgets referencing new table as new_rows
  for each statement execute function public.limit_rows_per_user(10000, 200);
create trigger goals_limit_rows
  after insert on public.goals referencing new table as new_rows
  for each statement execute function public.limit_rows_per_user(200, 20);
create trigger goal_contributions_limit_rows
  after insert on public.goal_contributions referencing new table as new_rows
  for each statement execute function public.limit_rows_per_user(10000, 200);
create trigger audit_log_limit_rows
  after insert on public.audit_log referencing new table as new_rows
  for each statement execute function public.limit_rows_per_user(10000, 200);

-- ---------------------------------------------------------------------------
-- 4. A demo account stays one. Calling Auth directly, a visitor could attach
-- an email and keep a demo for good, outside the 300-demo cap and the 24-hour
-- cleanup. The app offers no such step; real accounts come from sign-up.
-- ---------------------------------------------------------------------------
create function public.demo_users_stay_temporary()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'a demo account cannot be made permanent; sign up instead'
    using errcode = '42501';
end;
$$;

comment on function public.demo_users_stay_temporary() is
  'Refuses to turn an anonymous user into a registered one (audit 2026-12-27).';

revoke execute on function public.demo_users_stay_temporary()
  from public, anon, authenticated;

create trigger demo_users_stay_temporary
  before update on auth.users
  for each row
  when (
    old.is_anonymous
    and (
      not new.is_anonymous
      or coalesce(new.email, '') is distinct from coalesce(old.email, '')
      or coalesce(new.phone, '') is distinct from coalesce(old.phone, '')
    )
  )
  execute function public.demo_users_stay_temporary();
