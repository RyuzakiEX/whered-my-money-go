-- M5-B01 — monthly category budgets (spec §11).
--
-- RLS is enabled two migrations on, in the same PR: a table without policies
-- must never exist on main (docs/ops/database-migrations.md#naming).
--
-- Columns per docs/architecture/data-model.md#budgets. Budgets are per-period
-- rows, not one row edited each month, so "did I stay within budget in July?"
-- stays answerable.

-- Monthly is the only MVP period. An enum, not a boolean, so weekly and yearly
-- are an `alter type ... add value` later, not a column change
-- (data-model.md#enums).
create type public.budget_period as enum (
  'monthly'
);

create table public.budgets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,

  -- CASCADE, unlike transactions: a budget for a deleted category means
  -- nothing, and unlike a transaction it records no historical fact.
  category_id uuid not null references public.categories (id) on delete cascade,

  -- The limit, in integer minor units. Positive: a zero budget would make
  -- percentUsed undefined (docs/domain/budget-forecasting.md#edge-cases), and
  -- a zero budget is a deleted one.
  amount_minor bigint not null,

  -- What the limit is counted in (data-model.md#7). Progress refuses to
  -- compare it with spending in another currency rather than add them.
  currency char(3) not null,

  period public.budget_period not null default 'monthly',

  -- Which month (the period instance). Spec §22 has `period` but no instance,
  -- which leaves "this month's Food budget" unrepresentable.
  period_start date not null,

  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),

  constraint budgets_amount_positive
    check (amount_minor > 0),

  -- The profile allowlist, as accounts_currency_allowed.
  constraint budgets_currency_allowed
    check (currency in ('PHP', 'USD', 'EUR', 'JPY')),

  -- Makes budgets_unique_period meaningful: without it 2026-09-01 and
  -- 2026-09-15 would be two September budgets.
  constraint budgets_period_start_is_month_start
    check (period <> 'monthly' or pg_catalog.date_trunc('month', period_start)::date = period_start),

  -- One budget per category per period. In the database, because a racing
  -- double submit would otherwise create the second one.
  constraint budgets_unique_period
    unique (user_id, category_id, period_start)
);

comment on table public.budgets is
  'Spec §11 budgets: a spending limit per expense category per period. One row per period instance.';

comment on column public.budgets.amount_minor is
  'The limit, positive, in integer minor units of `currency` (docs/domain/money-and-rounding.md).';

comment on column public.budgets.period_start is
  'The first day of the budgeted month (a calendar date). Additive to spec §22, which has no period instance.';

-- "This month's budgets": every budget page and dashboard budget-health render.
create index budgets_user_period_idx
  on public.budgets (user_id, period_start);

-- The category cascade and the category type lock look budgets up by category;
-- the unique index leads with user_id, so it cannot serve them.
create index budgets_category_idx
  on public.budgets (category_id);

create trigger budgets_set_updated_at
  before update on public.budgets
  for each row execute function public.set_updated_at();
