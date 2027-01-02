# Recurrence

**One sentence:** `expandOccurrences` turns a recurring rule into the list of
**calendar dates** it fires on inside a window, inclusive at both ends, using the rule's
original anchor day for every step so a month-end rule clamps without drifting,
and `dedupeMaterialized` removes the occurrences a user has already recorded as
real transactions so no bill is ever counted twice.

Recurring transactions are spec §15 (listed there as V2), but the engine, the
table and the management screen are built in M8, because [safe-to-spend.md](safe-to-spend.md) and
[money-timeline.md](money-timeline.md) — both **MVP** differentiators — need
the dedupe contract and the calendar-date discipline. What stays in V2 is the
product around them: reminders, skipping one occurrence, and retroactive rule
edits ([V2-M10](../../tasks/backlog/v2-outline.md)).

Related: [money-timeline.md](money-timeline.md),
[safe-to-spend.md](safe-to-spend.md),
[goal-projection.md](goal-projection.md),
[../architecture/source-structure.md](../architecture/source-structure.md#why-libcore-is-quarantined)
for why no date library is permitted here, and
[../../tasks/backlog/m8-money-timeline.md](../../tasks/backlog/m8-money-timeline.md)
for the MVP slice.

## The timezone rule

> [!IMPORTANT]
> **All recurrence math operates on calendar dates in the user's timezone. Never
> on UTC instants. Never on a JavaScript `Date`.**

This is the single most common bug class in budgeting applications, and it is
worth spending a screen on because every other rule on this page assumes it.

A `Date` in JavaScript is an instant — a count of milliseconds since the epoch.
"The 15th of September" is not an instant; it is a *label on a day*, and which
instant it corresponds to depends on where the user is. Mix the two and bills
move.

### How a UTC instant produces an off-by-one-day bill

A user in Manila (`Asia/Manila`, UTC+08:00, no DST) has rent due on the 15th.
The rule is stored, someone writes `new Date('2026-09-15')`, and JavaScript
parses a bare date string **as UTC midnight**:

```text
Stored intent:      2026-09-15  (a calendar date in Asia/Manila)

new Date('2026-09-15')
  -> 2026-09-15T00:00:00Z          the instant
  -> in Asia/Manila, that is       2026-09-15 08:00  ✓ looks fine

.getDate()   on a server in UTC     -> 15   ✓
.getDate()   on a server in UTC-05  -> 14   ✗   rent moved to the 14th
.toISOString().slice(0,10)          -> '2026-09-15'  ✓ by luck

Now the reverse direction. The user opens the app at 09:00 Manila time on
the 15th and the server does `new Date()` to get "today":

  instant                            2026-09-15T01:00:00Z
  .getDate() on a UTC server      -> 15   ✓
  but at 07:00 Manila:
  instant                            2026-09-14T23:00:00Z
  .getDate() on a UTC server      -> 14   ✗   "today" is yesterday

Consequences the user actually sees:
  - Rent appears twice in the timeline (14th and 15th) across a deploy
    that changed the server region.
  - Safe to Spend jumps by ₱15,000 at 08:00 every morning as the UTC
    date rolls over mid-morning Manila time.
  - A bill due today is excluded from [today, H] because today is
    computed as yesterday.
  - A yearly rule anchored Dec 31 fires on Dec 30 for users west of UTC.
```

None of these are hypothetical; they are the classic failure mode, and they
are invisible in local development where the developer's machine and the user
are in the same timezone.

### The rule, precisely

- `lib/core` never constructs, receives, or returns a `Date`. Not once.
- Dates are a **`CalendarDate`** value: a checked `YYYY-MM-DD` string with no
  time and no zone, in the database, on the wire, and in `lib/core` alike.
- The **conversion happens exactly once**, at the server edge: `lib/server`
  resolves "now" into the user's calendar date using `profiles.timezone`
  (spec §4.1, §22 — seeded `Asia/Manila`) and passes that in as `today`.
- Postgres stores `date` for `transactions.occurred_on`, `start_on`, `end_on`, and
  `next_on` — **not** `timestamptz`. A `date` column has no zone to get
  wrong. `created_at` / `updated_at` stay `timestamptz`, because those *are*
  instants and nobody does arithmetic on them.
- **DST is therefore irrelevant to this module**, which is the point. Calendar
  dates have no 23-hour or 25-hour days. `Asia/Manila` has no DST anyway, but
  a user in `Europe/Berlin` or `America/Santiago` must be equally safe, and
  they are — because there is no clock arithmetic to skew.

This is also the reason
[source-structure.md](../architecture/source-structure.md#why-libcore-is-quarantined)
bans date libraries from `lib/core` outright. Nearly every one of them is
instant-based at the core, and having one in scope means somebody eventually
calls `addMonths(new Date(...), 1)` and reintroduces the whole class.

### `CalendarDate`

```typescript
/** A calendar date, 'YYYY-MM-DD'. Branded, so a timestamp cannot be passed. */
export type CalendarDate = string & { readonly __brand: 'CalendarDate' };
```

A string, not an object: it is what Postgres returns for a `date`, what the
shipped `lib/core/dates/calendar-date.ts` already takes, and `YYYY-MM-DD` sorts
chronologically, which makes the ordering in
[money-timeline.md](money-timeline.md) cheap and exact. Day arithmetic reuses
that module's `addDays`, `toDayNumber`, `daysInclusive` and `endOfMonth`; the
recurrence module adds only the month stepping. A branded string is still a
string, so the existing functions accept one unchanged. `toCalendarDate` is the
way in: it checks the string once and throws unless it is a real date.

## Frequencies

Five, exactly as spec §15 lists them. No `RRULE`, no custom intervals, no
"every 3rd Tuesday" in the MVP or V2 — the field is a closed enum so the test
matrix stays exhaustible.

| `frequency` | Step | Anchor | Notes |
|---|---|---|---|
| `weekly` | +7 days | `start_on` | Same weekday forever; no clamping possible |
| `biweekly` | +14 days | `start_on` | **Anchored on `start_on`**, see below |
| `monthly` | +1 month | `start_on`'s day-of-month | Clamps at month end |
| `quarterly` | +3 months | `start_on`'s day-of-month | Clamps at month end |
| `yearly` | +1 year | `start_on`'s month + day | Clamps only for Feb 29 |

### Biweekly is anchored, not "every other calendar week"

`biweekly` means **`start_on + 14k` days** for integer `k ≥ 0`. It does *not*
mean "the same weekday in even-numbered ISO weeks", and the difference is
visible about once a year.

```text
start_on = 2026-01-02 (Friday)

Anchored (correct):     Jan 2, Jan 16, Jan 30, Feb 13, Feb 27, Mar 13, ...
                        strictly every 14 days, forever

"Even ISO weeks" :      Jan 2 (W01), Jan 16 (W03), Jan 30 (W05), ...
                        identical until a 53-week ISO year, then a
                        14-day gap silently becomes 7 or 21 days
```

Anchoring also makes the function trivially testable and closed-form:
`occurrence(k) = addDays(start_on, 14 * k)`, so the first occurrence at or
after `from` is computable directly rather than by iteration — see
[Algorithm](#algorithm).

A user paid every second Friday is paid every 14 days. That is what they mean,
and it is what the payroll system does.

## Month-end clamping with anchor preservation

The hard case, and the one that separates a correct implementation from a
plausible one.

**Two rules, both required:**

1. **Clamp, never roll forward.** A monthly rule on the 31st, in a month with
   fewer days, fires on the **last day of that month** — not on the 1st or 3rd
   of the following month. Rent due "the 31st" in February is due February 28,
   because the user's landlord wants it in February.
2. **Preserve the anchor.** The clamped date is *not* the new anchor. Each
   occurrence is computed from the rule's **original** day-of-month, so the
   sequence returns to 31 whenever the month allows.

Rule 2 is what naive implementations get wrong. Repeatedly calling
`addOneMonth(previousOccurrence)` clamps once and then stays clamped — a
"pay on the 31st" rule silently becomes "pay on the 28th" for the rest of the
user's life.

```text
WRONG — iterate from the previous occurrence:
  Jan 31 -> Feb 28 -> Mar 28 -> Apr 28 -> May 28 ...
                       ^^^^^^ the anchor was lost in February

RIGHT — compute from the anchor day (31) every time:
  Jan 31 -> Feb 28 -> Mar 31 -> Apr 30 -> May 31 -> Jun 30 -> Jul 31 ...
```

Formally, for `monthly` with anchor day `A` from `start_on`:

```text
occurrence(k):
  (y, m) = advanceMonths(start.year, start.month, k)
  day    = min(A, daysInMonth(y, m))
  -> { year: y, month: m, day }
```

`A` never changes. `k` indexes months, not occurrences-since-the-last-one, so
there is no state to carry and no drift to accumulate. The same closed form
covers `quarterly` (`advanceMonths(..., 3k)`) and `yearly`
(`advanceMonths(..., 12k)`, where clamping only ever bites on Feb 29).

### Worked table — anchor day 31, monthly, from 2026-01-31

| `k` | Target month | Days in month | `min(31, days)` | Occurrence | Clamped? |
|---|---|---|---|---|---|
| 0 | 2026-01 | 31 | 31 | **2026-01-31** | — |
| 1 | 2026-02 | 28 | 28 | **2026-02-28** | yes |
| 2 | 2026-03 | 31 | 31 | **2026-03-31** | — |
| 3 | 2026-04 | 30 | 30 | **2026-04-30** | yes |
| 4 | 2026-05 | 31 | 31 | **2026-05-31** | — |
| 5 | 2026-06 | 30 | 30 | **2026-06-30** | yes |
| 6 | 2026-07 | 31 | 31 | **2026-07-31** | — |
| 7 | 2026-08 | 31 | 31 | **2026-08-31** | — |
| 8 | 2026-09 | 30 | 30 | **2026-09-30** | yes |
| 9 | 2026-10 | 31 | 31 | **2026-10-31** | — |
| 10 | 2026-11 | 30 | 30 | **2026-11-30** | yes |
| 11 | 2026-12 | 31 | 31 | **2026-12-31** | — |
| 12 | 2027-01 | 31 | 31 | **2027-01-31** | — |
| 13 | 2027-02 | 28 | 28 | **2027-02-28** | yes |

Note rows 2, 4, 6 — the anchor comes back every time. And note that the
sequence is **not** monotone in day-of-month, which is the property that breaks
any implementation storing `next_on` as the sole source of truth.

### Anchor day 29, monthly, across a leap boundary

| `k` | Month | Days | Occurrence | Note |
|---|---|---|---|---|
| 0 | 2027-12 | 31 | 2027-12-29 | — |
| 1 | 2028-01 | 31 | 2028-01-29 | — |
| 2 | 2028-02 | **29** | **2028-02-29** | Leap year — no clamp needed |
| 3 | 2028-03 | 31 | 2028-03-29 | — |
| 14 | 2029-02 | **28** | **2029-02-28** | Non-leap — clamps |
| 15 | 2029-03 | 31 | 2029-03-29 | Anchor restored |

### Anchor Feb 29, yearly

| `k` | Year | Feb days | Occurrence |
|---|---|---|---|
| 0 | 2028 | 29 | **2028-02-29** |
| 1 | 2029 | 28 | **2029-02-28** |
| 2 | 2030 | 28 | **2030-02-28** |
| 3 | 2031 | 28 | **2031-02-28** |
| 4 | 2032 | 29 | **2032-02-29** |

Four consecutive clamps and then the anchor returns. An implementation that
mutated the anchor would have permanently moved an annual insurance premium to
the 28th after one non-leap year.

### The `next_on` field is a cache, not the truth

Spec §22 gives `recurring_transactions` a `next_date` column, named `next_on`
here ([data-model.md](../architecture/data-model.md#recurring_transactions)). Treat it as a
**denormalized cache for cheap querying** ("which rules fire in the next 7
days?"), never as the sequence state:

- The truth is `(start_on, frequency)`. Occurrence `k` is a pure function of
  those two plus `k`.
- `next_on` is recomputed as `firstOccurrenceOnOrAfter(rule, today)` whenever
  it is read for scheduling, and may be stale without causing wrong output.
  Creating, editing and resuming a rule write it the same way, from the user's
  own today; pausing clears it. Nothing the client sends can set it, and
  resuming does not make up the occurrences missed while paused.
- Settings > Recurring ([M8-F04](../../tasks/backlog/m8-money-timeline.md#tasks))
  does not show `next_on`, which can be a date already paid. It shows
  `nextUnpaidOccurrence`, so it and the timeline name the same date.
- **Never advance `next_on` by mutating it.** That is the anchor-loss bug in
  database form, and it is worse there because it is *persisted* — the anchor
  is gone and cannot be recovered.

A migration comment should say this on the column, because the column name
invites exactly the wrong implementation.

## The window: inclusivity, stated explicitly

`expandOccurrences(rule, from, to)` returns occurrences in
**`[from, to]` — inclusive on both ends.**

Both ends inclusive, rather than the half-open `[from, to)` that is usually the
better default, because both callers want it:

- **Safe to Spend** computes over `[today, H]` where `H` is the last day of the
  month. A bill due on the 30th of a 30-day month must be counted. With a
  half-open window, `H` would have to be "the 1st of next month", and every
  reader of the code would have to hold that in their head.
- **The timeline** shows "the next 30 days" as a span the user can see
  endpoints of. Silently dropping the last day is a bug report.

The consequences are documented rather than hidden:

| Boundary | Behaviour |
|---|---|
| Occurrence exactly on `from` | **Included** |
| Occurrence exactly on `to` | **Included** |
| `from > to` | Returns `[]`. Not an error — an empty horizon is a legal query |
| `from === to` | Single-day window; returns the occurrence on that day if any |
| Occurrence before `start_on` | Never generated, even if inside the window |
| Occurrence after `end_on` | Never generated. `end_on` is **inclusive** |
| `is_active === false` | Returns `[]` regardless of window |

Adjacent windows therefore **overlap on their shared endpoint**. Any caller
stitching windows together must exclude one side itself. The timeline expands one
window and stitches nothing; if a caller ever repeats an event, it throws.

## Algorithm

```text
expandOccurrences(rule, from, to) -> CalendarDate[]

 0. If !rule.isActive            -> []
    If from > to                 -> []

 1. Effective window:
      lo = max(from, rule.startOn)
      hi = min(to,   rule.endOn ?? +infinity)
    If lo > hi                   -> []

 2. Find the first index k0 such that occurrence(k0) >= lo, in CLOSED FORM
    (never by looping from k = 0 — a weekly rule started in 2015 would
    iterate hundreds of times per render):

      weekly    k0 = max(0, ceil(daysBetween(start, lo) / 7))
      biweekly  k0 = max(0, ceil(daysBetween(start, lo) / 14))
      monthly   k0 = max(0, monthsBetween(start, lo));   then adjust +-1
      quarterly k0 = max(0, floor(monthsBetween(start, lo) / 3)); adjust +-1
      yearly    k0 = max(0, lo.year - start.year);       then adjust +-1

    The "+-1 adjust" is a bounded correction (at most one step in either
    direction) needed because clamping means occurrence(k) is monotone
    non-decreasing but not strictly aligned to month arithmetic. Correct by
    stepping while occurrence(k) < lo, then while occurrence(k-1) >= lo.
    Bounded, so it is O(1), not a search.

 3. Emit occurrence(k0), occurrence(k0+1), ... while <= hi.

 4. Cap at MAX_OCCURRENCES (see below). If the cap is hit, return the
    truncated list AND set `truncated: true` on the result.
```

Step 2's closed form is not premature optimization. `system-architecture.md`
names timeline recurrence expansion as the **second thing that breaks** under
load; a naive `while (d < from) d = next(d)` over a rule with a 2015 start date
and a 90-day window is O(years), executed per rule, per dashboard render.

### The occurrence cap

```typescript
/** Hard ceiling per rule per expansion. Weekly over 90 days is 13. */
export const MAX_OCCURRENCES_PER_RULE = 400;
```

Why a cap at all: `expandOccurrences` is reachable from a user-controlled
horizon, and a rule with a far-future `end_on` expanded over a
mis-parameterized window is an unbounded allocation in a serverless function.
400 comfortably exceeds any legitimate use (weekly over a 90-day horizon is 13;
weekly over a year is 53) while making the pathological case a bounded,
observable event rather than a timeout.

## Function contract

```typescript
// lib/core/recurrence/index.ts

export type Frequency = 'weekly' | 'biweekly' | 'monthly' | 'quarterly' | 'yearly';

export interface RecurrenceRule {
  readonly id: string;
  readonly frequency: Frequency;
  /** Anchor. Its day-of-month (or month+day) is preserved for all steps. */
  readonly startOn: CalendarDate;
  /** Inclusive last date the rule may fire. `null` = open-ended. */
  readonly endOn: CalendarDate | null;
  readonly isActive: boolean;
}

export interface ExpansionResult {
  readonly occurrences: readonly CalendarDate[];
  /** True when MAX_OCCURRENCES_PER_RULE truncated the list. */
  readonly truncated: boolean;
}

/**
 * All dates on which `rule` fires within [from, to], both ends INCLUSIVE.
 * Pure. Ascending. No duplicates. Never allocates more than
 * MAX_OCCURRENCES_PER_RULE entries.
 */
export function expandOccurrences(
  rule: RecurrenceRule,
  from: CalendarDate,
  to: CalendarDate,
): readonly CalendarDate[];

/** Same, carrying the truncation flag for callers that surface it. */
export function expandOccurrencesDetailed(
  rule: RecurrenceRule,
  from: CalendarDate,
  to: CalendarDate,
): ExpansionResult;

/** The k-th occurrence (k >= 0), ignoring endOn and isActive. */
export function occurrenceAt(rule: RecurrenceRule, k: number): CalendarDate;

/** First occurrence on or after `date`; null once ended or while paused. */
export function firstOccurrenceOnOrAfter(
  rule: RecurrenceRule,
  date: CalendarDate,
): CalendarDate | null;

/** Up to `count` dates from `from` on: the preview shown before saving. */
export function nextOccurrences(
  rule: RecurrenceRule,
  from: CalendarDate,
  count: number,
): readonly CalendarDate[];

/** The next date no payment settles: what Settings > Recurring shows. */
export function nextUnpaidOccurrence(
  rule: RecurrenceRule,
  payments: readonly MaterializedActual[],
  today: CalendarDate,
): CalendarDate | null;

/** The period key an occurrence belongs to. See "Period keys" below. */
export function periodKeyFor(rule: RecurrenceRule, occurrence: CalendarDate): PeriodKey;
```

Note that `expandOccurrences` returns **dates only**, not materialized
transactions. Turning a date into a projected `TimelineEvent` (label, signed
amount, account, category) is the caller's job — the timeline's, in
[money-timeline.md](money-timeline.md) — because the amount and label live on
the rule row, not in the calendar math, and keeping them out makes the
recurrence tests pure date tests.

## Deduplication

The contract shared with [safe-to-spend.md](safe-to-spend.md) and
[money-timeline.md](money-timeline.md). It lives in `lib/core/recurrence/`
rather than in either caller precisely because both need identical behaviour:
if Safe to Spend and the timeline disagree about whether a bill has been paid,
the user sees two different numbers for the same fact, and neither is
trustworthy after that.

### The problem

A recurring rule says rent is due the 12th, ₱15,000. On the 9th the user pays
it early and records an actual transaction. Now:

- The rule still projects an occurrence on the 12th.
- The actual transaction on the 9th already reduced the account balance.

Counting both makes `UpcomingExpenses` ₱15,000 too high, understating Safe to
Spend by a full rent payment, and the timeline shows rent twice. The user's
reaction is not "interesting rounding issue"; it is "this app is broken".

### The rule

**A payment names the occurrence it pays.** A transaction recorded against a
rule stores two things: the rule (`recurring_transaction_id`) and the date of
the occurrence it settles (`recurring_occurrence_on`). It suppresses the
projected occurrence in that occurrence's period, whatever the payment's own
date, amount, or account.

```text
For each projected occurrence o of rule R:
  if any actual A exists with A.recurringTransactionId === R.id
     and periodKeyFor(R, A.occurrenceOn) === periodKeyFor(R, o)
  then DROP o
  else KEEP o
```

> [!IMPORTANT]
> **The key uses the occurrence's date, never the payment's.** An earlier
> version keyed on the payment's date, which fails exactly when paying early
> matters: rent due 1 October and paid 30 September keyed to `2026-09`, so
> October's rent was still projected and the user was charged for it twice. A
> weekly bill paid a day early landed in the previous week for the same reason.
> Settled 2026-12-27, before any code was written against it.

The payment gets its occurrence from the row the user recorded it from
([M8-B09](../../tasks/backlog/m8-money-timeline.md#tasks)), so nothing is
guessed. An ordinary transaction names no rule and suppresses nothing, even if
it looks like the bill.

A payment can be recorded for a paused or ended rule, for any date on its
schedule up to its end: the bill may have been paid all the same. If the type,
start date or frequency changes while a payment is being saved, the payment is
refused, since it would settle a different bill. Editing the payment keeps the
link. Deleting it brings the occurrence back, and undoing the delete
settles it again, unless the rule is gone or its type or schedule changed
meanwhile; the payment then comes back as an ordinary transaction, and the user
is told.

Date-proximity matching (`|actual.date − occurrence| <= 3 days`) was considered
and rejected: it fails for a bill paid a week early, double-fires when two
occurrences fall inside the tolerance, and its threshold is unjustifiable. The
explicit foreign key is unambiguous, and it is the reason
`transactions.recurring_transaction_id` (nullable,
`references recurring_transactions(id) on delete set null`) and
`transactions.recurring_occurrence_on` are required data-model additions.

Amount is deliberately **not** matched. A ₱15,200 rent payment against a
₱15,000 rule is the same rent — the landlord raised it. Requiring an exact
amount match would resurrect the projected occurrence and double-count.

### Period keys

The period key is what makes "the same bill" well defined. It is derived from
the rule's frequency so that exactly one occurrence maps to each key.

| Frequency | Period key | Example | Rationale |
|---|---|---|---|
| `monthly` | `YYYY-MM` | `2026-09` | One occurrence per calendar month, always |
| `quarterly` | `YYYY-Qn` from the **anchor** month | `2026-Q3` | Quarters offset from `start_on`, not calendar Q1 |
| `yearly` | `YYYY` from the **anchor** month | `2026` | Anniversary year, so a Nov anchor's year runs Nov→Oct |
| `weekly` | `occurrenceIndex` (`k`) | `k=118` | Weeks have no natural calendar key; ISO weeks disagree with a Sunday anchor |
| `biweekly` | `occurrenceIndex` (`k`) | `k=59` | Same, and 14-day periods never align to a month |

Matching on the period of the occurrence date, rather than on the bare date,
means a named date that is no longer exactly an occurrence still settles its
period. For `weekly` and `biweekly` the index is
`k = floor(daysBetween(startOn, occurrenceOn) / step)`.

The key depends on the rule's `start_on` and `frequency`, so changing either
after a payment was recorded could settle the wrong bill: a weekly payment
naming 7 September would settle all of September once the rule became monthly.
Both edits are refused then, and the user ends the rule and starts a new one
([M8-B07](../../tasks/backlog/m8-money-timeline.md#tasks)).

```typescript
export type PeriodKey = string; // '2026-09' | '2026-Q3' | '2026' | 'k=118'

export interface MaterializedActual {
  readonly id: string;
  readonly recurringTransactionId: string | null;
  /** The occurrence this settles. Set whenever the rule is. */
  readonly occurrenceOn: CalendarDate | null;
  /** When the money moved: reported to the user, never matched on. */
  readonly date: CalendarDate;
  readonly amountMinor: number;
}

export interface ProjectedOccurrence {
  readonly ruleId: string;
  readonly date: CalendarDate;
}

export interface DedupeResult<T extends ProjectedOccurrence> {
  /** Occurrences with no matching actual — these are still upcoming. */
  readonly remaining: readonly T[];
  /** Occurrences suppressed, with the actual that suppressed each. */
  readonly suppressed: readonly {
    readonly occurrence: T;
    readonly byActualId: string;
    readonly periodKey: PeriodKey;
  }[];
}

/**
 * Remove projected occurrences already recorded as real transactions.
 * Pure. Order-independent in `actuals`. Preserves `occurrences` order in
 * `remaining`.
 */
export function dedupeMaterialized<T extends ProjectedOccurrence>(
  occurrences: readonly T[],
  actuals: readonly MaterializedActual[],
  rules: readonly RecurrenceRule[],
): DedupeResult<T>;
```

The `suppressed` half of the result is not diagnostic padding. Safe to Spend's
breakdown must be able to say "rent is not in Upcoming Expenses because you
already paid it on the 9th" — see
[safe-to-spend.md](safe-to-spend.md#function-contract), where explaining the
number is a stated UX requirement (spec §9).

`rules` is passed in because `periodKeyFor` needs each rule's frequency and
anchor to key an actual's occurrence. Callers already have the rules loaded.

### Multiple actuals for one period

If two actuals map to the same `(ruleId, periodKey)` — the user recorded rent
twice — the occurrence is suppressed **once** (it can only be suppressed once)
and the *first actual by `(date, id)`* is reported as the suppressor.
`dedupeMaterialized` does **not** try to detect or repair the duplicate: that
is a data-quality concern for V2's duplicate detection, and silently hiding one
of the user's own transactions would be worse than showing both.

### Overdue occurrences

Both callers expand from `today`, so an occurrence whose date has passed with
nothing recorded against it is **not projected**: the app cannot tell a bill
that was paid but not recorded from one that was missed. Neither figure
subtracts it, so until it is recorded the balance reads high by that amount.

`unrecordedOccurrences` lists them instead
([M8-F06](../../tasks/backlog/m8-money-timeline.md#tasks)): the unpaid
occurrences of `[today - 31, today - 1]`, the most recent first, by the same
expansion and dedupe. The timeline page shows them as **not recorded yet**, each
with a way to record it, and no balance moves until the user does. One the user
added by hand has no link to its rule, so it is listed too, and the page says
not to record it again. Paused rules
are left out, and so are rules on accounts left out of Safe to Spend.

### Suggesting the bill a payment settles

> **Not built yet:** [M8-B12](../../tasks/backlog/m8-money-timeline.md#tasks)
> implements this rule and [M8-F07](../../tasks/backlog/m8-money-timeline.md#tasks)
> asks the question. Until then, a payment added by hand has no link.

Only an explicit link dedupes, so a payment typed into the add sheet leaves its
bill projected. The app may **suggest** the bill, and links it only when the
user says yes. A wrong automatic link would hide a real bill and make Safe to
Spend too high, which is worse than counting one twice.

An occurrence is suggested for an unlinked income or expense when all hold:

1. Its rule is active, and has the same type, currency and category. No
   category matches only no category. The account may differ.
2. Nothing settles it yet, by `dedupeMaterialized`.
3. It is due within 14 days of the payment's date, before or after, inclusive.
4. The amounts differ by at most 10% of the rule's, inclusive, compared in
   integers: `abs(paid - rule) * 10 <= rule`.

If several qualify, take the fewest days from the payment, then the smallest
difference in amount, then the earlier due date, then the lower rule id. So the
answer never depends on row order. None qualifying means no suggestion; the user
can still link a bill by hand.

**Worked example.** The balance is ₱42,000.00 and rent of ₱15,000.00 is due
1 October. On 28 September the user types in a rent payment of ₱15,000.00, in
the rule's category.

| | Balance | Rent still projected | Balance after 1 October |
|---|---|---|---|
| Before the payment | ₱42,000.00 | ₱15,000.00 | ₱27,000.00 |
| Payment saved, not linked | ₱27,000.00 | ₱15,000.00 | **₱12,000.00**, wrong: rent counted twice |
| Payment linked to 1 October | ₱27,000.00 | none | ₱27,000.00 |

1 October is 3 days away and the amounts are equal, so it is suggested. A
payment of ₱13,500.00 or ₱16,500.00 would be too; ₱13,499.99 or ₱16,500.01
would not. Paid on 17 September it would be suggested; on 16 September it would
not.

## Edge cases

| Case | Behaviour | Why |
|---|---|---|
| `isActive === false` | `[]` | Paused rules project nothing; the row is kept for history |
| `from > to` | `[]` | Empty horizon is a legal query, not an error |
| `from === to`, occurrence that day | `[that date]` | Both ends inclusive |
| `startOn` after `to` | `[]` | Rule has not begun inside the window |
| `endOn` before `from` | `[]` | Rule already finished |
| `endOn` exactly on an occurrence | **Included** | `end_on` is inclusive |
| `endOn` one day before an occurrence | Excluded | — |
| `startOn` inside the window | First occurrence is `startOn` itself | `k = 0` |
| `startOn` before the window | Closed-form `k0`, no iteration from `k=0` | Performance; see [Algorithm](#algorithm) |
| Monthly, anchor 31, February | 28 (or 29 in a leap year) | Clamp, never roll into March |
| Monthly, anchor 31, month after February | **31**, not 28 | Anchor preservation |
| Monthly, anchor 30, February | 28 / 29 | Same clamp |
| Monthly, anchor 29, leap February | **29** — no clamp | `daysInMonth(2028, 2) === 29` |
| Monthly, anchor 29, non-leap February | 28 | Clamp |
| Yearly, anchor Feb 29, non-leap year | Feb 28 | Clamp; anchor still 29 for the next leap year |
| Yearly, anchor Dec 31 | Dec 31 every year | No clamping needed; December always has 31 |
| Quarterly, anchor Nov 30 | Nov 30 → Feb 28 → May 30 → Aug 30 → Nov 30 | Clamp in Feb only, anchor preserved |
| Weekly across a DST transition | Exactly +7 calendar days | No clock arithmetic exists to skew — [the timezone rule](#the-timezone-rule) |
| Weekly across a year boundary | +7 days, ignores ISO week numbering | Anchored, not week-numbered |
| Biweekly in a 53-ISO-week year | Still exactly +14 days | Anchored, not week-numbered |
| Occurrence past 9999-12-31 | Does not exist: expansion stops, `occurrenceAt` throws | `YYYY-MM-DD` cannot hold it |
| Horizon spanning >400 occurrences | Truncated at `MAX_OCCURRENCES_PER_RULE`, `truncated: true` | Bounded allocation |
| `startOn` day 29/30/31 with `frequency: 'weekly'` | Day-of-month is irrelevant; +7 days | Only month-stepping frequencies clamp |
| Actual with `recurringTransactionId === null` | Never suppresses anything | Only an explicit link dedupes |
| Occurrence of a rule not in `rules`, or an actual that names a rule but no occurrence | **Throws** | It cannot be keyed, and guessing would count a bill twice; the database check rules out the second |
| Actual linked to a rule not in `rules` | Ignored, no throw | A deleted rule's orphaned actual must not crash a dashboard |
| Actual dated outside the window | **Still suppresses** the occurrence it names | A bill paid on the 9th suppresses the 12th's occurrence even when the window starts on the 10th, so callers load actuals by `occurrenceOn`, not by their own date |
| Rent due 1 October, paid 30 September | October's occurrence suppressed | The payment names 1 October; its own month is irrelevant |
| Occurrence before `today` with nothing recorded | Not projected | See [Overdue occurrences](#overdue-occurrences) |
| Two actuals, same period | Occurrence suppressed once; first by `(date, id)` reported | Deterministic; no silent repair |
| Actual for period `k`, occurrence for `k+1` | `k+1` **survives** | Paying this fortnight does not pay the next one |
| Occurrence list empty | `{ remaining: [], suppressed: [] }` | Identity |
| Actuals list empty | `{ remaining: occurrences, suppressed: [] }` | Identity — MVP's normal case |
| Invalid `CalendarDate` (`2026-02-30`) | `toCalendarDate` throws | Validated at the `lib/validation` edge; core assumes well-formed |

## Invariants for property tests

Over generated rules (all five frequencies, anchors 1–31, start dates spanning
2020–2035 including every leap year) and generated windows.

| # | Invariant | Statement |
|---|---|---|
| **R1** | Ascending | `expandOccurrences` output is strictly increasing |
| **R2** | No duplicates | consecutive outputs are never equal |
| **R3** | In window | every output `d` satisfies `from ≤ d ≤ to` |
| **R4** | In rule bounds | every output satisfies `startOn ≤ d` and (`endOn === null ∨ d ≤ endOn`) |
| **R5** | Window monotonicity | widening the window never removes an occurrence: `[f2,t2] ⊇ [f1,t1] ⇒ expand(f1,t1) ⊆ expand(f2,t2)` |
| **R6** | Window additivity | `expand(a,b) ∪ expand(addDays(b,1),c) === expand(a,c)`, disjointly |
| **R7** | Closed form agrees with iteration | `expandOccurrences` equals a naive `k = 0, 1, 2, …` filter, for windows small enough to brute-force |
| **R8** | Anchor preservation | for month-stepping rules, if `daysInMonth(occ) ≥ anchorDay` then `occ.day === anchorDay` |
| **R9** | Clamp bound | `occ.day === min(anchorDay, daysInMonth(occ.year, occ.month))` |
| **R10** | Month coverage | a `monthly` rule active all window yields exactly one occurrence per calendar month in the window's interior |
| **R11** | Fixed step | `weekly`/`biweekly` consecutive outputs differ by exactly 7 / 14 days |
| **R12** | Determinism | identical inputs yield identical output arrays, run to run and process to process |
| **R13** | Timezone independence | output is bit-identical under any `process.env.TZ` — the regression test for [the timezone rule](#the-timezone-rule) |
| **R14** | Inactive is empty | `!isActive ⇒ []` for every window |
| **R15** | `occurrenceAt` monotone | `k1 < k2 ⇒ occurrenceAt(k1) ≤ occurrenceAt(k2)` (non-strict: clamping can tie? no — see note) |
| **R16** | `firstOccurrenceOnOrAfter` consistency | it equals `expandOccurrences(rule, d, farFuture)[0] ?? null` |
| **R17** | Dedupe partition | `remaining.length + suppressed.length === occurrences.length`, and the two sets are disjoint |
| **R18** | Dedupe subset | `remaining ⊆ occurrences`, order preserved |
| **R19** | Dedupe idempotent | `dedupe(dedupe(o, a).remaining, a).remaining === dedupe(o, a).remaining` |
| **R20** | Dedupe order-independent | shuffling `actuals` does not change `remaining` |
| **R21** | Dedupe needs a link | actuals with `recurringTransactionId === null` never change the result |
| **R22** | Period key injectivity | for a fixed rule, distinct occurrences map to distinct period keys |
| **R23** | Period key stability | `periodKeyFor(rule, occ)` does not depend on the window it was expanded with |

R13 runs the canonical fixtures under five `TZ` values inside the unit suite,
and first checks that the zone really changed. It is cheap, and with the lint
ban on `Date` in `lib/core` it covers every historical variant of the timezone
bug.

R15's note: `occurrenceAt` is **strictly** increasing for all five frequencies.
Clamping cannot produce a tie because consecutive month-steps land in different
months, and the key includes the month.

## Canonical unit-test fixtures

`tests/unit/core/recurrence/`. The tables in this document are the
fixtures — transcribe them literally.

### `RECURRENCE_FIXTURE_MONTHEND_ANCHOR_31`

The [worked table](#worked-table--anchor-day-31-monthly-from-2026-01-31) above,
as an `it.each`. This is the headline fixture; a regression here is a
user-visible wrong bill date.

```typescript
{
  rule: {
    id: 'rule-rent',
    frequency: 'monthly',
    startOn: '2026-01-31',
    endOn: null,
    isActive: true,
  },
  from: '2026-01-01',
  to: '2027-02-28',
  expectedIso: [
    '2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30',
    '2026-05-31', '2026-06-30', '2026-07-31', '2026-08-31',
    '2026-09-30', '2026-10-31', '2026-11-30', '2026-12-31',
    '2027-01-31', '2027-02-28',
  ],
}
```

The assertion that matters most is `expectedIso[2] === '2026-03-31'` — the
anchor-preservation case. Name that `it` explicitly: *"returns to the 31st in
March, not 28th"*.

### `RECURRENCE_FIXTURE_LEAP_FEB_29`

Anchor `2028-02-29`, `yearly`, window `2028-01-01 … 2032-12-31`:

```typescript
expectedIso: ['2028-02-29', '2029-02-28', '2030-02-28', '2031-02-28', '2032-02-29']
```

### `RECURRENCE_FIXTURE_BIWEEKLY_ANCHORED`

Anchor `2026-01-02` (Friday), `biweekly`, window `2026-01-01 … 2026-04-01`:

```typescript
expectedIso: [
  '2026-01-02', '2026-01-16', '2026-01-30',
  '2026-02-13', '2026-02-27', '2026-03-13', '2026-03-27',
]
```

Every consecutive gap is exactly 14 days — assert that directly, not just the
list, so the intent survives a fixture edit.

### `RECURRENCE_FIXTURE_WEEKLY_DST`

Anchor `2026-03-01`, `weekly`, window `2026-03-01 … 2026-04-05`. Run under
`TZ=Europe/Berlin` (spring-forward 2026-03-29), `TZ=America/Santiago`
(fall-back 2026-04-04), `TZ=Asia/Manila` (no DST), and `TZ=UTC`. All four must
produce byte-identical output:

```typescript
expectedIso: [
  '2026-03-01', '2026-03-08', '2026-03-15',
  '2026-03-22', '2026-03-29', '2026-04-05',
]
```

`2026-03-29` is the spring-forward date in Berlin and `2026-04-05` is the
window's inclusive end — two boundary conditions in one fixture.

### `RECURRENCE_FIXTURE_END_DATE_INCLUSIVE`

`monthly`, anchor `2026-01-15`, `endOn: 2026-03-15`, window
`2026-01-01 … 2026-12-31`:

```typescript
expectedIso: ['2026-01-15', '2026-02-15', '2026-03-15']  // endOn included
```

And the mirror case with `endOn: 2026-03-14`, which must yield only January
and February.

### `RECURRENCE_FIXTURE_INACTIVE`

Same rule with `isActive: false` over a wide window: `[]`.

### `RECURRENCE_FIXTURE_DEDUPE_RENT_PAID_EARLY`

The canonical dedupe case, shared verbatim with
[safe-to-spend.md](safe-to-spend.md#canonical-unit-test-fixture) and
[money-timeline.md](money-timeline.md#canonical-unit-test-fixture).

```typescript
{
  today: '2026-09-10',
  rule: {
    id: 'rule-rent',
    frequency: 'monthly',
    startOn: '2025-01-12',
    endOn: null,
    isActive: true,
  },
  occurrences: [{ ruleId: 'rule-rent', date: '2026-09-12' }],
  actuals: [{
    id: 'txn-early-rent',
    recurringTransactionId: 'rule-rent',
    occurrenceOn: '2026-09-12',
    date: '2026-09-09',   // paid 3 days early
    amountMinor: 1_500_000,
  }],
  expected: {
    remaining: [],
    suppressed: [{
      occurrence: { ruleId: 'rule-rent', date: '2026-09-12' },
      byActualId: 'txn-early-rent',
      periodKey: '2026-09',
    }],
  },
}
```

Plus these variants:

| Variant | Expectation |
|---|---|
| Actual naming `2026-08-12` (previous period) | September's occurrence **survives** |
| Actual with `recurringTransactionId: null` | Occurrence **survives** |
| Rule due the 1st, `today` 2026-09-30, actual dated `2026-09-30` naming `2026-10-01` | October's occurrence **suppressed**: the month boundary |
| Weekly rule, actual dated the day before the occurrence it names | That occurrence **suppressed**, the next one **survives** |
| Actual amount `1_520_000` (landlord raised rent), same period | Occurrence **suppressed** — amount is not matched |

### `RECURRENCE_FIXTURE_TRUNCATION`

`weekly`, anchor `2020-01-01`, `endOn: null`, window
`2020-01-01 … 2035-01-01` (≈783 occurrences). Expect exactly
`MAX_OCCURRENCES_PER_RULE` entries and `truncated: true`.
