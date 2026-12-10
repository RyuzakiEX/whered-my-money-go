-- M5-B06 — copy one period's budgets into another, in one statement.
--
-- "Copy last month": every budget of p_from becomes a budget of p_to with the
-- same category and amount. A category already budgeted in p_to is SKIPPED
-- rather than failing the whole copy (`on conflict ... do nothing` on
-- budgets_unique_period), so running it twice copies nothing the second time.
-- One SQL statement is one transaction: the copy lands whole or not at all.
--
-- Only budgets that can still be valid are copied: those in p_currency (the
-- profile's, chosen by the action — a budget set before a currency change is
-- not carried into the new currency) on an active expense category. Everything
-- else counts as skipped, so copied + skipped = the source period's budgets.
--
-- Security invoker (the default): the caller's RLS applies, so the source rows
-- are the caller's own, and the insert passes the same cross-table policy and
-- expense-only trigger as any other budget write. The explicit auth.uid()
-- filters keep (user_id, period_start) in play. Which periods may be written
-- (this month or next) is the action's rule, decided in the user's timezone.
create function public.copy_budgets(
  p_from date,
  p_to date,
  p_currency text
)
returns jsonb
language sql
volatile
set search_path = ''
as $$
  with source as (
    select b.category_id, b.amount_minor
      from public.budgets b
      join public.categories c on c.id = b.category_id
     where b.user_id = (select auth.uid())
       and b.period_start = p_from
       and b.currency = p_currency
       and c.type = 'expense'
       and c.archived_at is null
  ),
  inserted as (
    insert into public.budgets
      (user_id, category_id, amount_minor, currency, period, period_start)
    select (select auth.uid()), s.category_id, s.amount_minor, p_currency,
           'monthly', p_to
      from source s
    on conflict on constraint budgets_unique_period do nothing
    returning 1
  )
  select pg_catalog.jsonb_build_object(
    'copied', (select count(*) from inserted),
    'skipped',
      (select count(*)
         from public.budgets b
        where b.user_id = (select auth.uid())
          and b.period_start = p_from)
      - (select count(*) from inserted)
  );
$$;

comment on function public.copy_budgets(date, date, text) is
  'M5-B06: copies the caller''s budgets of p_from into p_to, skipping any '
  'category already budgeted there, in another currency, or no longer an '
  'active expense category. Returns {copied, skipped}. Security invoker.';

revoke execute on function public.copy_budgets(date, date, text) from public, anon;
grant execute on function public.copy_budgets(date, date, text) to authenticated;
