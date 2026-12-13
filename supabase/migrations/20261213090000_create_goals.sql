-- M6-B01 — savings goals (spec §13).
--
-- RLS is enabled three migrations on, in the same PR: a table without
-- policies must never exist on main (docs/ops/database-migrations.md#naming).
--
-- Columns per docs/architecture/data-model.md#goals. There is deliberately NO
-- current_amount column, although spec §22 lists one: a goal's saved amount
-- is the sum of its goal_contributions, derived on read, for the same reason
-- an account's balance is (data-model.md#derived-views, decision 6). A stored
-- running total drifts from the contribution ledger, and then every figure
-- built on it is wrong.

-- data-model.md#enums. `achieved` is a goal reached; `archived` one put away
-- (spec §13 has no "abandon" verb); `paused` keeps a goal visible without
-- reserving money in Safe to Spend (docs/domain/goal-projection.md).
create type public.goal_status as enum (
  'active',
  'paused',
  'achieved',
  'archived'
);

create table public.goals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,

  name text not null,

  -- Spec §22 target_amount, in integer minor units of `currency`.
  target_amount_minor bigint not null,

  -- What the target is counted in (data-model.md#7). Contributions must be in
  -- the same currency (goal_contributions_currency_matches_goal).
  currency char(3) not null,

  -- Nullable: "save ₱100,000 eventually" is a real goal. Not required to be in
  -- the future: a user may be behind, and the projection says so.
  target_date date,

  -- A monthly amount the user commits to, overriding the requirement derived
  -- from target_date (goal-projection.md#the-two-contribution-figures). Null
  -- means "derive it"; an explicit 0 means "not contributing right now".
  monthly_target_minor bigint,

  status public.goal_status not null default 'active',

  -- The account holding the money, if the user says (data-model.md#goals).
  -- SET NULL: deleting the account must not delete the goal.
  account_id uuid references public.accounts (id) on delete set null,

  -- When contributions first reached the target: a moment, not a running
  -- total, so a later withdrawal does not erase it. Written by M6-B06.
  achieved_at timestamptz,

  display_order smallint not null default 0,

  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),

  constraint goals_name_length
    check (pg_catalog.char_length(pg_catalog.btrim(name)) between 1 and 80),

  -- A zero target has no meaning: progress would divide by it.
  constraint goals_target_positive
    check (target_amount_minor > 0),

  -- The profile allowlist, as accounts_currency_allowed.
  constraint goals_currency_allowed
    check (currency in ('PHP', 'USD', 'EUR', 'JPY')),

  constraint goals_monthly_target_non_negative
    check (monthly_target_minor is null or monthly_target_minor >= 0)
);

comment on table public.goals is
  'Spec §13 savings goals. The saved amount is derived from goal_contributions, never stored.';

comment on column public.goals.target_amount_minor is
  'The target, positive, in integer minor units of `currency` (docs/domain/money-and-rounding.md).';

comment on column public.goals.monthly_target_minor is
  'A committed monthly contribution, overriding the derived requirement; null derives it (docs/domain/goal-projection.md).';

-- One goal per name per user, case-insensitively: two "Japan Trip" goals
-- would be indistinguishable in a picker. An index, as accounts_unique_name.
create unique index goals_unique_name
  on public.goals (user_id, pg_catalog.lower(name));

-- "The active goals": the goals page, the dashboard widget, and PlannedSavings.
create index goals_user_status_idx
  on public.goals (user_id, status);

-- The account's SET NULL cascade looks goals up by account.
create index goals_account_idx
  on public.goals (account_id)
  where account_id is not null;

create trigger goals_set_updated_at
  before update on public.goals
  for each row execute function public.set_updated_at();
