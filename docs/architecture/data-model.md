# Data Model

> [!IMPORTANT]
> **PLANNED — no migrations exist yet.** This document is the design that
> [M1](../../tasks/backlog/m1-auth-and-profile.md) through
> [M8](../../tasks/backlog/m9-mvp-hardening-and-launch.md) implement, one migration at a time.
> `supabase/migrations/*.sql` is the schema source of truth
> ([ADR-0002](../adr/0002-supabase-cli-migrations-as-schema-source-of-truth.md));
> this file is the reasoning behind it.

**Shape in one sentence:** nine user-scoped tables holding money as positive
`bigint` minor units with sign carried by an enum, where every balance and every
goal total is *derived* rather than stored, because a stored mutable balance is
the one bug this category of app always ships.

Spec §22 gives the initial schema. This document is the physical design derived
from it: exact Postgres types, nullability, constraints, indexes, and the order
migrations create them in. Where a column here does not appear in spec §22, it is
marked **additive infrastructure, not a product change** — it exists to make the
spec's stated features correct or performant, and it changes no product
behaviour.

Related: [system-architecture.md](system-architecture.md) for the runtime
topology, [rls-policies.md](rls-policies.md) for who may read which row,
[../domain/money-and-rounding.md](../domain/money-and-rounding.md) for the
arithmetic rules, and [../domain/safe-to-spend.md](../domain/safe-to-spend.md)
for the formula that drives several of the choices below.

## Contents

