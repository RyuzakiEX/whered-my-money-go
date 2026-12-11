-- M5-B05 — a period's spend per category, in one call.
--
-- The budget page needs every budgeted category's actual spend, and every
-- unbudgeted category that has spending, for one period. Summing in SQL keeps
-- that one round trip however many budgets or transactions there are; fetching
-- the rows instead would hit PostgREST's max_rows cap (1,000), which truncates
-- silently — a wrong total, not an error (same reasoning as dashboard_totals).
--
-- SQL sums; lib/core judges (ADR-0003). The sums are fed to
-- budgetSpentByCategory and computeBudgetProgress, the functions the unit
-- tests pin.
--
-- Actuals only: expenses dated inside the period and on or before p_today.
-- Transfers have no category and are excluded by type anyway; income is never
-- budget spend; uncategorised spending has no budget to count against.
-- p_today is passed in, so the figures use the same date the caller used to
-- choose the period (docs/domain/budget-forecasting.md#period-arithmetic).
--
-- Grouped by currency too, so a stray row in another currency reaches lib/core
-- and throws instead of being added to pesos.
--
-- Security invoker (the default): the caller's RLS applies to transactions and
-- categories, and the explicit auth.uid() filter keeps the (user_id,
-- occurred_on) index in play.
create function public.budget_spend(
  p_period_start date,
  p_period_end date,
  p_today date
)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce((
    select pg_catalog.jsonb_agg(s order by s.category_id, s.currency)
      from (
        select t.category_id, k.name, k.color, k.icon, k.archived_at,
               t.currency, sum(t.amount_minor) as amount_minor
          from public.transactions t
          join public.categories k on k.id = t.category_id
         where t.user_id = (select auth.uid())
           and t.type = 'expense'
           and t.occurred_on between p_period_start and p_period_end
           and t.occurred_on <= p_today
         group by t.category_id, k.name, k.color, k.icon, k.archived_at, t.currency
      ) s
  ), '[]'::jsonb);
$$;

comment on function public.budget_spend(date, date, date) is
  'M5-B05: actual expense sums per category and currency for one period, up '
  'to p_today. Uncategorised rows, income and transfers excluded. Security '
  'invoker: RLS applies.';

revoke execute on function public.budget_spend(date, date, date) from public, anon;
grant execute on function public.budget_spend(date, date, date) to authenticated;
