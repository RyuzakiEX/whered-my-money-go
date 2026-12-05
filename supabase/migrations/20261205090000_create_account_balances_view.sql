-- M2-B02 (moved to M3) — each account's current balance, derived from the
-- ledger and never stored (docs/adr/0007-derived-account-balances.md).
--
-- Ordered after M3-B03: it reads public.transactions.
--
-- current balance = opening_balance_minor
--                 + income − expense
--                 ± each transfer leg, by that leg's transfer_direction
--
-- counting only ACTUAL transactions: occurred_on <= the owner's today. A
-- scheduled bill must not reduce the balance and also appear in Safe to
-- Spend's upcoming expenses, or it is counted twice
-- (docs/domain/safe-to-spend.md#the-mvp-degradation-path).

create view public.account_balances
  -- Without this the view runs as its owner and bypasses RLS on every table
  -- it reads (docs/architecture/rls-policies.md#views-and-rls). With it, the
  -- caller's accounts_select_own, transactions_select_own and
  -- profiles_select_own apply, and the view needs no policies of its own.
  with (security_invoker = true)
as
select
  a.id       as account_id,
  a.user_id,
  a.currency,
  a.opening_balance_minor
    + coalesce(
        sum(
          case
            when t.type = 'income' then t.amount_minor
            when t.type = 'expense' then -t.amount_minor
            when t.transfer_direction = 'out' then -t.amount_minor
            when t.transfer_direction = 'in' then t.amount_minor
          end
        ),
        0
      )::bigint as current_balance_minor
from public.accounts a
-- "Today" is the owner's calendar date in their own timezone, never the
-- server's UTC current_date: a Manila user's 7am transaction is dated today
-- while UTC is still on yesterday (docs/domain/recurrence.md#the-timezone-rule).
-- Left join, so an account whose profile is unreadable still has a balance;
-- the fallback is the column's own default.
left join public.profiles p
  on p.id = a.user_id
-- The date filter sits in the JOIN, not a WHERE: an account with no actual
-- transactions must still produce a row, carrying its opening balance.
left join public.transactions t
  on t.account_id = a.id
 and t.occurred_on <= (
       pg_catalog.now() at time zone coalesce(p.timezone, 'Asia/Manila')
     )::date
group by a.id;

comment on view public.account_balances is
  'Each account''s current balance: opening balance plus its actual '
  '(occurred_on <= owner''s today) transactions, signed by type and transfer '
  'direction. Derived, never stored (ADR-0007). security_invoker: RLS applies.';

comment on column public.account_balances.current_balance_minor is
  'Integer minor units of `currency`. Negative for a liability that is owed.';

-- The account reads (lib/server/queries/accounts.ts) fetch an account and its
-- balance in ONE round trip: `accounts?select=…,account_balance(…)`. PostgREST
-- embeds only along foreign keys, and a view column sourced from a primary key
-- is not one, so this function declares the join for it — a PostgREST
-- "computed relationship". `rows 1` makes it to-one: an object, not an array.
--
-- Security invoker (the default), so the caller's RLS still applies through
-- the view. Deliberately no `set search_path`: a SET clause stops Postgres
-- inlining a SQL function into the calling query, which would turn one join
-- into a function call per account. Every name is schema-qualified instead,
-- which is what the search_path discipline in rls-policies.md protects; that
-- discipline is mandatory for security definer functions, which this is not.
create function public.account_balance(public.accounts)
returns setof public.account_balances
language sql
stable
rows 1
as $$
  select b.account_id, b.user_id, b.currency, b.current_balance_minor
    from public.account_balances b
   where b.account_id = $1.id
$$;

comment on function public.account_balance(public.accounts) is
  'PostgREST computed relationship: accounts -> account_balances, to-one.';

revoke execute on function public.account_balance(public.accounts) from public, anon;
grant execute on function public.account_balance(public.accounts) to authenticated;
