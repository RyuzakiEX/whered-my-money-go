-- M4-B03 — the dashboard's sums, in one call.
--
-- SQL sums rows; TypeScript makes judgements (docs/adr/0003). This returns
-- totals only, and lib/core turns them into the dashboard's figures, the
-- cash-flow series and the category shares. Fetching raw rows instead would
-- move thousands of rows per request, and PostgREST caps a response at
-- max_rows (1,000), silently: a truncated fetch is a wrong total, not an
-- error. One jsonb value is one row, so no cap applies.
--
-- Actuals only, as everywhere: transfers and rows dated after p_today are
-- excluded (docs/domain/safe-to-spend.md#the-mvp-degradation-path). p_today is
-- passed in rather than recomputed here, so every figure in one summary uses
-- the same date the caller used to choose its periods.
--
-- Each total is grouped by currency too. The profile has one currency, but
-- lib/core still checks, so a stray row in another currency throws instead of
-- being added to pesos (docs/domain/money-and-rounding.md#single-currency-per-user).
--
-- Security invoker (the default): the caller's RLS applies to transactions
-- and categories, and the explicit auth.uid() filter keeps the index on
-- (user_id, occurred_on) in play. Not inlined anywhere, so `set search_path`
-- costs nothing and is set, per rls-policies.md.
create function public.dashboard_totals(
  p_today date,
  p_range_from date,
  p_range_to date,
  p_period_start date,
  p_period_end date,
  p_prior_start date,
  p_prior_end date
)
returns jsonb
language sql
stable
set search_path = ''
as $$
  with actual as (
    select t.occurred_on, t.type, t.category_id, t.amount_minor, t.currency
      from public.transactions t
     where t.user_id = (select auth.uid())
       and t.type <> 'transfer'
       and t.occurred_on <= p_today
       and t.occurred_on >= least(p_range_from, p_period_start, p_prior_start)
       and t.occurred_on <= greatest(p_range_to, p_period_end, p_prior_end)
  )
  select pg_catalog.jsonb_build_object(
    -- Cash flow: one row per day, type and currency in the chart's range.
    'daily', coalesce((
      select pg_catalog.jsonb_agg(d order by d.occurred_on, d.type)
        from (
          select a.occurred_on, a.type, a.currency, sum(a.amount_minor) as amount_minor
            from actual a
           where a.occurred_on between p_range_from and p_range_to
           group by a.occurred_on, a.type, a.currency
        ) d
    ), '[]'::jsonb),
    -- The monthly tiles: this period and the prior one, by type.
    'periods', coalesce((
      select pg_catalog.jsonb_agg(m order by m.period, m.type)
        from (
          select case when a.occurred_on >= p_period_start then 'current' else 'prior' end as period,
                 a.type, a.currency, sum(a.amount_minor) as amount_minor
            from actual a
           where (a.occurred_on between p_period_start and p_period_end)
              or (a.occurred_on between p_prior_start and p_prior_end)
           group by 1, a.type, a.currency
        ) m
    ), '[]'::jsonb),
    -- The breakdown: this period's spending per category, with what a slice
    -- needs to label itself. A null category is the uncategorised slice.
    'categories', coalesce((
      select pg_catalog.jsonb_agg(c order by c.category_id)
        from (
          select a.category_id, k.name, k.color, k.icon, a.currency,
                 sum(a.amount_minor) as amount_minor
            from actual a
            left join public.categories k on k.id = a.category_id
           where a.type = 'expense'
             and a.occurred_on between p_period_start and p_period_end
           group by a.category_id, k.name, k.color, k.icon, a.currency
        ) c
    ), '[]'::jsonb)
  );
$$;

comment on function public.dashboard_totals(date, date, date, date, date, date, date) is
  'M4-B03: actual income/expense sums for the dashboard — per day in the range, '
  'per period (current, prior), per category in the current period. Transfers '
  'and rows after p_today excluded. Security invoker: RLS applies.';

revoke execute on function public.dashboard_totals(date, date, date, date, date, date, date)
  from public, anon;
grant execute on function public.dashboard_totals(date, date, date, date, date, date, date)
  to authenticated;
