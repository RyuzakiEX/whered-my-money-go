-- M8-B04 — recurring rules (spec §15), and the link from a payment to the
-- occurrence it settles.
--
-- RLS is enabled two migrations on, in the same PR: a table without policies
-- must never exist on main (docs/ops/database-migrations.md#naming).
--
-- Columns per docs/architecture/data-model.md#recurring_transactions. A rule
-- is an intention, not history: it moves no balance. What it projects is
-- computed by lib/core/recurrence and never stored.

-- Spec §15's list, exactly. lib/core/recurrence's FREQUENCIES must match.
create type public.recurrence_frequency as enum (
  'weekly',
  'biweekly',
  'monthly',
  'quarterly',
  'yearly'
);

create table public.recurring_transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,

  -- CASCADE, unlike transactions' RESTRICT: a rule for an account that is gone
  -- predicts nothing.
  account_id uuid not null references public.accounts (id) on delete cascade,
  category_id uuid references public.categories (id) on delete set null,

  type public.transaction_type not null,
  -- Integer minor units, ALWAYS positive; the sign comes from `type`.
  amount_minor bigint not null,
  currency char(3) not null,
  description text,

  frequency public.recurrence_frequency not null,
  -- The anchor: every occurrence is computed from it.
  start_on date not null,
  next_on date,
  -- The last date the rule may fire, inclusive. Null is open-ended.
  end_on date,
  is_active boolean not null default true,

  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),

  -- 9007199254740991 is JavaScript's largest exact integer (20261227090000).
  constraint recurring_amount_positive
    check (amount_minor between 1 and 9007199254740991),
  -- The profile allowlist, as accounts_currency_allowed.
  constraint recurring_currency_allowed
    check (currency in ('PHP', 'USD', 'EUR', 'JPY')),
  -- A recurring transfer is out of scope: half-supporting it is worse than not.
  constraint recurring_no_transfers
    check (type <> 'transfer'),
  constraint recurring_description_length
    check (description is null or pg_catalog.char_length(description) <= 200),
  constraint recurring_end_after_start
    check (end_on is null or end_on >= start_on),
  -- Also refuses 'infinity', a valid date in Postgres and nowhere else.
  constraint recurring_dates_range
    check (
      start_on between '2000-01-01' and '2099-12-31'
      and (next_on is null or next_on between '2000-01-01' and '2099-12-31')
      and (end_on is null or end_on between '2000-01-01' and '2099-12-31')
    )
);

comment on table public.recurring_transactions is
  'Spec §15 recurring rules. Occurrences are computed (lib/core/recurrence), never stored.';

comment on column public.recurring_transactions.start_on is
  'Spec §15 start_date. The anchor: a rule on the 31st fires on Feb 28 and returns to Mar 31.';

comment on column public.recurring_transactions.next_on is
  'A CACHE of the next occurrence, for cheap querying; null once ended or while '
  'paused. Recompute it from start_on and frequency. Never advance it by adding a '
  'month to itself: that turns the 31st into the 28th for good '
  '(docs/domain/recurrence.md).';

create index recurring_next_on_idx
  on public.recurring_transactions (user_id, next_on)
  where next_on is not null and is_active;

-- The account's CASCADE and the category's SET NULL look rules up by these.
create index recurring_account_idx
  on public.recurring_transactions (account_id);
create index recurring_category_idx
  on public.recurring_transactions (category_id)
  where category_id is not null;

create trigger recurring_set_updated_at
  before update on public.recurring_transactions
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Which occurrence a transaction settles. Nullable with no default, so the
-- table is not rewritten, and the deployed app, which writes neither, is
-- unaffected.
-- ---------------------------------------------------------------------------
alter table public.transactions
  -- SET NULL: deleting a rule keeps the payments. They are history.
  add column recurring_transaction_id uuid
    references public.recurring_transactions (id) on delete set null,
  add column recurring_occurrence_on date,
  -- One way only: deleting the rule clears the reference and leaves the date.
  add constraint transactions_occurrence_named
    check (recurring_transaction_id is null or recurring_occurrence_on is not null),
  add constraint transactions_occurrence_range
    check (recurring_occurrence_on between '2000-01-01' and '2099-12-31');

comment on column public.transactions.recurring_occurrence_on is
  'The date of the occurrence this settles, which is not always the day it was '
  'paid: rent due Oct 1 and paid Sep 30 names Oct 1 (docs/domain/recurrence.md#deduplication).';

-- The dedupe's read, and the rule's SET NULL.
create index transactions_recurring_idx
  on public.transactions (recurring_transaction_id, recurring_occurrence_on)
  where recurring_transaction_id is not null;