- [Entity relationships](#entity-relationships)
- [Key decisions](#key-decisions)
- [Enums](#enums)
- [Tables](#tables)
- [Derived views](#derived-views)
- [Constraints summary](#constraints-summary)
- [Indexes](#indexes)
- [Triggers](#triggers)
- [Migration ordering](#migration-ordering)
- [What is deliberately absent](#what-is-deliberately-absent)

## Entity relationships

```text
                        ┌──────────────────────┐
                        │  auth.users          │  (Supabase Auth, GoTrue)
                        │  id uuid PK          │
                        └──────────┬───────────┘
                                   │ 1:1  (trigger creates profile)
                                   ▼
                        ┌──────────────────────┐
                        │  profiles            │
                        │  id uuid PK/FK       │
                        │  currency, timezone  │
                        └──────────┬───────────┘
                                   │ 1:N  (user_id on every table below)
        ┌──────────────────┬───────┴────────┬──────────────────┐
        ▼                  ▼                ▼                  ▼
┌───────────────┐  ┌───────────────┐  ┌───────────┐  ┌──────────────────┐
│  accounts     │  │  categories   │  │  goals    │  │ recurring_       │
│  id PK        │  │  id PK        │  │  id PK    │  │ transactions     │
│  type         │  │  type         │  │  target   │  │  id PK           │
│  opening_     │  │  (income|     │  │  status   │  │  frequency       │
│  balance_minor│  │   expense)    │  │           │  │  next_on         │
└───┬───────────┘  └───┬───────┬───┘  └─────┬─────┘  └──┬────────────┬──┘
    │                  │       │            │           │            │
    │ N:1              │ N:1   │ 1:N        │ 1:N       │ N:1        │ N:1
    │                  │       │            │           │            │
    │   ┌──────────────┘       ▼            ▼           │            │
    │   │            ┌───────────────┐ ┌──────────────┐ │            │
    │   │            │  budgets      │ │ goal_        │ │            │
    │   │            │  id PK        │ │ contributions│ │            │
    │   │            │  period_start │ │  id PK       │ │            │
    │   │            │  amount_minor │ │  occurred_on │ │            │
    │   │            │  UNIQUE       │ │  amount_minor│ │            │
    │   │            │  (user,cat,   │ └──────┬───────┘ │            │
    │   │            │   period)     │        │         │            │
    │   │            └───────────────┘        │ N:1     │            │
    ▼   ▼                                     ▼ (opt)   ▼            ▼
┌──────────────────────────────────────────────────────────────────────────┐
│  transactions                                                            │
│  id PK · user_id · account_id · category_id? · amount_minor > 0           │
│  type (income|expense|transfer) · currency · occurred_on                 │
│  transfer_group_id? ──┐  pairs exactly two rows: the out-leg and in-leg   │
│  transfer_direction? (out|in)  which leg; signs it in account_balances    │
└───────────────────────┼──────────────────────────────────────────────────┘
                        │
                        └─▶ self-referential grouping, not a FK to a table

DERIVED (views, never stored):
   account_balances     opening_balance_minor ± transaction legs → current
   goal_progress        sum(goal_contributions.amount_minor)     → saved

LOG (a table, references nothing it describes):
   audit_log            append-only, see §24 scope
```

Two things the diagram is making explicit, because both are easy to get wrong:

- `transfer_group_id` is **not** a foreign key. There is no `transfers` table.
  A transfer is two `transactions` rows sharing a group id, so a transfer legs
  through the same ledger every other movement does.
- `account_balances` and `goal_progress` are views. No table on this diagram has
  a `balance` or `current_amount` column that anything writes to.

## Key decisions

### 1. `amount_minor bigint`, always positive; sign lives in `type`

Money is stored in the currency's minor unit as an integer — centavos for PHP —
never as `numeric`, never as a float, and never negative.

```sql
amount_minor bigint not null check (amount_minor > 0)
```

Three separate reasons, in priority order:

- **Integers are exact.** Floats are not. `0.1 + 0.2 ≠ 0.3` is not an
  acceptable property for a ledger. `numeric` would also be exact, but it lets a
  fractional centavo exist, and once one does it propagates through every
  budget-progress percentage.
- **`bigint`, not `integer`.** `integer` caps at ~₱21.4M in centavos. Someone
  will enter a house price, a payroll figure, or a typo, and a silent overflow
  in a finance app is unforgivable. `bigint` is free here.
- **Strictly positive, sign derived from `type`.** The alternative — signed
  amounts — means `amount = -500, type = 'income'` is representable, and the
  database has no way to reject it. Every aggregate then needs to decide whether
  to trust the sign or the type, and different queries will decide differently.
  With a positive-only invariant there is exactly one source of direction:

  | `type` | Effect on the account | Effect on cash flow |
  |---|---|---|
  | `income` | `+ amount_minor` | inflow |
  | `expense` | `- amount_minor` | outflow |
  | `transfer` | out-leg `-`, in-leg `+` | neither; net zero |

  The sign is applied once, in SQL views and in `lib/core`, from `type`. See
  [../domain/money-and-rounding.md](../domain/money-and-rounding.md).

The suffix `_minor` on every money column is deliberate friction. A column named
`amount` invites someone to write `amount * 100`; `amount_minor` does not.

### 2. `occurred_on date` — spec calls it `date`

Spec §22 names the transaction date column `date`. **We rename it to
`occurred_on`.** This is a naming change only; no product behaviour differs.

`date` is a reserved word in SQL and a type name in Postgres. It is legal as a
column name but must be quoted or qualified in enough contexts that it will
eventually be got wrong:

```sql
-- Legal, but this is a trap waiting to be stepped in:
select date from transactions order by date desc;
select date(date) from transactions;          -- type-vs-column ambiguity
create index on transactions (user_id, date desc);  -- reads terribly

-- With occurred_on there is nothing to think about:
select occurred_on from transactions order by occurred_on desc;
```

`occurred_on` also reads correctly against its siblings: `created_at` (when the
row was written) versus `occurred_on` (when the money moved). Those are
genuinely different facts — a user entering last week's receipts today has
`occurred_on < created_at` — and a column called `date` obscures the
distinction. Type is `date`, not `timestamptz`: a transaction happens on a
calendar day in the user's timezone, and storing an instant guarantees
month-boundary bugs at the edges of `Asia/Manila`. Same reasoning as
[../domain/recurrence.md](../domain/recurrence.md).

The same rename applies to `recurring_transactions.start_date` → kept as
`start_on`, and `next_date` → kept as `next_on`, for consistency of the
`_on = date`, `_at = timestamptz` convention.

### 3. `transfer_group_id uuid` pairs the two legs of a transfer

Spec §6 lists `transfer` as a transaction type but says nothing about how a
transfer between two of the user's accounts is represented. A single row cannot
do it — one row has one `account_id`, and a transfer touches two.

Modelling choice: **two rows, one group id.**

```sql
transfer_group_id uuid null
```

- The out-leg: `type = 'transfer'`, `account_id = source`, `amount_minor = X`.
- The in-leg: `type = 'transfer'`, `account_id = destination`, `amount_minor = X`.
- Both share `transfer_group_id`.

Why not a `transfers` table with `from_account_id` / `to_account_id`? Because
then every balance query, every account transaction history, and every export
must union two shapes. Keeping transfers in the ledger means
`account_balances` is one query and the account detail page needs no special
case. The cost is that "a transfer" is not a single row — deletes and edits must
act on the group. The Server Actions do: `createTransfer` writes both legs in one
insert statement, and `deleteTransaction` removes both (M3-B07, M3-B09).

**The database enforces the pair too** (M3-B09, amending "a Server Action
concern"). The 2026-12-05 regression pass showed a signed-in user could insert
or delete a single leg straight through PostgREST. The
`transactions_transfer_group_balanced` constraint triggers, deferred to commit,
require every group to be exactly one `out` and one `in` leg with the same
amount, currency, and date on two different accounts, or no legs at all. They
are deferred because the pair is two rows: a session may write them one at a
time as long as both exist by `COMMIT`. The function steps aside for a role
that cannot read `transactions`. That role only reaches the trigger through
the cascade when GoTrue deletes a user, which removes every leg; without the
skip, deleting any user with a transfer would fail with "permission denied".

Transfers are also excluded from income and expense totals by construction: any
aggregate that computes cash flow filters `type <> 'transfer'`. Without this,
moving ₱10,000 from savings to checking would appear as ₱10,000 of income *and*
₱10,000 of expense, and the dashboard would lie.

**Additive infrastructure, not a product change** — spec §6 requires transfers;
this is how they are stored.

### 4. Opening balance is STORED; current balance is DERIVED

This is the most consequential decision in the document, and the one most likely
to be argued with later.

Spec §5 and §22 both list `balance` on `accounts`. **We do not store a mutable
balance.** We store `opening_balance_minor` — the balance at the moment the user
created the account in the app — and derive the current balance from it plus the
transaction ledger, via the `account_balances` view.

```sql
-- accounts
opening_balance_minor bigint not null default 0
```

```sql
-- current balance is a query, not a column, over ACTUAL transactions
-- (occurred_on <= the owner's today)
current_balance_minor
  = opening_balance_minor
  + sum(income legs)
  - sum(expense legs)
  + sum(transfer in-legs)
  - sum(transfer out-legs)
```

**Why a stored mutable balance drifts.** It requires that every write path
update two places atomically and correctly, forever:

| Write | Balance delta that must also happen |
|---|---|
| Insert expense | `-amount` |
| Insert income | `+amount` |
| Update amount | `-old ±, +new ±` |
| Update `type` | reverse old direction, apply new |
| Update `account_id` | `+amount` to old account, `-amount` to new |
| Delete | reverse the original direction |
| Insert transfer | two accounts, opposite directions |
| Edit one leg of a transfer | both accounts |
| Restore a soft-deleted row | reverse of the delete |

Miss any single cell in that table — or ship one non-atomic path, one failed
trigger, one bulk import, one manual `update` in the Supabase SQL editor during
debugging — and the stored balance is wrong. Nothing detects it. The user sees a
balance that does not match the sum of their own transactions, which in a
budgeting app destroys trust in every other number on the screen, including
Safe to Spend. This is the classic budgeting-app bug; it is not hypothetical.

**The trade-off, stated honestly:**

| | Derived (chosen) | Stored |
|---|---|---|
| Correctness | Cannot drift — it is a function of the ledger | Drifts on any missed path |
| Write complexity | Insert one row | Insert plus a correct, atomic delta |
| Read cost | Aggregate over the account's transactions | Single column read |
| Backfill after a bug fix | Automatic; the view recomputes | Requires a repair migration |
| Scale ceiling | Degrades as history grows | Flat |

The read cost is the real objection. At the scale this product operates —
personal finance, on the order of 10² to 10⁴ transactions per user, with an index
on `(user_id, account_id)` — a sum over a user's ledger is a few milliseconds.
The mitigations, in the order we would reach for them:

1. Index-only aggregation via the view (MVP; sufficient).
2. A materialized view refreshed on write, if dashboard latency demands it.
3. A monthly `account_balance_snapshots` rollup so the view sums only the
   current period. This preserves derivation — snapshots are a cache with a
   rebuild path, not a mutable truth.

> [!IMPORTANT]
> Recorded as [ADR-0007](../adr/0007-derived-account-balances.md) — *Derive
> account balances from the ledger rather than storing them* — before M2's
> `accounts` table landed, so the reasoning is on record before someone
> "optimises" the view into a column.

`goals.current_amount` follows identical reasoning; see decision 6.

### 5. `accounts.exclude_from_safe_to_spend boolean`

Spec §9 defines Safe to Spend as current balance plus expected income minus
upcoming expenses, planned savings, and debt payments. Taken literally against
all accounts, it produces a number that is wrong in a way users will notice
immediately: an emergency fund of ₱100,000 sitting in a savings account makes
Safe to Spend read ₱100,000+, which is the exact opposite of the feature's
purpose. Money earmarked as savings is *not* safe to spend.

```sql
exclude_from_safe_to_spend boolean not null default false
```

Default `false` so behaviour is unsurprising, with the seeded default flipped to
`true` for accounts created with `type = 'savings'`. The user can override per
account — a "savings account" they actually spend from, or a cash account they
treat as untouchable.

**Additive infrastructure, not a product change** — it is required for spec §9 to
compute a defensible number. Consumed by
[../domain/safe-to-spend.md](../domain/safe-to-spend.md).

Credit cards need related but distinct handling: their balance is a liability,
not spendable cash. Handled in the domain layer via `account_type`, not another
flag.

### 6. `goal_contributions` is a NEW table

Spec §13 lists "Add contributions" as a goal feature, and spec §22 gives `goals`
a `current_amount` column. Those two requirements are in tension: `current_amount`
as a stored, mutable number reproduces exactly the drift problem from decision 4,
and it also throws away the contribution history that spec §13's "View projected
completion date" and V2's Goal Impact (spec §14) both need.

So: **a new `goal_contributions` table**, and `goals.current_amount` becomes
derived.

| Question | Answerable with stored `current_amount`? | With `goal_contributions`? |
|---|---|---|
| How much is saved? | Yes | Yes (sum) |
| When did they contribute? | No | Yes |
| What is their monthly savings rate? | No | Yes |
| Projected completion date (§13) | No — needs a rate | Yes |
| Goal Impact (§14, V2) | No | Yes |
| Undo a contribution | Not reliably | Delete a row |

The projected-completion-date feature the spec explicitly asks for is not
implementable without contribution history. The table is not scope creep; it is
what §13 requires.

A contribution may optionally reference the `transactions` row that funded it
(`transaction_id`), so a transfer into a savings account can be recorded as a
goal contribution without double-counting. Nullable, because a user may log a
contribution without a matching ledger entry.

**Additive infrastructure, not a product change.**

### 7. `currency char(3)` denormalized onto transactions

`profiles.currency` is the user's preference and `accounts.currency` is the
account's denomination, yet `transactions` carries its own `currency` column.
That is a deliberate denormalization.

A transaction is a historical fact. If a user changes their profile currency, or
an account's currency is corrected, every past transaction must keep the
currency it was actually recorded in — otherwise ₱450 spent on lunch silently
becomes $450, and a year of reports is retroactively wrong. Joining to
`accounts` for currency means the display value of a 2025 row depends on a 2026
edit.

```sql
currency char(3) not null  -- ISO 4217, uppercase; immutable once written
```

`char(3)` rather than `text`: ISO 4217 codes are exactly three characters, and
the fixed width documents that. A check constraint enforces uppercase.

The MVP did no multi-currency arithmetic — mixed currency in one computation
was an explicit error. [ADR-0008](../adr/0008-convert-totals-at-display-with-ecb-rates.md)
replaces that with conversion **at display time**: amounts stay in the currency
they were recorded in, and a total spanning currencies is converted into the
profile currency at the latest stored ECB rate
([`exchange_rates`](#exchange_rates), M9-B11; the conversion itself is M9-B12).
This column is what makes that possible without rewriting history.

Same reasoning applies to `goal_contributions.currency` and
`budgets.currency`.

**Additive infrastructure, not a product change.**

## Enums

Native Postgres enums, not lookup tables and not `text` with a check. Enums give
type safety, appear in generated TypeScript via `supabase gen types`, and cost
nothing. The trade-off is that adding a value requires a migration — which for a
closed set like transaction direction is a feature, not a limitation.

| Enum | Values | Notes |
|---|---|---|
| `account_type` | `cash`, `bank`, `ewallet`, `credit_card`, `savings`, `other` | Spec §5's examples. GCash and Maya are both `ewallet` — the provider is a display concern, not a type |
| `transaction_type` | `income`, `expense`, `transfer` | Spec §6. Carries the sign of `amount_minor` |
| `transfer_direction` | `out`, `in` | Additive infrastructure (M3-B03). Which leg of a transfer a row is, so `account_balances` can sign it |
| `category_type` | `income`, `expense` | Spec §7. No `transfer` value — transfers are uncategorised by constraint |
| `budget_period` | `monthly` | Spec §11 is monthly-only for MVP. The enum exists so `weekly`/`yearly` are an `alter type`, not a column change |
| `recurrence_frequency` | `weekly`, `biweekly`, `monthly`, `quarterly`, `yearly` | Spec §15 verbatim |
| `goal_status` | `active`, `paused`, `achieved`, `archived` | Additive infrastructure. A goal list needs to distinguish "reached ₱100,000" from "gave up" without deleting history. M6-B01 created it with these values, not the backlog's earlier `completed` / `abandoned`: `achieved` is the reached goal, `archived` the one put away |

> [!NOTE]
> `ewallet` covers GCash and Maya (spec §5 names both). A provider column is not
> added: the MVP has no provider-specific behaviour, and an unused column that
> looks like it means something is worse than no column.

`budget_period` having a single value looks odd, and is intentional. It reserves
the concept without implementing weekly budgets, so M5's schema does not change
when V2 adds them. Same for `goal_status`'s `paused`.

## Tables

Conventions applied throughout, stated once:

- `id uuid primary key default gen_random_uuid()` — UUIDs so ids can be
  generated client-side for optimistic UI without a round trip, and so an id
  leaks no information about row count or creation order.
- `user_id uuid not null references auth.users(id) on delete cascade` on every
  user table. Not `references profiles(id)`: `auth.users` is the identity of
  record, and `auth.uid()` in RLS returns exactly that.
- `created_at timestamptz not null default now()`, `updated_at timestamptz not
  null default now()` — instants, so `timestamptz`. Contrast the `_on` date
  columns.
- Foreign keys carry an explicit `on delete` rule. There are no defaults left
  implicit; the deletion semantics of financial data are a product decision.

### `profiles`

1:1 with `auth.users`. Created by trigger on sign-up, never by application code
— see [rls-policies.md](rls-policies.md).

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | `uuid` | no | — | PK and FK → `auth.users(id) on delete cascade`. Not a separate surrogate key: one profile per user, and sharing the id makes every RLS policy `id = auth.uid()` |
| `display_name` | `text` | yes | `null` | Spec §22 `name`. Nullable — sign-up asks for email and password only; a required name is friction on the critical path. `profiles_display_name_length`: trimmed length 1–80 when present |
| `currency` | `char(3)` | no | `'PHP'` | Spec §4.1 currency preference. `profiles_currency_allowed`: one of the MVP allowlist `PHP`, `USD`, `EUR`, `JPY` (decided 2026-10-30). PHP default per spec's ₱ examples. A new currency needs a migration **and** minor-unit support in `lib/core/money` |
| `timezone` | `text` | no | `'Asia/Manila'` | Spec §4.1. IANA name, not an offset — offsets do not survive DST or legislative change. The database refuses blanks (`profiles_timezone_not_blank`) and, since M2-B02, any value not in `pg_timezone_names` (trigger `profiles_timezone_known`): `account_balances` computes the owner's today from this column, so one unknown zone would fail every balance read, and a POSIX string such as `UTC+8` would be read as UTC−8. The migration reset any existing unknown value to the default. The app validates too (M1-B07), for a field-level message. `pg_timezone_names` is not ICU's list: it includes `Factory`, which Node's ICU rejects, and the server's tzdata can be newer than the runtime's. So the trigger also refuses `Factory`, the one name Node 22's ICU rejects (`20261212090000`, which reset any such row to the default), and the app reads any other stored zone its ICU rejects as the default (`usableTimeZone`, in `getProfile` and the budget actions), rather than failing every page that works out today. That fallback is for tzdata newer than the runtime's ICU: such a profile would see `account_balances` count today in its stored zone, Settings show the default, and the next Settings save store the default |
| `onboarding_completed_at` | `timestamptz` | yes | `null` | **Additive infrastructure, not a product change.** Drives the spec §30 first-run journey without a client-side flag that resets on a new device |
| `created_at` | `timestamptz` | no | `now()` | |
| `updated_at` | `timestamptz` | no | `now()` | Maintained by trigger |

### `accounts`

Spec §5. Note the absence of a `balance` column — see
[decision 4](#4-opening-balance-is-stored-current-balance-is-derived).

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | `uuid` | no | `gen_random_uuid()` | PK |
| `user_id` | `uuid` | no | — | FK → `auth.users(id) on delete cascade` |
| `name` | `text` | no | — | `accounts_name_length`: trimmed length 1–60. **Unique per user, ignoring case** (`accounts_unique_name`) — "GCash" and "gcash" are indistinguishable in an account picker, so the second is refused with a field error naming the conflict (decided 2026-11-01, M2) |
| `type` | `account_type` | no | — | Spec §5. No default: the form always asks |
| `opening_balance_minor` | `bigint` | no | `0` | Balance when the account was added. **May be negative** — a credit card starts in debt. This is the one money column without a `> 0` check, and the exception is documented in the constraint |
| `currency` | `char(3)` | no | — | ISO 4217, `accounts_currency_allowed` (the profile allowlist). Taken from `profiles.currency` in the Server Action, not in SQL and never from the client, so the form shows it read-only |
| `exclude_from_safe_to_spend` | `boolean` | no | `false` | **Additive infrastructure, not a product change** — required by spec §9. See [decision 5](#5-accountsexclude_from_safe_to_spend-boolean) |
| `archived_at` | `timestamptz` | yes | `null` | **Additive infrastructure, not a product change.** Spec §5 says "delete account", but a hard delete cascades away the transaction history that every past report depends on. Archive hides it from pickers and keeps the ledger intact; "archived" means `archived_at is not null`, and the timestamp records when. Hard delete stays available and is explicit about what it destroys |
| `created_at` | `timestamptz` | no | `now()` | |
| `updated_at` | `timestamptz` | no | `now()` | Trigger |

### `categories`

Spec §7. Seeded with the spec's default sets on sign-up by the same trigger that
creates the profile.

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | `uuid` | no | `gen_random_uuid()` | PK |
| `user_id` | `uuid` | no | — | FK → `auth.users(id) on delete cascade`. Categories are per-user copies, not shared rows — a user renaming "Food" must not rename it for everyone, and RLS on a shared table would be far more delicate |
| `name` | `text` | no | — | `categories_name_length`: trimmed length 1–40. **Unique per user and type, ignoring case** (`categories_unique_name`) |
| `type` | `category_type` | no | — | `income` or `expense`. Determines which transaction types may reference it. **Locked once a transaction references the category** (`categories_type_locked_when_used`, M3-B08): see [Changing and deleting a category](#changing-and-deleting-a-category) |
| `color` | `text` | no | `'#64748B'` | Spec §7 "choose category color". `categories_color_hex`: `^#[0-9A-Fa-f]{6}$` — an unvalidated color string reaches a chart and a CSS context |
| `icon` | `text` | no | — | Spec §7 "choose category icon". A name from the app's icon set (lucide, kebab-case), not a URL or markup — `categories_icon_format`: `^[a-z0-9]+(-[a-z0-9]+)*$`, at most 40 characters. **Not null** (M3-B01, 2026-11-16): every seeded default has an icon and the form always picks one, so a null would only be a rendering branch nobody tests |
| `is_default` | `boolean` | no | `false` | **Additive infrastructure, not a product change.** Marks a seeded category, so onboarding can offer "reset to defaults" and so analytics can tell customised users from default ones. A default category **cannot be deleted** (M3-B08) but can be renamed, recoloured, and re-iconed like any other |
| `archived_at` | `timestamptz` | yes | `null` | **Additive infrastructure, not a product change.** Same reasoning as `accounts.archived_at` — deleting a category orphans historical transactions |
| `created_at` | `timestamptz` | no | `now()` | |
| `updated_at` | `timestamptz` | no | `now()` | Trigger |

#### Changing and deleting a category

Decided in M3-B08. The category actions enforce all three rules with an
explanation the UI shows; the database enforces only the one that protects a
figure.

- **Deleting a user-created category uncategorises its transactions.** The
  foreign key `transactions.category_id → categories(id) on delete set null`
  clears their `category_id` in the same statement. Their amounts, dates,
  types, and accounts are unchanged, so no balance moves; they simply leave the
  category's line in every breakdown and show as uncategorised. Settings >
  Categories shows how many transactions will be affected **before** the user
  confirms: `listCategories` returns each category's `transactionCount`, and
  the confirmation is built from it (M3-F05). A budget on the category goes
  with it (`budgets.category_id … on delete cascade`, M5).
- **A default category cannot be deleted.** `deleteCategory` answers a
  `conflict` (`default_category`) with the way out, renaming. Not enforced in
  the database: it protects the user's starting set, not a figure. A user
  deleting their own default through the API only uncategorises their own
  transactions, which is the same outcome as deleting any other category. A
  delete policy excluding defaults would not be enough on its own: the update
  policy lets the user change `is_default` itself, so it would also need
  column-level privileges.
- **A category's type cannot change once a transaction references it.**
  Turning "Freelance" from income into expense would move every transaction
  filed under it to the other side of the ledger, rewriting past months' income
  and spending with nothing in the history to show why. `updateCategory`
  answers a `conflict` (`category_in_use`). The
  `categories_type_locked_when_used` trigger refuses it for every other writer.
  Since M5-B01 the trigger also refuses it while a **budget** references the
  category, even one with no transactions, so a budget can never end up on an
  income category. `updateCategory` does not yet explain that case; M5-B05
  adds it.
  The `transactions_category_type_guard` reads the category `for share`, so a
  type change and a transaction insert at the same moment cannot both pass.
  The way out is a new category of the other type. Deleting the old category is
  also possible, which uncategorises its transactions as above. While no
  transaction uses a category, its type is free to change.

### `transactions`

Spec §6. The core table; every index and constraint here earns its place.

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | `uuid` | no | `gen_random_uuid()` | PK |
| `user_id` | `uuid` | no | — | FK → `auth.users(id) on delete cascade` |
| `account_id` | `uuid` | no | — | FK → `accounts(id) on delete restrict`. **`restrict`, not `cascade`**: deleting an account must not silently erase its financial history. `deleteAccount` attempts the delete, and the restrict refuses it. The action answers `blocked` with the transaction count and suggests archiving (M3-B03). Deleting the auth user still removes everything, because that cascade reaches the transactions too |
| `category_id` | `uuid` | yes | `null` | FK → `categories(id) on delete set null`. Nullable for two reasons: transfers must be uncategorised (constraint below), and an uncategorised expense is a legitimate intermediate state — forcing a category at entry time makes the spec §33 "add a transaction in seconds" flow slower |
| `amount_minor` | `bigint` | no | — | `transactions_amount_positive`. Sign from `type` (and `transfer_direction` for a transfer leg). See [decision 1](#1-amount_minor-bigint-always-positive-sign-lives-in-type) |
| `currency` | `char(3)` | no | — | Denormalized and immutable; `transactions_currency_allowed` (the profile allowlist). See [decision 7](#7-currency-char3-denormalized-onto-transactions) |
| `type` | `transaction_type` | no | — | `income` / `expense` / `transfer` |
| `description` | `text` | yes | `null` | Spec §6. `transactions_description_length`: `length <= 200`. Never logged — see [observability.md](observability.md) |
| `occurred_on` | `date` | no | — | Spec §22 `date`, renamed. See [decision 2](#2-occurred_on-date--spec-calls-it-date). **No default** (M3-B03, 2026-11-16): the database's `current_date` is the server's UTC date, not the user's, so a Manila evening would be dated tomorrow. The Server Action always supplies the date in the profile timezone |
| `transfer_group_id` | `uuid` | yes | `null` | Pairs the two legs of a transfer. See [decision 3](#3-transfer_group_id-uuid-pairs-the-two-legs-of-a-transfer). **Additive infrastructure, not a product change** |
| `transfer_direction` | `transfer_direction` | yes | `null` | `out` on the source leg, `in` on the destination. Two legs are otherwise identical by type and amount, so `account_balances` signs a leg by this column. `transactions_transfer_direction_shape`: set exactly when `type = 'transfer'`. **Additive infrastructure, not a product change** |
| `recurring_transaction_id` | `uuid` | yes | `null` | FK → `recurring_transactions(id) on delete set null`. Provenance of a materialised occurrence, so the timeline can dedupe a projected occurrence against the real transaction that fulfilled it. **Additive infrastructure, not a product change** — required by [../domain/recurrence.md](../domain/recurrence.md). Added in M8-B04, not with the table in M3: a nullable column with no default rewrites nothing. The payment has its rule's type (`transactions_match_recurring_rule`) |
| `recurring_occurrence_on` | `date` | yes | `null` | The date of the occurrence this transaction settles, which is not always the day it was paid: rent due 1 October and paid 30 September names 1 October. The dedupe matches on it. Check: set whenever `recurring_transaction_id` is, but not the reverse, because deleting the rule nulls only the reference. `transactions_occurrence_named` |
| `created_at` | `timestamptz` | no | `now()` | Distinct from `occurred_on` |
| `updated_at` | `timestamptz` | no | `now()` | Trigger |

### `budgets`

Spec §11. Monthly category budgets.

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | `uuid` | no | `gen_random_uuid()` | PK |
| `user_id` | `uuid` | no | — | FK → `auth.users(id) on delete cascade` |
| `category_id` | `uuid` | no | — | FK → `categories(id) on delete cascade`. `cascade` here, unlike transactions: a budget for a deleted category is meaningless, and unlike a transaction it records no historical fact worth keeping |
| `amount_minor` | `bigint` | no | — | Check `> 0`. A budget of zero is a deleted budget |
| `currency` | `char(3)` | no | — | See decision 7 |
| `period` | `budget_period` | no | `'monthly'` | Spec §22 `period` |
| `period_start` | `date` | no | — | **Additive infrastructure, not a product change.** Spec §22 has `period` but no period *instance*, which makes "this month's Food budget" unrepresentable and "budget progress" (§11) uncomputable. Constrained to the first day of a month while `period` is `monthly` |
| `created_at` | `timestamptz` | no | `now()` | |
| `updated_at` | `timestamptz` | no | `now()` | Trigger |

Budgets are per-period rows, not a single row edited each month. That keeps
history: "did I stay within budget in July?" is answerable, and spec §16's
monthly comparison and V2's forecasting both need past targets.

### `goals`

Spec §13. `current_amount` is **not** a column — see
[decision 6](#6-goal_contributions-is-a-new-table).

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | `uuid` | no | `gen_random_uuid()` | PK |
| `user_id` | `uuid` | no | — | FK → `auth.users(id) on delete cascade` |
| `name` | `text` | no | — | Check `length between 1 and 80` |
| `target_amount_minor` | `bigint` | no | — | Check `> 0`. Spec §22 `target_amount` |
| `currency` | `char(3)` | no | — | See decision 7. The allowlist check, as on `budgets`. Cannot change once the goal has contributions |
| `target_date` | `date` | yes | `null` | Spec §13 "set target date". Nullable — "save ₱100,000 eventually" is a real goal. With no target date, projected completion is computed from contribution rate alone |
| `monthly_target_minor` | `bigint` | yes | `null` | **Additive infrastructure, not a product change** (M6-B01). A monthly amount the user commits to, overriding the requirement derived from `target_date` ([goal-projection.md](../domain/goal-projection.md#the-two-contribution-figures)). `null` derives it; an explicit `0` means "not contributing right now". Check `>= 0` |
| `status` | `goal_status` | no | `'active'` | **Additive infrastructure, not a product change.** See [Enums](#enums) |
| `account_id` | `uuid` | yes | `null` | FK → `accounts(id) on delete set null`. **Additive infrastructure, not a product change.** Optionally links a goal to the account holding the money, so spec §9's planned-savings deduction can avoid double-counting a savings account that is both excluded from Safe to Spend and backing a goal |
| `achieved_at` | `timestamptz` | yes | `null` | **Additive infrastructure, not a product change.** Set when contributions first reach the target (written by M6-B06). Stored rather than derived because it is a moment in time, not a running total — and a later withdrawal should not erase the fact that the goal was reached |
| `display_order` | `smallint` | no | `0` | **Additive infrastructure, not a product change.** The goals page orders by it, then by `created_at` (the backlog's "priority") |
| `created_at` | `timestamptz` | no | `now()` | |
| `updated_at` | `timestamptz` | no | `now()` | Trigger |

### `goal_contributions`

**New table.** Not in spec §22; required by spec §13's "Add contributions" and
"View projected completion date". See
[decision 6](#6-goal_contributions-is-a-new-table).

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | `uuid` | no | `gen_random_uuid()` | PK |
| `user_id` | `uuid` | no | — | FK → `auth.users(id) on delete cascade`. Denormalized from `goals` so RLS is a single-column predicate on the hot path rather than a join. The [cross-table ownership](rls-policies.md#cross-table-ownership) check still validates the `goal_id` |
| `goal_id` | `uuid` | no | — | FK → `goals(id) on delete cascade`. Contributions have no meaning without their goal |
| `amount_minor` | `bigint` | no | — | Check `> 0`. A withdrawal is a separate concern, not a negative contribution — same reasoning as decision 1 |
| `currency` | `char(3)` | no | — | See decision 7. Must equal the goal's currency (`goal_contributions_currency_matches_goal`): the saved amount is a plain sum |
| `occurred_on` | `date` | no | — | When the money was set aside, a calendar date in the user's timezone. Drives the contribution-rate calculation. **No default** (M6-B01): the database's `current_date` is UTC's, so the app supplies it |
| `note` | `text` | yes | `null` | Check `length <= 200` |
| `transaction_id` | `uuid` | yes | `null` | FK → `transactions(id) on delete set null`. Optional link to the ledger entry that funded this contribution. `set null` so deleting the transaction does not silently reduce goal progress. **Unique where set** (M6-F03, `goal_contributions_transaction_unique`): one transaction backs at most one contribution, so the same money cannot count twice, and it must be in the goal's currency (checked by `addContribution`) |
| `created_at` | `timestamptz` | no | `now()` | |
| `updated_at` | `timestamptz` | no | `now()` | Trigger |

### `recurring_transactions`

Spec §15. Created in [M8-B04](../../tasks/backlog/m8-money-timeline.md), together
with `transactions.recurring_transaction_id` and its foreign key. An earlier
plan shipped both with `transactions` in M2 to avoid altering a populated table.
M3-B03 deferred them (2026-11-16), because a nullable column with no default
is added without rewriting the table.

Two columns planned here earlier were dropped on 2026-12-27: `interval_count`,
because the frequencies are a closed list
([recurrence.md](../domain/recurrence.md#frequencies)), and `day_of_month`,
because `start_on` already holds the anchor day.

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | `uuid` | no | `gen_random_uuid()` | PK |
| `user_id` | `uuid` | no | — | FK → `auth.users(id) on delete cascade` |
| `account_id` | `uuid` | no | — | FK → `accounts(id) on delete cascade`. `cascade`, unlike transactions: a rule is a future intention, not a historical fact |
| `category_id` | `uuid` | yes | `null` | FK → `categories(id) on delete set null`. Has the rule's type |
| `amount_minor` | `bigint` | no | — | Check `> 0` |
| `currency` | `char(3)` | no | — | See decision 7. Must equal the account's |
| `type` | `transaction_type` | no | — | Check `type <> 'transfer'` — a recurring transfer is a V3 concern and half-supporting it is worse than not |
| `description` | `text` | yes | `null` | Spec §15 |
| `frequency` | `recurrence_frequency` | no | — | Spec §15 |
| `start_on` | `date` | no | — | Spec §15 `start_date`, renamed per the `_on` convention. **The anchor**: its day of the month is the intended day, so "rent on the 31st" clamps to Feb 28 and returns to Mar 31 without a second column that could disagree with it |
| `next_on` | `date` | yes | `null` | Spec §15 `next_date`. Nullable: `null` means the rule has ended or is paused. Indexed — this is the column the timeline and the future cron job scan |
| `end_on` | `date` | yes | `null` | **Additive infrastructure, not a product change.** A 12-month loan is a real recurring expense with a real end; without this it projects forever and corrupts the timeline |
| `is_active` | `boolean` | no | `true` | **Additive infrastructure, not a product change.** Pausing a subscription is spec §18's "what if I stop a subscription" made real without deleting the rule. A paused rule projects nothing |
| `created_at` | `timestamptz` | no | `now()` | |
| `updated_at` | `timestamptz` | no | `now()` | Trigger |

### `audit_log`

Spec §24 asks for "audit logging where appropriate". M7-B03 created the table
with its first event: the `accounts_audit_exclusion` trigger records
`account.exclusion_changed`, with the new value, whenever
`accounts.exclude_from_safe_to_spend` changes, whoever writes it. The other
events in scope are V2. Scope, retention, and the distinction from
application logs are in [observability.md](observability.md#audit-log).

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | `bigint` | no | `generated always as identity` | Ordered append-only log; a UUID would lose insertion order, which is the point of a log. The only non-UUID PK in the schema |
| `user_id` | `uuid` | yes | — | FK → `auth.users(id) on delete set null`. **Nullable and `set null`**: an audit record of a deleted account's actions must survive the deletion, or the log is useless for exactly the incident it exists for. Expired demo users are the one exception ([Demo accounts](#demo-accounts)) |
| `actor_id` | `uuid` | yes | `null` | Who performed the action. Equals `user_id` today; differs once V3 adds shared household budgets |
| `action` | `text` | no | — | `<entity>.<verb>` — `account.created`, `goal.deleted`, `auth.password_reset_requested`. Text rather than an enum: audit vocabulary grows continuously, and an `alter type` per new event is friction that discourages logging |
| `entity_type` | `text` | yes | `null` | `account`, `budget`, `goal`, `transaction` |
| `entity_id` | `uuid` | yes | `null` | Not a FK — the referenced row may be gone; that is often the event being recorded |
| `metadata` | `jsonb` | no | `'{}'` | Non-sensitive context only. **No amounts, no descriptions, no PII.** See [observability.md](observability.md#never-log-this) |
| `ip_hash` | `text` | yes | `null` | Salted hash, never a raw IP. Enough to spot "logins from 40 addresses", not enough to be a location record |
| `occurred_at` | `timestamptz` | no | `now()` | No `updated_at` — an append-only log has no update path, and RLS grants no `update` or `delete` to anyone |

### `exchange_rates`

M9-B11, [ADR-0008](../adr/0008-convert-totals-at-display-with-ecb-rates.md).
The ECB's daily reference rates, used only to convert totals for display. The
first table **no user owns**: there is no `user_id`, and no client touches it —
signed-in users read the latest rates through `latest_exchange_rates()`, and
only the database's scheduled job writes them
([rls-policies.md](rls-policies.md#exchange_rates)).

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `rate_date` | `date` | no | — | The ECB publication date. PK with `currency` |
| `currency` | `char(3)` | no | — | Check: `PHP`, `USD` or `JPY` — the profile allowlist minus `EUR`, the base, which has no row (its rate is 1) |
| `per_eur` | `numeric(20,10)` | no | — | Units of `currency` one euro buys. Check `> 0`. A ratio, not money, so decision 1's `bigint` rule does not apply. Clients cannot select it; it leaves the database only as text, through `latest_exchange_rates()` |
| `fetched_at` | `timestamptz` | no | `now()` | When it was last stored |

`exchange_rate_fetches` (`id` identity PK, `request_id bigint` — not unique,
because `pg_net` takes it from an unlogged sequence that restarts after a crash
— `requested_at`, `processed_at`, `outcome`) logs each HTTP request the job sends, so the next run can collect the
response — `pg_net` is asynchronous — and so a failing source is visible
(`outcome`: `stored 3`, `http 500`, `timed out`, `rejected: …`, `expired`).
Pruned after 30 days. No client privileges at all.

The functions, none of which a client can call except the last:

- **`refresh_exchange_rates()`** — scheduled hourly at `:17` by `pg_cron`
  (job `refresh-exchange-rates`). Collects earlier responses, then sends a new
  `pg_net` request to `https://api.frankfurter.dev/v1/latest?symbols=PHP,USD,JPY`
  when none is outstanding and the last is three or more hours old. No API key.
  A response counts only if it is the **single** row with the request's id
  created after the request (`net._http_response` is writable by every role);
  an advisory lock keeps overlapping runs from sending twice.
- **`ingest_exchange_rates(jsonb)`** — validates one response and upserts it:
  base `EUR`, amount `1`, a well-formed date no later than tomorrow (UTC), each
  rate a JSON number inside its currency's plausible band (PHP 20–300, USD
  0.3–3, JPY 50–500 per euro — several times wider than any real move, narrow
  enough to refuse a shifted decimal point). Anything else raises, and the job
  records the reason instead of storing.
- **`latest_exchange_rates()`** — `authenticated` only, `security definer`,
  the one way a client reads the table. The newest date that has
  **all three** currencies, as `{ rate_date, per_eur: { PHP: "69.2920000000", … } }`
  — rates as **strings**, so none passes through a JavaScript float.

## Demo accounts

M9-B13. A demo user is an `auth.users` row with `is_anonymous`; there is no
demo table and no demo column. Besides the `limit_demo_users` [trigger](#triggers),
two functions in `20261219090000_demo_accounts.sql`, the first replaced by
`20270102090000_demo_recurring_rules.sql` (M8-B11):

- **`seed_demo_data(p_today)`** — `authenticated`, `security invoker`. Fills the
  calling **anonymous** user's empty account: five accounts, six months of
  transactions, transfers, budgets and goals, dated relative to `p_today`. Rent,
  internet, a subscription and two paydays are recurring rules with their
  payments linked, one bill paid early; other monthly items are scheduled up to
  30 days ahead. All or nothing. Refuses a registered
  user (`42501`) and a demo that already has accounts (`55000`).
- **`delete_expired_demo_users()`** — hourly at `:47` by `pg_cron` (job
  `delete-expired-demo-users`); no client may call it. Deletes anonymous users
  with no email created over 24 hours ago, and their `audit_log` rows, which
  would otherwise outlive them. One at a time: a demo that cannot be deleted
  raises a warning and does not hold up the rest.

`20261219080000_transfer_balance_per_owner.sql` goes with them: the transfer
balance check now counts only the owner's legs, because group ids can repeat
across users and the cleanup's role sees everyone's.

## Derived views

Views, not tables. Each is defined with `security_invoker = true` so the caller's
RLS applies — a view without it runs as its owner and is a straightforward RLS
bypass. See [rls-policies.md](rls-policies.md).

```sql
create view public.account_balances with (security_invoker = true) as
select
  a.id       as account_id,
  a.user_id,
  a.currency,
  a.opening_balance_minor
    + coalesce(sum(
        case
          when t.type = 'income'            then  t.amount_minor
          when t.type = 'expense'           then -t.amount_minor
          -- a transfer leg's own transfer_direction settles its sign: the
          -- out-leg is stored on the source account, the in-leg on the
          -- destination.
          when t.transfer_direction = 'out' then -t.amount_minor
          when t.transfer_direction = 'in'  then  t.amount_minor
        end
      ), 0)::bigint as current_balance_minor
from public.accounts a
left join public.profiles p on p.id = a.user_id
left join public.transactions t
  on t.account_id = a.id
 -- ACTUAL transactions only: dated on or before the OWNER's today, in their
 -- timezone. In the join, not a WHERE, so an empty ledger still yields a row.
 and t.occurred_on <= (now() at time zone coalesce(p.timezone, 'Asia/Manila'))::date
group by a.id;
```

Landed in M2-B02. Three properties the tests pin
([`account_balances_test.sql`](../../supabase/tests/rls/account_balances_test.sql)):

- **Actual only.** A future-dated (scheduled) transaction does not move the
  balance until its date arrives. Otherwise a scheduled bill reduces the balance
  *and* appears in Safe to Spend's upcoming expenses — counted twice
  ([safe-to-spend.md](../domain/safe-to-spend.md#the-mvp-degradation-path)).
- **The owner's today, not the server's.** `current_date` is the UTC date; a
  Manila user's 7am transaction would not count until 8am.
- **An empty ledger is the opening balance**, never null.

The account reads embed the balance in the same round trip through a PostgREST
*computed relationship*, `public.account_balance(accounts)`: a one-line SQL
function returning the account's `account_balances` row (`rows 1`, so
to-one). PostgREST embeds only along foreign keys, and a view column sourced
from a primary key is not one. The function is security invoker and has no
`set search_path`, so Postgres can inline it into the calling query.

> [!NOTE]
> The `case` above needs one extra column on `transactions` to be
> unambiguous: `transfer_direction` (`in` / `out`, null for non-transfers).
> Two legs of a group are otherwise indistinguishable by amount and type
> alone. **Additive infrastructure, not a product change** — add it to
> `transactions` in the same migration as `transfer_group_id`, with
> `check ((type = 'transfer') = (transfer_direction is not null))`.

### `dashboard_totals(...)` — the dashboard's sums

M4-B03. A SQL function, not a view: it takes the dates the dashboard needs
(`p_today`, the cash-flow range, this period and the prior one) and returns
**one jsonb value** with three arrays of sums over actual income and
expenses:

- `daily`: per `(occurred_on, type, currency)` in the range, for the cash-flow
  chart.
- `periods`: per `(current | prior, type, currency)`, for the monthly tiles.
- `categories`: this period's expenses per `(category_id, currency)`, with
  the category's name, colour and icon. A null `category_id` is the
  uncategorised slice.

Transfers and rows after `p_today` are excluded. It sums and nothing else; the
figures, deltas, buckets and shares are computed by `lib/core` from these sums
([ADR-0003](../adr/0003-pure-typescript-domain-core.md)). A single jsonb row
also sidesteps PostgREST's `max_rows` cap, which truncates a row-set response
silently. It is security invoker (RLS applies), filters on `auth.uid()` so the
`(user_id, occurred_on)` index serves it, and is executable by
`authenticated` only.

### `budget_spend(...)` — a period's spend per category

M5-B05. The same shape of function as `dashboard_totals`, for the budget page:
it takes `p_period_start`, `p_period_end` and `p_today` and returns **one jsonb
array** of actual expense sums per `(category_id, currency)`, each with the
category's name, colour, icon and `archived_at`. Only categorised expenses
dated inside the period and on or before `p_today` count — income, transfers,
uncategorised and scheduled rows are not budget spend. `lib/core`'s
`budgetSpentByCategory` and `computeBudgetProgress` turn the sums into each
budget's progress; categories in the result with no budget are the page's
"unbudgeted spending" list. Security invoker, filters on `auth.uid()`,
executable by `authenticated` only.

### `safe_to_spend_schedule(...)` — what is already committed

M7-B04. The same shape of function again, for Safe to Spend: it takes
`p_today`, `p_period_start` and `p_period_end` and returns **one jsonb value**:

- `scheduled`: each item that will move a spendable account (active, not
  excluded) after `p_today` and up to `p_period_end`: future-dated income and
  expenses, and transfers out into an account that is not spendable.
- `received_income`: income already in spendable accounts this period, per
  currency, for the status band.
- `contributions`: every goal contribution dated from `p_period_start` on, with
  `moved_minor`, how much of it its linked transaction takes out of the
  spendable accounts by `p_period_end`. The caller does not reserve that part
  again, and does not count the rest as saved
  (`20261218090000_count_only_moved_contributions.sql`).

**Recurring rules are not in it.** Safe to Spend reads those from
[`timeline_schedule`](#timeline_schedule--what-the-money-timeline-is-built-from)
(M8-B10).

`account_balances` counts `occurred_on <= today` and this counts
`occurred_on > today`, so a row is on exactly one side
([safe-to-spend.md](../domain/safe-to-spend.md#the-mvp-degradation-path)).
Security invoker, filters on `auth.uid()`, executable by `authenticated` only.
Since M8-B06 `scheduled` comes from `scheduled_movements`, below.

### `timeline_schedule(...)` — what the Money Timeline is built from

M8-B06. Takes `p_today` and `p_until` and returns **one jsonb value**:

- `scheduled`: the rows of `scheduled_movements(p_today, p_until)`, the one
  definition of which future-dated transactions move the spendable accounts. Safe
  to Spend reads the same function, so the two cannot disagree about a
  transfer or a card. Past 500 rows it stops at the end of a day.
- `complete_through`: that day when rows were left out, else null. The query
  drops every later event, recurring ones included, and marks the result
  truncated.
- `rules`: the active recurring rules on spendable accounts that can fire in
  the window. Their dates are computed in `lib/core`, never in SQL.
- `payments`: for each occurrence date named, the earliest transaction that
  settles it, for the shared [dedupe](../domain/recurrence.md#deduplication). The
  account and the day it was paid do not matter. Read from a year before the
  window to a year after it, because a named date that is not exactly an
  occurrence still settles its [period](../domain/recurrence.md#period-keys).

Both functions are security invoker, filter on `auth.uid()`, and are
executable by `authenticated` only.

### `copy_budgets(...)` — copy last month

M5-B06. Copies the caller's budgets of `p_from` into `p_to` in **one function
call** (one transaction), with `on conflict on constraint
budgets_unique_period do nothing`: a category already budgeted in the target
is skipped, not overwritten and not an error, so a second run copies nothing.
Only budgets in `p_currency` (the profile's) on an active expense category are
copied; everything else counts as skipped, so the returned
`{copied, skipped}` always adds up to the source period's budgets. Security
invoker — the insert passes the same cross-table policy and expense-only
trigger as any budget write.

Which periods may be written is decided by the action in the user's timezone,
not here: **this month and next** take new budgets (by create or copy); a past
month is read-only history, and anything beyond next month is not plannable
yet (`lib/core/budgets/period.ts`). A past month is read-only throughout: its
budgets cannot be edited or deleted either, and `copy_budgets` refuses
`p_from = p_to`. The window is a product rule, not an access boundary — a
direct API call can reach a month the action refuses, but only with the
caller's own rows.

### `add_goal_contribution_with_transfer(...)` — a contribution that moved money

M6-F03. When the user says the money came from one of their accounts, saving
for a goal moved money between two of their own accounts: a **transfer**,
neither income nor spending, so both balances stay true. The function writes
the transfer's `out` and `in` legs and the contribution, linked to the `out`
leg, in **one function call** (one transaction): a refusal anywhere leaves
none of the three. The destination is the account the user picks, or the
goal's own `account_id`.

Security invoker, so the RLS policies (and their cross-table checks) decide
what it may write. Being callable directly, it also re-checks what the action
does: both accounts are the caller's and active, they differ, and both are in
the goal's currency (`23514` otherwise); a missing goal or account, or another
user's, raises `P0002` alike. Executable by `authenticated` only.

Deleting the contribution leaves the transfer: the money really moved.
Deleting the transfer leaves the contribution with `transaction_id` null, as
any linked transaction does.

### `record_recurring_payment(...)` — a payment that settles a bill

M8-B09. Writes one transaction naming a rule and the occurrence it settles. The
caller passes the type, `start_on` and `frequency` it validated the date
against. The function holds the rule `for no key update`, refuses (`P0002`) when
any of them differs or the rule is not the caller's, refuses (`23505`) an
occurrence that already has a payment unless `p_allow_duplicate`, and inserts. A
change to the rule therefore either comes first and is refused here, or waits
and is refused by `recurring_schedule_locked_when_paid`, and the second of a
double tap sees the first. Separate requests could not promise either.
Security invoker: the policies and triggers on `transactions` decide the insert.

### `goal_progress` — a goal's saved amount (M6)

*As built (M6-B06):* the sums are cast to `bigint` and the count to `integer`
so the generated types carry numbers; `anon` has no access.

```sql
create view goal_progress with (security_invoker = true) as
select
  g.id   as goal_id,
  g.user_id,
  g.currency,
  g.target_amount_minor,
  coalesce(sum(c.amount_minor), 0)                      as saved_minor,
  greatest(g.target_amount_minor
           - coalesce(sum(c.amount_minor), 0), 0)       as remaining_minor,
  count(c.id)                                           as contribution_count,
  min(c.occurred_on)                                    as first_contribution_on,
  max(c.occurred_on)                                    as last_contribution_on
from goals g
left join goal_contributions c on c.goal_id = g.id
group by g.id;
```

`goal_progress` deliberately does **not** compute a projected completion date.
That is forecasting math, and forecasting math lives in `lib/core` where it is
unit-testable without a database and reusable by V2 What-If
([source-structure.md](source-structure.md#why-libcore-is-quarantined)). The
view supplies inputs; it does not make predictions.

Views not created: no `dashboard_summary` view. Dashboard composition is
`lib/core`'s job, and a view that encodes product formulas puts the most
volatile logic in the least testable layer.

## Constraints summary

Every constraint below is named explicitly. Auto-generated names produce error
messages nobody can map back to a rule, and the Server Action layer needs stable
names to translate a violation into a user-facing message
([api-and-data-access.md](api-and-data-access.md)).

| Constraint | Table | Definition | Why |
|---|---|---|---|
| `transactions_amount_positive` | `transactions` | `check (amount_minor > 0)` | Sign lives in `type`; a negative amount would make direction ambiguous |
| `budgets_amount_positive` | `budgets` | `check (amount_minor > 0)` | A zero budget is a deleted budget |
| `budgets_currency_allowed` | `budgets` | `check (currency in ('PHP', 'USD', 'EUR', 'JPY'))` | The profile allowlist, as `accounts_currency_allowed` (M5-B01) |
| `goals_target_positive` | `goals` | `check (target_amount_minor > 0)` | A zero target has no meaning; progress would divide by it |
| `goals_name_length` | `goals` | `check (char_length(btrim(name)) between 1 and 80)` | As `accounts_name_length` |
| `goals_unique_name` | `goals` | `unique (user_id, lower(name))` (an index) | Two "Japan Trip" goals are indistinguishable in a picker (M6-B01) |
| `goals_currency_allowed` | `goals` | `check (currency in ('PHP', 'USD', 'EUR', 'JPY'))` | The profile allowlist |
| `goals_monthly_target_non_negative` | `goals` | `check (monthly_target_minor is null or monthly_target_minor >= 0)` | An explicit `0` is a real choice; a negative commitment is not |
| `goal_contributions_amount_positive` | `goal_contributions` | `check (amount_minor > 0)` | A withdrawal is not a negative contribution |
| `goal_contributions_currency_allowed` | `goal_contributions` | `check (currency in ('PHP', 'USD', 'EUR', 'JPY'))` | The profile allowlist |
| `goal_contributions_note_length` | `goal_contributions` | `check (note is null or char_length(note) <= 200)` | As `transactions_description_length` |
| `goal_contributions_currency_matches_goal` | `goal_contributions`, `goals` | Trigger-enforced: a contribution's currency equals its goal's, and a goal's currency cannot change while it has contributions (M6-B01) | A goal's saved amount is a plain sum; a contribution in another currency makes it a wrong number. Two halves, as `budgets_expense_categories_only` and `categories_type_locked_when_used` |
| `transactions_currency_matches_account` | `transactions`, `accounts` | Trigger-enforced: a transaction's currency equals its account's, and an account's currency cannot change while it has transactions | A balance is a plain sum of the account's rows |
| `*_range`, `*_size` | every user-owned table | Amounts up to JavaScript's exact-integer limit, dates 2000-01-01 to 2099-12-31, untrimmed text length, audit metadata up to 4 KB | A direct PostgREST write skips the app's validation. `infinity` is a valid Postgres date |
| `*_limit_rows` | every user-owned table | Trigger-enforced (`limit_rows_per_user`): a row limit per user, lower for a demo; refused with `53400` | One account must not fill the database ([security-model.md](../security/security-model.md#t8b--filling-the-database)) |
| `recurring_amount_positive` | `recurring_transactions` | `check (amount_minor between 1 and 9007199254740991)` | As every amount |
| `recurring_currency_allowed`, `recurring_description_length`, `recurring_dates_range` | `recurring_transactions` | The profile allowlist; 200 characters; 2000-01-01 to 2099-12-31 | As `transactions` |
| `recurring_category_type_matches`, `recurring_currency_matches_account` | `recurring_transactions`, `categories`, `accounts` | Trigger-enforced (M8-B04): a rule has its category's type and its account's currency, and neither can change under it | As the same rules on `transactions`; a payment recorded from the rule would otherwise be refused |
| `transactions_occurrence_named` | `transactions` | `check (recurring_transaction_id is null or recurring_occurrence_on is not null)` | A payment that names a rule but no occurrence cannot be deduplicated |
| `transactions_match_recurring_rule` | `transactions` | Trigger-enforced: a payment has its rule's type | Income cannot settle a bill, and a transfer settles nothing |
| `recurring_schedule_locked_when_paid` | `recurring_transactions` | Trigger-enforced: `type`, `start_on` and `frequency` cannot change once a transaction names the rule | The dedupe's [period key](../domain/recurrence.md#period-keys) comes from them, so a change could settle the wrong bill |
| `accounts_unique_name` | `accounts` | `unique (user_id, lower(name))` (an index) | Two accounts a human cannot tell apart. Mapped to a field error on the name by the Server Action |
| `accounts_name_length` | `accounts` | `check (char_length(btrim(name)) between 1 and 60)` | A blank or runaway name breaks every card and picker |
| `accounts_currency_allowed` | `accounts` | `check (currency in ('PHP', 'USD', 'EUR', 'JPY'))` | The profile allowlist, so no account holds a currency the app cannot format |
| — | `accounts` | *no positivity check on `opening_balance_minor`* | Deliberate exception: a credit card opens negative. Documented as a comment on the column so it does not read as an oversight |
| `budgets_unique_period` | `budgets` | `unique (user_id, category_id, period_start)` | Two budgets for Food in September is not a state the UI can render or the progress calculation can interpret. Enforced in the database because racing double-submits will otherwise create it |
| `categories_unique_name` | `categories` | `unique (user_id, lower(name), type)` | Two "Food" expense categories split a user's spending across identical-looking rows and make the breakdown chart nonsense. `lower(name)` because "food" and "Food" are the same category to a human. Same name across *different* types is allowed — an income "Other" and an expense "Other" are different things |
| `categories_name_length` | `categories` | `check (char_length(btrim(name)) between 1 and 40)` | A blank name is an unlabeled chip; a long one breaks the picker and the chart legend |
| `categories_color_hex` | `categories` | `check (color ~ '^#[0-9A-Fa-f]{6}$')` | The value is rendered into chart fills and CSS. Only a literal hex colour can reach either |
| `categories_icon_format` | `categories` | `check (icon ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(icon) <= 40)` | An icon is a name looked up in the app's icon set. The pattern makes a URL or markup unrepresentable |
| `transactions_currency_allowed` | `transactions` | `check (currency in ('PHP', 'USD', 'EUR', 'JPY'))` | The profile allowlist, as on `accounts` |
| `transactions_description_length` | `transactions` | `check (description is null or char_length(description) <= 200)` | A free-text field that reaches every list row |
| `transactions_transfer_no_category` | `transactions` | `check (type <> 'transfer' or category_id is null)` | A transfer is not spending. Categorising one double-counts it in the breakdown and inflates budget usage. Enforced in the database because a Server Action bug, a CSV import, or a hand-run SQL statement would otherwise create it silently |
| `transactions_transfer_group_shape` | `transactions` | `check ((type = 'transfer') = (transfer_group_id is not null))` | A transfer without a group id is an orphan leg; a group id on a non-transfer is meaningless |
| `transactions_transfer_direction_shape` | `transactions` | `check ((type = 'transfer') = (transfer_direction is not null))` | Required for `account_balances` to sign a leg |
| `budgets_expense_categories_only` | `budgets` | Trigger-enforced: the referenced category must have `type = 'expense'` | Spec §11 budgets are spending limits. A budget on "Salary" is meaningless, and every progress calculation would need a guard. Implemented as a `before insert or update` trigger rather than a check constraint, because a check constraint cannot reference another table |
| `transactions_category_type_matches` | `transactions` | Trigger-enforced: an `income` transaction requires an `income` category (or none); `expense` requires `expense` | Prevents "Salary" appearing in the expense breakdown. Same cross-table limitation, same trigger mechanism |
| `transactions_transfer_group_balanced` | `transactions` | Constraint triggers, deferred to commit: a transfer group is one `out` and one `in` leg, same amount, currency, and date, two different accounts (M3-B09) | A lone or doubled leg is money that left one account and arrived nowhere, or arrived twice. Every balance and Safe to Spend figure built on it is wrong while looking right. See [decision 3](#3-transfer_group_id-uuid-pairs-the-two-legs-of-a-transfer) |
| `categories_type_locked_when_used` | `categories` | Trigger-enforced: `type` cannot change while any transaction, budget or recurring rule references the category (M3-B08; budgets added in M5-B01, rules in M8-B04) | The other half of `transactions_category_type_matches`. Checked only on insert, that rule is defeated by changing the category afterwards, which reclassifies history. See [Changing and deleting a category](#changing-and-deleting-a-category) |
| `budgets_period_start_is_month_start` | `budgets` | `check (period <> 'monthly' or date_trunc('month', period_start) = period_start)` | Makes `budgets_unique_period` meaningful. Without it, `2026-09-01` and `2026-09-15` are two distinct September budgets |
| `profiles_currency_allowed` | `profiles` | `check (currency in ('PHP', 'USD', 'EUR', 'JPY'))` | The MVP allowlist (M1-B01). Rejects `php`, unknown codes, and a two-letter code padded by `char(3)`. Other `currency` columns (`accounts`, `transactions`) take the same allowlist when their milestones land, so no row can hold a currency the profile could not |
| `recurring_no_transfers` | `recurring_transactions` | `check (type <> 'transfer')` | See the table note |
| `recurring_end_after_start` | `recurring_transactions` | `check (end_on is null or end_on >= start_on)` | |
| `goals_target_date_future_on_insert` | `goals` | *Not enforced anywhere* | A user backdating a goal target is entering valid historical data, or is simply behind. `goalCreateSchema` accepts a past date (M6-B03); the goal dialog explains inline that the goal will show as behind (M6-F02), and the projection reports it (`behindTarget`) |

The two trigger-enforced rules are the interesting ones. Postgres check
constraints cannot see other tables, so cross-table invariants need either a
trigger or application-only enforcement. We choose triggers: application-only
enforcement means the invariant holds until the first bug, import, or manual
query, and these two invariants directly corrupt the numbers on the dashboard.

> [!NOTE]
> These triggers are **not** `security definer`. They run as the caller and
> reference only rows the caller can already see, so RLS applies normally. A
> `security definer` trigger here would be a needless privilege escalation — see
> [rls-policies.md](rls-policies.md#security-definer-functions).

## Indexes

Every index is justified by a specific query the product makes. Indexes that
exist "just in case" cost write throughput and buy nothing.

| Index | Definition | Serves |
|---|---|---|
| `transactions_user_occurred_idx` | `(user_id, occurred_on desc)` | The transaction list — spec §6's history view, sorted newest-first, and the keyset pagination in [system-architecture.md](system-architecture.md#performance-and-scale). `desc` matches the scan direction, so rows arrive already ordered by date; the `id` tie-break costs only an incremental sort within each date (measured in M3-B06). A later page adds `occurred_on <= <cursor date>` beside the keyset `or`, so the scan starts at the cursor instead of filtering every newer row |
| `transactions_user_category_occurred_idx` | `(user_id, category_id, occurred_on)` | Spending-by-category (spec §8), budget progress (spec §11), category trends (spec §16). Ascending here because these are range scans over a period, not top-N |
| `transactions_account_idx` | `(account_id)` | `account_balances`, per-account history (spec §5), and the restrict check when an account is deleted. Not `(user_id, account_id, occurred_on)` as first planned (M3-B03): an account belongs to one user, so `user_id` adds nothing to the lookup |
| `transactions_transfer_group_idx` | `(transfer_group_id) where transfer_group_id is not null` | Fetching the sibling leg on edit or delete. Partial — most rows are not transfers, so a full index is mostly dead weight |
| `budgets_user_period_idx` | `(user_id, period_start)` | "This month's budgets" — every dashboard budget-health render (spec §8) |
| `budgets_category_idx` | `(category_id)` | The category delete cascade and the category type lock look budgets up by category; `budgets_unique_period` leads with `user_id`, so it cannot serve them (M5-B01) |
| `recurring_next_on_idx` | `(user_id, next_on) where next_on is not null and is_active` | Money Timeline (spec §10) and the future materialisation job. Partial index: ended and paused rules are never scanned, so excluding them keeps it small |
| `recurring_account_idx`, `recurring_category_idx` | `(account_id)`; `(category_id) where category_id is not null` | The account's `cascade`, the category's `set null`, and both locks |
| `transactions_recurring_idx` | `(recurring_transaction_id, recurring_occurrence_on) where recurring_transaction_id is not null` | The dedupe's read, and the rule's `set null`. Partial: most transactions name no rule |
| `goal_contributions_goal_occurred_idx` | `(goal_id, occurred_on)` | `goal_progress`, and the contribution-rate calculation behind spec §13's projected completion date |
| `goal_contributions_user_occurred_idx` | `(user_id, occurred_on)` | "Contributed this month" across a user's goals, for `PlannedSavings` (M6-B01) |
| `goal_contributions_transaction_unique` | `unique (transaction_id) where transaction_id is not null` | One transaction backs at most one contribution, and the transaction's `set null` cascade. Partial: most contributions carry no transaction. *M6-F03: replaced the plain `goal_contributions_transaction_idx`* |
| `goals_user_status_idx` | `(user_id, status)` | The active goals: goals page, dashboard widget, `PlannedSavings` (M6-B01) |
| `goals_account_idx` | `(account_id) where account_id is not null` | The account's `set null` cascade |
| `categories_user_type_idx` | `(user_id, type)` | Category pickers, which always filter by transaction type, and the settings list grouped by type. Not partial on `archived_at` (M3-B01): the settings list shows archived categories too, and `categories_unique_name` already leads with `user_id` |
| `accounts_user_archived_idx` | `(user_id, archived_at)` | The account list and pickers, with or without archived accounts. `accounts_unique_name` also leads with `user_id`, so no `(user_id)`-only index |
| `audit_log_user_occurred_idx` | `(user_id, occurred_at desc)` | A user's own log, newest first |

Not created, deliberately:

- **No index on `transactions(user_id)` alone.** The composite indexes above have
  `user_id` as their leading column and serve any query a single-column index
  would.
- **No full-text index on `description` yet.** Spec §6 wants search;
  an unanchored case-insensitive match over a personal ledger is fast enough
  at MVP scale. M3-B06 matches with a regex (`~*`, every non-alphanumeric
  character escaped) rather than `ILIKE`, because PostgREST rewrites every `*`
  in an `ilike` pattern to `%`, escaped or not. A GIN trigram index serves both
  forms; it is the fix when a real dataset says so, added with the measurement
  that motivated it. Guessing now buys an index nobody validated.

## Triggers

| Trigger | On | Purpose |
|---|---|---|
| `set_updated_at` | `before update` on every table with `updated_at` | One shared `public.set_updated_at()` function. **Trigger, not application code**: `updated_at` set in the Server Action is wrong the first time anyone writes from a migration, a seed script, or the SQL editor — and it is exactly the column you need to trust while debugging |
| `on_auth_user_created` | `after insert` on `auth.users` | Creates the `profiles` row (currency `PHP`, timezone `Asia/Manila`) and seeds spec §7's default categories. See [rls-policies.md](rls-policies.md#profile-creation) — this is the one place a `security definer` function is justified, and it must `set search_path = ''` |
| `limit_demo_users` | `before insert` on `auth.users`, only when `is_anonymous` | *M9-B13.* Refuses a new demo user while 300 exist. `security definer`, because it runs inside Auth's insert. See [T11](../security/security-model.md#t11--abuse-of-demo-accounts) |
| `budgets_category_must_be_expense` | `before insert or update` on `budgets` | Enforces `budgets_expense_categories_only` |
| `transactions_category_type_guard` | `before insert or update` on `transactions` | Enforces `transactions_category_type_matches`. Reads the category `for share` (M3-B08), so the category's type cannot change until the transaction commits |
| `categories_type_locked_when_used` | `before update of type` on `categories` | Enforces `categories_type_locked_when_used` |
| `transactions_transfer_group_balanced_{insert,update,delete}` | `after` each, on `transactions`, `deferrable initially deferred`, only for rows with a `transfer_group_id` | Enforce `transactions_transfer_group_balanced` at commit |
| `goal_contributions_currency_matches_goal` | `before insert or update of goal_id, currency` on `goal_contributions` | Enforces `goal_contributions_currency_matches_goal`, reading the goal `for share` (M6-B01) |
| `goals_currency_locked_when_contributed` | `before update of currency` on `goals` | The other half of `goal_contributions_currency_matches_goal` (M6-B01) |
| `goal_contributions_sync_achieved` | `after insert or update of goal_id, amount_minor or delete` on `goal_contributions` | *M6-B06 (planned as `goals_mark_achieved`).* Locks the goal, re-sums its contributions, and moves an `active` goal to `achieved` when they reach the target and an `achieved` goal back to `active` when they fall below. Stamps `achieved_at` the first time; never clears it — the goal *was* reached. `paused` and `archived` are the user's and are left alone (only the stamp is set). Steps aside on a `delete` by a role that cannot read `goals` — the cascade when GoTrue deletes a user as `supabase_auth_admin`, where the goal is going too (`20261214100000`, as the transfer-group check does) — or no user who ever contributed could delete their account. Not security definer |
| `goals_sync_achieved_on_target` | `before insert or update of target_amount_minor, status, achieved_at` on `goals` | *M6-B06.* Owns `achieved_at`: a new goal starts with none (and cannot be created `achieved`), and an update keeps the stored stamp whatever the writer sent. The same status rule when the target or status changes: raising the target reopens an achieved goal, lowering it to the saved amount achieves an active one, and a status written directly is held to the saved amount. Both triggers share `goal_status_for_saved` |

```sql
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;
```

Note the absence of `security definer` — this function needs no elevated
privilege, and adding it "for consistency" is how privilege sprawl starts.

## Migration ordering

One migration per logical change, applied in filename order, never edited after
merge. **Files are CLI-timestamped** (`20261030015135_create_profiles.sql`), as
[database-migrations.md](../ops/database-migrations.md#naming) requires; the
`0001`-style numbers below are the planned *order*, not filenames. As built:
M1-B01/B02 landed `create_set_updated_at` (planned `0001`'s function),
`create_profiles` + `enable_profiles_rls` (`0003`), and
`create_profile_on_signup` (`0004`). M2-B01/B03 landed `create_accounts`
(the `account_type` enum with its table) and `enable_accounts_rls` (`0005`).
M3-B01 landed `create_categories` (with the `category_type` enum) and
`enable_categories_rls` (`0006`; the categories half of M3-B04).
M3-B03 landed `create_transactions` (with the `transaction_type` and
`transfer_direction` enums), `transactions_category_type_guard` (`0009`), and
`enable_transactions_rls` (the transactions half of M3-B04).
M2-B02 landed `create_account_balances_view` (`0011`), ahead of `0010`, which is
M8's, and `profiles_timezone_known`, the trigger that keeps the view's timezone
lookup from raising. M3-B02 landed `seed_default_categories` (`0007`): the seed function, the
re-created sign-up function that calls it, and a backfill for existing users. M3-B08 landed
`categories_type_locked_when_used`: the categories trigger, and the transactions guard re-created to
read the category `for share`. M3-B09 landed `transactions_transfer_group_balanced`. `pgcrypto` needs no migration
(`gen_random_uuid()` is core since Postgres 13), and the enums of `0002` arrive
with the tables that use them (M2-B01 onwards) — `profiles` uses none. Each row below names what a milestone's `type:contract` task
lands, so a backend task is unambiguous about which file it creates. Protocol:
[../../workflow/05-milestones-and-streams.md](../../workflow/05-milestones-and-streams.md).

| Migration | Milestone | Creates | Depends on |
|---|---|---|---|
| `0001_extensions_and_helpers.sql` | [M0](../../tasks/backlog/m0-foundation.md) | `pgcrypto` (for `gen_random_uuid`), `public.set_updated_at()`, the RLS naming convention comment block | — |
| `0002_enums.sql` | [M1](../../tasks/backlog/m1-auth-and-profile.md) | All six enums. One migration, because tables reference them and splitting them creates ordering puzzles for no gain | 0001 |
| `0003_profiles.sql` | M1 | `profiles`, its RLS policies, `set_updated_at` trigger | 0002 |
| `0004_profile_on_signup.sql` | M1 | `on_auth_user_created` trigger + its `security definer` function with `set search_path = ''`. Separate from 0003 so the table and the trigger can be reviewed independently — the trigger is the security-sensitive half | 0003 |
| `0005_accounts.sql` | [M2](../../tasks/backlog/m2-accounts.md) | `accounts` (incl. `opening_balance_minor`, `exclude_from_safe_to_spend`, `archived_at`), RLS, indexes, trigger | 0003 |
| `0006_categories.sql` | M3 | `categories`, `categories_unique_name`, RLS, indexes, trigger | 0003 |
| `0007_seed_default_categories.sql` | M3 | Extends the sign-up function to seed spec §7's defaults. A separate migration because it *changes* 0004's function, and that change must be reviewable on its own | 0004, 0006 |
| `0008_transactions.sql` | M3 | `transactions` with `transfer_group_id` and `transfer_direction`, all checks, all indexes. RLS with [cross-table ownership](rls-policies.md#cross-table-ownership) is in its own migration in the same PR. `recurring_transaction_id` is deferred to M8-B04 | 0005, 0006 |
| `0009_transactions_category_type_guard.sql` | M3 | The category-type trigger. Separate so the trigger is a reviewable unit and can be dropped independently if it proves too strict | 0008 |
| `0010_recurring_transactions.sql` | [M8](../../tasks/backlog/m8-money-timeline.md) (M8-B04) | `recurring_transactions`, RLS, its `next_on` index, its row limit and currency triggers, **and `transactions.recurring_transaction_id` with its FK, and `recurring_occurrence_on`** | 0008 |
| `0010b_timeline_schedule.sql` | [M8](../../tasks/backlog/m8-money-timeline.md) (M8-B06) | `scheduled_movements(...)`, shared by Safe to Spend and the timeline; `timeline_schedule(...)`; both security invoker | 0010, 0016b |
| `0011_account_balances_view.sql` | [M3](../../tasks/backlog/m3-transactions-and-categories.md) (M2-B02, moved 2026-11-01) | `account_balances` view with `security_invoker = true`, counting actual transactions only, and the `account_balance(accounts)` computed relationship the account reads embed it through | 0008 |
| `0011b_dashboard_totals.sql` | [M4](../../tasks/backlog/m4-dashboard-core.md) (M4-B03) | `dashboard_totals(...)`: the dashboard's sums as one jsonb value, security invoker | 0011 |
| `0012_budgets.sql` | [M5](../../tasks/backlog/m5-budgets.md) | `budgets`, `budgets_unique_period`, `budgets_period_start_is_month_start`, RLS, `budgets_user_period_idx` | 0006 |
| `0013_budgets_expense_only_guard.sql` | M5 | The expense-category-only trigger, reading the category `for share`, and `categories_type_locked_when_used` extended to budgets, so a budgeted category cannot become income afterwards | 0012 |
| `0013b_budget_spend.sql` | M5 (M5-B05) | `budget_spend(...)`: a period's actual expense sums per category as one jsonb value, security invoker | 0013 |
| `0013c_copy_budgets.sql` | M5 (M5-B06) | `copy_budgets(...)`: copy one period's budgets into another in one statement, skipping categories already budgeted | 0013 |

| `0014_goals.sql` | [M6](../../tasks/backlog/m6-goals.md) | `goals` **without** `current_amount`, RLS, indexes, trigger | 0005 |
| `0015_goal_contributions.sql` | M6 | `goal_contributions`, RLS (incl. cross-table `goal_id` check), `goal_contributions_goal_occurred_idx` | 0014, 0008 |
| `0016_goal_progress_view.sql` | M6 | `goal_progress` view, `goals_mark_achieved` trigger | 0015 |
| `0016b_safe_to_spend_schedule.sql` | [M7](../../tasks/backlog/m7-safe-to-spend.md) (M7-B04) | `safe_to_spend_schedule(...)`: scheduled movements of spendable accounts, received income, and the goal contributions they carry, security invoker | 0015 |
| `0017_audit_log.sql` | [M7](../../tasks/backlog/m7-safe-to-spend.md) (M7-B03, moved from M9) | `audit_log`, select and insert RLS only, index, and the `accounts_audit_exclusion` trigger | 0005 |
| `0018_performance_indexes.sql` | M8 | Any index the 5,000-transaction seed benchmark in [M4](../../tasks/backlog/m4-dashboard-core.md) proves necessary. Deliberately last, and deliberately evidence-driven | all |

*As built (M5):* `20261210090000_create_budgets.sql`,
`20261210090100_budgets_expense_category_guard.sql` and
`20261210090200_enable_budgets_rls.sql` (M5-B01/B02, one PR);
`20261211090000_create_budget_spend.sql` (M5-B05);
`20261211090100_create_copy_budgets.sql` (M5-B06).
`20261212090000_profiles_timezone_not_factory.sql` re-creates
`profiles_timezone_known` to refuse `Factory` too (see `profiles.timezone`).

*As built (M6):* `20261213090000_create_goals.sql`,
`20261213090100_create_goal_contributions.sql`,
`20261213090200_goal_contributions_currency_guard.sql` and
`20261213090300_enable_goals_rls.sql` (M6-B01/B02, one PR);
`20261214090000_goal_progress_and_achieved.sql` (M6-B06): the `goal_progress`
view, the two achieved-state triggers, and the currency guard re-created to
lock the goal `for no key update` instead of `for share` — the achieved
trigger updates the goal after the insert, and two concurrent contributions
each holding a share lock would deadlock waiting to update it.
`20261214110000_goal_contribution_with_transfer.sql` (M6-F03) adds
`add_goal_contribution_with_transfer(...)` and replaces
`goal_contributions_transaction_idx` with the unique
`goal_contributions_transaction_unique`.
`20261230090000_record_recurring_payment.sql` (M8-B09) adds
`record_recurring_payment(...)`.

Three ordering rules that are non-obvious and cost real time when broken:

1. **Enums before tables.** A table referencing a missing type fails. Adding a
   value to an existing enum in the same transaction that uses it also fails —
   `alter type ... add value` cannot be used in the same transaction in older
   Postgres, so enum changes always get their own migration.
2. **`recurring_transaction_id` arrives with its target table (M8-B04).** A
   nullable column with no default is a metadata-only `alter table`, so adding
   it to a populated `transactions` table rewrites nothing. An earlier plan
   shipped it in 0008 to avoid that alter; M3-B03 deferred it.
3. **Every table's RLS policies land in the same migration as the table.** Never
   a follow-up. A table that exists for even one deploy without policies is
   either wide open or entirely inaccessible, and both have shipped in real
   projects. The CI check in [rls-policies.md](rls-policies.md#ci-enforcement)
   fails the build if a table appears without RLS enabled.

M4 (dashboard core) and M7 (Safe to Spend) create **no migrations**. Every
table they need exists by M3, and the work is queries, `lib/core` math, and UI. If one of them turns out to need a
column, that is a signal this document got something wrong — record it as a
schema-change task with the reason, rather than a quiet `alter table`.

## What is deliberately absent

- **No `balance` column on `accounts`, no `current_amount` on `goals`.** Derived.
  See decisions 4 and 6. This is the single largest departure from spec §22, and
  it changes no product behaviour — both values are still shown, just computed.
- **No soft-delete `deleted_at` columns.** `archived_at` on `accounts` and
  `categories` covers the real requirement — keeping history while hiding the
  row from pickers. A general soft-delete pattern means every query needs a
  `where deleted_at is null` that someone will forget, and the one they forget
  will be the one that leaks deleted data.
- **No `tags` table or many-to-many transaction labelling.** One category per
  transaction, per spec §7. Tags are not in any roadmap tier.
- **No `attachments` / receipt storage.** Spec §23 says "Supabase Storage if
  needed". It is not needed for the MVP, and an unused storage bucket is an
  unmonitored attack surface with its own RLS to get wrong.
- **No `amount_in_base_currency` column.** Conversion is a read-time step at
  stored rates ([ADR-0008](../adr/0008-convert-totals-at-display-with-ecb-rates.md));
  a stored converted amount would freeze one rate into history. The
  `exchange_rates` table (M9-B11) exists; this column deliberately does not.
- **No materialized views.** The plain views are fast enough at MVP scale, and a
  materialized view introduces a refresh-staleness question that needs an answer
  before it introduces a benefit.
- **No database-computed Safe to Spend.** It lives in `lib/core`, because it is
  the product's most-tested math and it must run against perturbed inputs for
  V2 What-If. See
  [source-structure.md](source-structure.md#why-libcore-is-quarantined).
- **No `numeric` money columns anywhere.** See decision 1.
