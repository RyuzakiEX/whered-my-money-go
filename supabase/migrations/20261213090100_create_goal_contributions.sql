-- M6-B01 — contributions to a savings goal (spec §13 "Add contributions").
--
-- Not in spec §22: the table exists because a stored current_amount cannot
-- say WHEN money was set aside, and the projected completion date (spec §13)
-- is a function of that history (data-model.md, decision 6). A goal's saved
-- amount is sum(amount_minor) over these rows.

create table public.goal_contributions (
  id uuid primary key default gen_random_uuid(),

  -- Denormalized from goals so the select policy is one indexed column rather
  -- than a join. The write policies still verify goal_id (M6-B02).
  user_id uuid not null references auth.users (id) on delete cascade,

  -- CASCADE: a contribution means nothing without its goal.
  goal_id uuid not null references public.goals (id) on delete cascade,

  -- Positive: a withdrawal is a separate concern, not a negative
  -- contribution (data-model.md#goal_contributions).
  amount_minor bigint not null,

  -- Must equal the goal's currency (goal_contributions_currency_matches_goal):
  -- the saved amount is a plain sum, and a sum across currencies is wrong.
  currency char(3) not null,

  -- When the money was set aside: a calendar date in the user's timezone,
  -- supplied by the app. No default: the database's current_date is UTC's.
  occurred_on date not null,

  note text,

  -- The ledger entry that moved the money, when there is one. SET NULL:
  -- deleting the transaction must not silently reduce the goal's progress.
  transaction_id uuid references public.transactions (id) on delete set null,

  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),

  constraint goal_contributions_amount_positive
    check (amount_minor > 0),

  constraint goal_contributions_currency_allowed
    check (currency in ('PHP', 'USD', 'EUR', 'JPY')),

  constraint goal_contributions_note_length
    check (note is null or pg_catalog.char_length(note) <= 200)
);

comment on table public.goal_contributions is
  'Spec §13 goal contributions. A goal''s saved amount is their sum; their dates drive the projection.';

comment on column public.goal_contributions.amount_minor is
  'Always positive, in integer minor units of `currency`, which equals the goal''s.';

-- A goal's history in date order: its saved amount, and the trailing-window
-- contribution rate behind the projected completion date.
create index goal_contributions_goal_occurred_idx
  on public.goal_contributions (goal_id, occurred_on);

-- "Contributed this month" across all of a user's goals (PlannedSavings).
create index goal_contributions_user_occurred_idx
  on public.goal_contributions (user_id, occurred_on);

-- The transaction's SET NULL cascade looks contributions up by transaction.
create index goal_contributions_transaction_idx
  on public.goal_contributions (transaction_id)
  where transaction_id is not null;

create trigger goal_contributions_set_updated_at
  before update on public.goal_contributions
  for each row execute function public.set_updated_at();
