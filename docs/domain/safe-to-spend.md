# Safe to Spend

**Shape in one sentence:** one number answering "how much can I spend today
without breaking a commitment I have already made", computed as current
spendable balance plus expected income minus everything already promised to
bills, savings, and debt within the current period — returned with a per-term
breakdown, because a number the user cannot interrogate is a number they will
not trust.

This is the product's headline differentiator (spec §9, spec §29). Spec §9
gives the identity and a worked example; it deliberately leaves the terms
loose. **Pinning them down is this document's job.** Every ambiguity below is
resolved here so that [M7](../../tasks/backlog/m7-safe-to-spend.md) is
implementable without inventing product decisions.

Related: [money-timeline.md](money-timeline.md) (shares the dedupe module),
[goal-projection.md](goal-projection.md) (defines `PlannedSavings`),
[recurrence.md](recurrence.md) (expands the occurrences),
[money-and-rounding.md](money-and-rounding.md) (the arithmetic rules),
[../architecture/data-model.md](../architecture/data-model.md) (the columns this
needs), [../architecture/state-and-caching.md](../architecture/state-and-caching.md)
(when the number is recomputed).

## Contents

- [The identity](#the-identity)
- [Horizon](#horizon)
- [CurrentBalance](#currentbalance)
- [ExpectedIncome](#expectedincome)
- [UpcomingExpenses](#upcomingexpenses)
- [PlannedSavings](#plannedsavings)
- [DebtPayments](#debtpayments)
- [The MVP degradation path](#the-mvp-degradation-path)
- [Status bands](#status-bands)
- [Function contract](#function-contract)
- [Edge cases](#edge-cases)
- [Invariants for property tests](#invariants-for-property-tests)
- [Canonical unit-test fixture](#canonical-unit-test-fixture)

## The identity

Spec §9, verbatim:

```text
Current Balance
+ Expected Income
- Upcoming Expenses
- Planned Savings
- Debt Payments
----------------
Safe to Spend
```

As an expression over integer minor units:

```text
safeToSpendMinor =
    currentBalanceMinor
  + expectedIncomeMinor
  - upcomingExpensesMinor
  - plannedSavingsMinor
  - debtPaymentsMinor
```

Every term is a **non-negative** magnitude except `currentBalanceMinor`, which
may be negative (an overdrawn account, a net-negative position). The signs live
in the formula, not in the values — the same rule the schema follows, where
`amount_minor` is always positive and `transaction_type` carries the direction.
See [money-and-rounding.md](money-and-rounding.md#the-representation) and
[data-model.md](../architecture/data-model.md).

> [!IMPORTANT]
> There is no rounding anywhere in this computation. Every input is already an
> integer minor unit and addition is exact. `PlannedSavings` is the only term
> whose *derivation* divides, and that rounding happens inside
> [goal-projection.md](goal-projection.md) before it reaches here. Safe to
> Spend itself never introduces a fractional centavo.

## Horizon

Spec §9 says "upcoming" without saying how far ahead. Unbounded lookahead makes
the number meaningless — every future bill for the rest of your life is
"upcoming" — so a window is required.

**Definition.** The horizon `H` is the inclusive calendar-date range
`[today, periodEnd]`, where `periodEnd` is the **last day of the current budget
period**. For the MVP the budget period is the calendar month (spec §11 says
monthly budgets), so:

```text
today     = 2026-09-09          (injected, never read from the clock)
periodEnd = 2026-09-30
H         = [2026-09-09, 2026-09-30]   inclusive at both ends
```

All four adjustment terms — `ExpectedIncome`, `UpcomingExpenses`,
`PlannedSavings`, `DebtPayments` — are computed over `H` and only `H`.

**Why month-end rather than a rolling 30 days.** The user's mental model is
monthly: salary arrives monthly, rent is due monthly, budgets reset monthly
(spec §11), goals contribute monthly (spec §13). A rolling window would answer
a question nobody asks and would make the number drift downward every day as
next month's rent slid into view. Month-end means the number has a clear
meaning — *spendable before this month closes* — and resets predictably.

**The cost of that choice, stated honestly.** On the 28th of the month the
horizon is three days wide, so `ExpectedIncome` is near zero while
`UpcomingExpenses` still holds whatever is left. The number gets tight at
month-end. That is arguably correct (you *are* tight at month-end), but it is a
known sharp edge; a configurable or rolling horizon is a post-MVP improvement,
and the type below already carries `horizon` explicitly so adding it is a
caller change, not a rewrite.

**Both ends inclusive.** A bill due today counts. A bill due on the last day of
the month counts. Off-by-one at a period boundary is the classic bug here, so
the contract states it rather than leaving it to the implementation.

**"Due today" means scheduled, not recorded.** The inclusive start applies to
items that have not happened yet: a recurring occurrence due today with no
matching actual. A *transaction* dated today is actual —
`account_balances` counts `occurred_on <= today` — so it is already in
`CurrentBalance`. Future-dated transactions therefore enter `ExpectedIncome`
and `UpcomingExpenses` only when `occurred_on > today`; counting one dated
today again would move the number twice for one payment.

## CurrentBalance

> The sum of balances of the user's **spendable** accounts as at `today`.

Three refinements over "add up the accounts", each of which changes the answer:

### 1. Derived, never stored

The balance comes from the `account_balances` view — opening balance plus the
signed sum of transactions — not from a stored `accounts.balance` column. See
[../architecture/data-model.md](../architecture/data-model.md#derived-views).
A stored mutable balance drifts from the transaction history, and when it does,
Safe to Spend confidently reports a number derived from a lie.

### 2. Excludes accounts flagged out

`accounts.exclude_from_safe_to_spend` (boolean, default `false`) removes an
account from this term.

**Why the flag is needed — this is a data-model addition justified by spec §9.**
Spec §5 lists "Savings account" as an account type. A user with ₱200,000 in an
emergency fund is not free to spend ₱200,000 this month; showing them a Safe to
Spend figure that includes it makes the headline feature actively misleading,
which is worse than not having it. The flag lets the user say "this money is
not in play", which is exactly the distinction Safe to Spend exists to draw.

Defaults on account creation:

| `account_type` | `exclude_from_safe_to_spend` default | Reasoning |
|---|---|---|
| `cash` | `false` | Immediately spendable |
| `bank` | `false` | Immediately spendable |
| `ewallet` | `false` | Immediately spendable (GCash, Maya) |
| `savings` | **`true`** | Set aside by intent; the user can opt it in |
| `credit_card` | `false` | Included, but as a liability — see below |
| `other` | `false` | Unknown; the user can exclude it |

The default is a suggestion, not a rule: the user may flip any account either
way, and the UI explains what the flag does.

### 3. Credit cards are liabilities, not balances

A credit card's `account_balances` row is negative when money is owed (charges
are expenses against it; payments are transfers into it). It enters
`CurrentBalance` **as that negative number**, never as available credit.

Available credit is borrowing capacity, not money the user has. A budgeting app
that counts a ₱50,000 credit limit as ₱50,000 of spendable money is not a
budgeting app, it is a trap. So:

```text
currentBalanceMinor = Σ current_balance_minor
                      over accounts where exclude_from_safe_to_spend = false
```

with credit-card balances contributing their (usually negative) value directly.

**Implemented once, in `lib/core/accounts/spendable-balance.ts`** (M2-F01), as
`spendableBalanceMinor(accounts, currency)`. It is the accounts list's total,
and M7-B01 must call it for this term rather than re-derive the sum, so the
accounts page and the Safe to Spend breakdown cannot disagree. It also skips
archived accounts and throws `MixedCurrencyError` on a counted account in
another currency.

## ExpectedIncome

> Income the user can reasonably expect to receive within `H`, and has not
> received yet.

Two sources, unioned then deduplicated:

1. **Recurring income occurrences** falling in `H` — a monthly salary, a
   biweekly retainer — expanded from `recurring_transactions` where
   `type = 'income'`, via
   [`expandOccurrences`](recurrence.md#function-contract).
2. **Future-dated income transactions** — a one-off invoice the user has
   recorded with `occurred_on` in the future. See
   [scheduled transactions](#the-mvp-degradation-path).

Then **deduplicated against actuals**: if the September salary has already
landed as a real transaction, its recurring occurrence must not also be counted.
Same rule as `UpcomingExpenses`, same shared module —
[`dedupeMaterialized`](recurrence.md#deduplication).

Only income dated **strictly after `today`** and **on or before `periodEnd`**
counts. A transaction dated `today` is actual: `account_balances` already counts
it (`occurred_on <= today`), so it is sitting in `CurrentBalance`, and counting
it twice is the single most likely way to overstate this number. (Recurring
occurrences due `today` with no matching actual are still expected — the dedupe
above settles those.)

> [!NOTE]
> **Expected income is a forecast, and forecasts are wrong.** A freelancer's
> "expected" invoice may not arrive. This is why the breakdown is mandatory: the
> user can see that ₱15,000 of their Safe to Spend rests on an invoice, and
> discount it themselves. The number does not pretend to certainty it lacks.

## UpcomingExpenses

> Money already committed to leave the user's spendable accounts within `H`.

Three sources, unioned then deduplicated:

1. **Recurring expense occurrences** in `H` — rent, internet, subscriptions
   (spec §15's examples) — from `recurring_transactions` where
   `type = 'expense'`.
2. **Future-dated expense transactions** — a bill the user has scheduled,
   dated **strictly after `today`**. One dated `today` is actual and already
   reduced `CurrentBalance`; see [Horizon](#horizon).
3. **Credit-card minimum payments** due in `H` — these are counted in
   [`DebtPayments`](#debtpayments), not here, to keep the breakdown legible.
   Stated explicitly so nobody double-counts them.

### The dedupe rule, and why it matters

**The failure it prevents:** rent is due on the 12th and the user pays it early
on the 9th. Now there is a real ₱15,000 expense transaction *and* a recurring
occurrence for the 12th still inside `H`. Naively summing both deducts ₱30,000
for one ₱15,000 bill, and Safe to Spend under-reports by the price of a month's
rent. The user stops trusting the number, and they are right to.

**The rule.** A payment recorded against a rule names the occurrence it
settles, and that occurrence is dropped:

```text
(recurring_transaction_id, periodKey(recurring_occurrence_on))
```

The match is on the occurrence named, never on the day the money moved, so rent
due 1 October and paid 30 September still settles October. Full definition and
the multiple-actuals case: [recurrence.md](recurrence.md#deduplication).

This module is **shared verbatim** with the Money Timeline. Two
implementations of this rule would drift, and the day they drift is the day the
timeline and the Safe to Spend card disagree in front of the user.

## PlannedSavings

> The savings contributions the user still needs to make this period to stay on
> track for their active goals.

Defined in full in [goal-projection.md](goal-projection.md#plannedsavings--the-term-safe-to-spend-consumes).
Summarised here because it is the term most likely to be implemented wrongly:

```text
plannedSavingsMinor =
  Σ over active goals of
      max(0, effectiveMonthlyTargetMinor(goal) - contributedThisPeriodMinor(goal))
```

Two details that are easy to get wrong:

- **`max(0, …)` is applied per goal, not to the sum.** A goal the user has
  over-funded this month must not create a negative term that subsidises
  under-funding another goal. Over-saving on the Japan trip does not free up
  money that was earmarked for the emergency fund.
- **Remaining, not the full target.** If the goal needs ₱10,000/month and the
  user has already contributed ₱10,000, the remaining requirement is ₱0 — that
  money has already left `CurrentBalance` as a contribution, and charging it
  again would double-count. A contribution that was only logged has not left,
  and stays reserved.

`effectiveMonthlyTargetMinor` is the user's explicit monthly commitment when
they set one, otherwise the requirement derived from the target date, measured
from the start of the month (M6-B05). Goals with `status != 'active'`, goals
already met, undated goals with no commitment, and goals past their target date
with no commitment contribute `0`. See
[goal-projection.md](goal-projection.md#plannedsavings--the-term-safe-to-spend-consumes).

## DebtPayments

> Minimum payments falling due within `H` on credit and loan accounts.

**MVP model:** debt minimums are represented as ordinary scheduled or recurring
expenses against the `credit_card` account, so this term is populated from the
same expansion machinery as `UpcomingExpenses` — filtered to those whose
account is a `credit_card`, or which the user has marked as a debt payment.

It is a **separate breakdown line** even though it is mechanically similar to
`UpcomingExpenses`, because spec §9's arithmetic shows it separately and the
user thinks about it separately. Debt is emotionally and financially distinct
from the electricity bill.

**What the MVP does not do:** amortisation, interest accrual, minimum-payment
calculation from a statement balance and an APR, or payoff scheduling. A real
debt model is V3 (`V3-M23 Debt Planner`). Until then this term is exactly as
good as the scheduled expenses the user records, and the doc says so rather
than implying more.

## The MVP degradation path

> [!IMPORTANT]
> **This section is what lets M7 ship before the V2 recurrence engine.**

`ExpectedIncome` and `UpcomingExpenses` are defined above in terms of recurring
transactions — but `recurring_transactions` is spec §15, listed as **V2**, and
Safe to Spend is **MVP**. M7 would be blocked on V2 if the formula strictly
required it.

**The substitute:** a transaction whose `occurred_on` is in the future is a
**scheduled transaction**. It is a real row in `transactions`, it belongs to an
account and a category, and it simply has not happened yet.

That gives a clean two-stage rollout with no rewrite. The second stage was
planned for V2-M10 and moved to M8 (2026-12-27): M8 lets a user create rules, and
a rule the Timeline shows but this figure ignores would put two contradictory
answers on one dashboard.

| Stage | `ExpectedIncome` / `UpcomingExpenses` source | Shipped in |
|---|---|---|
| **MVP** | Future-dated `transactions` only | [M7](../../tasks/backlog/m7-safe-to-spend.md) |
| **With recurring rules** | Future-dated transactions **∪** expanded recurring occurrences, deduplicated | [M8-B10](../../tasks/backlog/m8-money-timeline.md#tasks) |

The function signature does not change between stages. `SafeToSpendInput`
carries already-resolved `ScheduledItem[]`; assembling that list from one source
or two is the *query's* problem, not the pure function's. This is the practical
payoff of keeping `lib/core` free of I/O — the algorithm cannot tell which stage
it is in, so it needs no branch for it.

Two consequences to state plainly:

- **Future-dated transactions must be excluded from every "actual" aggregate.**
  A bill scheduled for the 25th is not September spending yet. Monthly totals,
  budget progress, and cash-flow charts all filter to `occurred_on <= today`.
  This constraint is a foot-gun with a wide blast radius, so it is called out in
  [../architecture/data-model.md](../architecture/data-model.md) and in the M4
  aggregate tasks as well as here.
- **`CurrentBalance` must exclude them too.** The `account_balances` view sums
  transactions `where occurred_on <= today`. Otherwise a scheduled bill would
  reduce the balance *and* appear in `UpcomingExpenses` — double-counted, in the
  opposite direction from the dedupe bug, and just as wrong.

## Status bands

Spec §9's UX shows `🟢 Safe to spend: ₱23,500`. The colour needs a rule.

An absolute threshold cannot work: ₱5,000 is comfortable for a student and
alarming for someone with ₱80,000 of monthly outflow. So the band is relative
to the user's own income scale.

```text
periodIncomeMinor = expectedIncomeMinor + income already received this period

green  (🟢)   safeToSpend >  0.15 × periodIncomeMinor
amber  (🟡)   safeToSpend >  0                          (and not green)
red    (🔴)   safeToSpend <= 0
```

| Band | Meaning | Copy direction (spec §32) |
|---|---|---|
| 🟢 green | Comfortable buffer | *"Good news: future-you still has money."* |
| 🟡 amber | Positive but thin | Factual, gently cautionary. No alarm. |
| 🔴 red | Committed beyond available funds | **Non-judgmental**, actionable. Never scolding. |

**The 15% figure is an opinionated default, not a derived truth.** It is
documented as tunable, lives in one named constant (`GREEN_BUFFER_PERCENT`), and
has a unit test at each boundary. It exists so the UI has a rule at all rather than a hardcoded guess
scattered across components.

**When `periodIncomeMinor` is 0** — a user with no income recorded yet — the
green threshold degenerates to `> 0`, collapsing green and amber. Handled
explicitly: with zero known income the band is amber whenever positive, because
claiming a comfortable buffer against unknown income is a claim the data does
not support.

**Red is a design responsibility, not just a colour.** Spec §32 requires a
non-judgmental tone, and this is the state where that matters most — the user is
already stressed. The state gets its own copy and its own layout treatment; see
[../architecture/frontend-architecture.md](../architecture/frontend-architecture.md)
and task `M7-F03`.

## Function contract

```typescript
// lib/core/safe-to-spend/types.ts

/** A calendar date in the user's timezone. Never a UTC instant. */
type CalendarDate = string; // 'YYYY-MM-DD' — see recurrence.md

/** Integer minor units (centavos). Never a float. */
type Minor = number;

type SafeToSpendTermKey =
  | 'currentBalance'
  | 'expectedIncome'
  | 'upcomingExpenses'
  | 'plannedSavings'
  | 'debtPayments';

/** One thing that contributed to a term — the row the UI links to. */
interface Contribution {
  readonly sourceKind: 'account' | 'transaction' | 'recurring' | 'goal';
  readonly sourceId: string;
  readonly label: string;          // 'Rent', 'BPI Savings', 'Japan Trip'
  readonly amountMinor: Minor;     // magnitude, always >= 0 except balances
  readonly date?: CalendarDate;    // when it falls, for dated items
}

interface SafeToSpendTerm {
  readonly key: SafeToSpendTermKey;
  readonly totalMinor: Minor;
  readonly sign: 1 | -1;           // how it enters the identity
  readonly contributions: readonly Contribution[];
}

interface SafeToSpendInput {
  /** Injected. lib/core never reads the clock. */
  readonly today: CalendarDate;
  readonly horizon: { readonly from: CalendarDate; readonly to: CalendarDate };
  readonly currency: string;       // single currency per user in the MVP

  readonly accounts: readonly {
    readonly id: string;
    readonly label: string;
    readonly type: AccountType;
    readonly balanceMinor: Minor;  // from account_balances, may be negative
    readonly excludeFromSafeToSpend: boolean;
  }[];

  /** Future-dated transactions ∪ deduplicated recurring occurrences. */
  readonly scheduled: readonly {
    readonly id: string;
    readonly label: string;
    readonly date: CalendarDate;
    readonly amountMinor: Minor;   // always positive
    readonly direction: 'in' | 'out';
    readonly isDebtPayment: boolean;
    readonly sourceKind: 'transaction' | 'recurring';
  }[];

  readonly goals: readonly {
    readonly id: string;
    readonly label: string;
    readonly remainingContributionMinor: Minor; // already max(0, …) per goal
  }[];

  /** Income already received this period, for the status band only. */
  readonly receivedIncomeThisPeriodMinor: Minor;
}

interface SafeToSpendResult {
  readonly totalMinor: Minor;
  readonly status: 'green' | 'amber' | 'red';
  /** Ordered exactly as spec §9's arithmetic layout. */
  readonly terms: readonly SafeToSpendTerm[];
  readonly currency: string;
  readonly horizon: { readonly from: CalendarDate; readonly to: CalendarDate };
}

/**
 * Pure. No I/O, no clock, no env. Same input always yields the same output.
 */
export function computeSafeToSpend(input: SafeToSpendInput): SafeToSpendResult;
```

### As built (M7-B01, M7-B02)

`lib/core/safe-to-spend/compute.ts` implements the contract above, with these
differences (types in `lib/core/safe-to-spend/types.ts`):

- **The band is `safeToSpendStatus`** in `lib/core/safe-to-spend/bands.ts`
  (M7-B02), compared in exact integers: 15% of an income is rarely a whole
  centavo, and the threshold is never rounded. A negative
  `receivedIncomeThisPeriodMinor` throws.
- **Accounts are `Pick<Account, …>`** — `name` (the label), `currency` and
  `archivedAt` included — because `CurrentBalance` *is*
  `spendableBalanceMinor`, the accounts total, which currency-checks and skips
  archived accounts. Its filter is exported as `spendableAccounts`, which lists
  the contributions, so the lines and the total use one rule.
- **`plannedSavings` replaces `goals`.** It is `computePlannedSavings(...).perGoal`
  ([goal-projection.md](goal-projection.md#plannedsavings--the-term-safe-to-spend-consumes))
  passed through unchanged; an entry reserving `0` (met, inactive, past due)
  gets no contribution line. A negative entry throws.
- **Each `ScheduledItem` carries `currency`**, checked like an account's: the
  query converts or refuses, and `lib/core` asserts
  ([money-and-rounding.md](money-and-rounding.md#single-currency-per-user)).
- **`sourceKind` decides the start of the horizon.** A `transaction` counts
  only when dated after `today` (one dated today is actual); a `recurring`
  occurrence counts from `today`. Dedupe against actuals is the caller's: the
  query runs it, and the input is already deduplicated.
- **`Contribution` is named `SafeToSpendContribution`**, since
  [the glossary](../product/glossary.md) already uses *contribution* for goals.
- **The horizon must start on `today`** and end on or after it; otherwise
  `InvalidHorizonError`. A non-positive scheduled amount or an incoming debt
  payment throws `InvalidSafeToSpendInputError` (its parent class).
- Dated contributions are ordered by date, ties in input order; accounts and
  goals keep input order.

### As built (M7-B04): what the query hands over

`lib/server/queries/safe-to-spend.ts` assembles the input from the user's
accounts, their goals, and one SQL function,
[`safe_to_spend_schedule`](../architecture/data-model.md#safe_to_spend_schedule--what-is-already-committed).
It settles what this document left open:

- **Only movements of spendable accounts are scheduled items.** A bill or an
  income on an excluded or archived account moves nothing `CurrentBalance`
  counts, so it is not listed. Every item therefore leaves the total unchanged
  on the day it happens: it moves from its term into the balance.
- **A scheduled transfer counts only as money leaving**: out of a spendable
  account into one that is not, an ordinary upcoming expense, or a debt
  payment when the destination is a credit card the user left out. Between two
  spendable accounts it nets to zero. One coming *back* from an excluded
  account is **not** counted until it happens: set-aside money is not safe to
  spend while it is still set aside.
- **An expense on a credit card is a debt payment**, per
  [DebtPayments](#debtpayments).
- **A transfer scheduled for a goal is charged once.** A contribution may be
  dated ahead and linked to its transfer (M6-F03). If that transfer is an
  upcoming expense, the contribution counts as already contributed
  (`chargedAsScheduled`), or the same ₱10,000 would leave under both
  `UpcomingExpenses` and `PlannedSavings`. It is credited with no more than the
  transaction moves.
- **A contribution dated this month counts only for the money that left** *(decided
  2026-12-18)*: what its linked expense or transfer took out of the spendable
  accounts. "No, just log it", a move between two spendable accounts, and a
  payment from an excluded account all leave `CurrentBalance` as it was, so the
  money stays reserved and the figure does not move. The same holds for one
  dated ahead with no transfer. The goal's saved amount and `achieved` status
  count all of them, so `computePlannedSavings` takes them back out.
- **The cost of that rule:** a user who records a transfer on its own and then
  logs the contribution separately has the money counted as gone *and* still
  reserved until the month ends, because nothing links the two. The figure is
  too low, never too high. Choosing the account in the contribution sheet
  records both together and avoids it.
- **`receivedIncomeThisPeriodMinor`** is the income in spendable accounts from
  the 1st to today.
- **Other currencies are converted** at the latest ECB rate before
  `computeSafeToSpend` sees them
  ([ADR-0008](../adr/0008-convert-totals-at-display-with-ecb-rates.md)), and
  the view says so (`convertedAt`). Without a stored rate it throws
  `MixedCurrencyError`.

### As built (M8-B10): recurring rules

- **The rules and their payments come from
  [`timeline_schedule`](../architecture/data-model.md#timeline_schedule--what-the-money-timeline-is-built-from)**,
  read next to `safe_to_spend_schedule`. `upcomingOccurrences` in
  `lib/core/recurrence` expands and dedupes them, for this figure and for the
  Money Timeline.
- **Only `rules` and `payments` are used from that read.** Its scheduled rows
  stop at 500; `safe_to_spend_schedule`'s do not.
- **A recurring expense on a credit card is a debt payment**, as a scheduled
  one is.
- **One rule can give several items**, all with the rule's id. The id and the
  date together identify one.

### Why the result is a breakdown, not a number

Spec §9's whole premise is that a bare balance is unhelpful. Replacing it with a
different bare number would repeat the mistake — the user has no reason to
believe ₱23,500 rather than ₱42,000 unless they can see where the difference
went.

So the return type is a breakdown, and three things follow from that:

1. **The drawer needs no second query.** `M7-F02` renders `terms` directly,
   laid out to mirror spec §9's arithmetic.
2. **Every line is traceable.** Each `Contribution` carries `sourceId`, so the
   UI links "Rent −₱15,000" to the transaction that caused it.
3. **The invariant is checkable.** The terms must sum to the total, and a
   property test asserts it — so a UI that renders the breakdown can never
   disagree with the headline figure.

Returning a scalar and recomputing the parts in the component would put money
math in a Client Component, which
[../architecture/source-structure.md](../architecture/source-structure.md)
forbids for exactly this reason.

## Edge cases

| Case | Behaviour | Reasoning |
|---|---|---|
| No accounts at all | `total = 0`, status red, all terms present and empty | `red ⟺ total <= 0` has no exception ([invariant 10](#invariants-for-property-tests)). The card shows a new user an explanation of what to add instead of a band (`M7-F03`) |
| All accounts excluded | `currentBalance = 0` | The user asked for this; respect it |
| Negative total balance | `total` is negative, status red | Truthful. Red copy handles it non-judgmentally |
| No goals | `plannedSavings = 0` with an empty contribution list | Not an error |
| Goal already met | Contributes `0` | Nothing left to set aside |
| Goal target date in the past | Contributes `0`; goal surfaces as needing attention elsewhere | Dividing by zero or negative months is meaningless |
| Income transaction dated exactly `today` | In `CurrentBalance`; **not** in `ExpectedIncome` | It is actual (`occurred_on <= today`); counting it again overstates the number |
| Expense transaction dated exactly `today` | In `CurrentBalance`; **not** in `UpcomingExpenses` | Same rule; counting it again understates the number |
| Recurring occurrence due `today`, no matching actual | Counted | Horizon is inclusive at both ends; dedupe drops it once paid |
| Expense dated exactly `periodEnd` | Counted | Horizon inclusive |
| Recurring occurrence already paid | Dropped by dedupe | The rent-paid-early bug |
| Two actuals in one period for one rule | One occurrence dropped, both actuals stand in the balance | The second payment is real money that really left |
| `credit_card` with a positive balance | Enters as positive (the user overpaid) | Arithmetically consistent; rare but valid |
| Transfer between two spendable accounts | **Excluded entirely** | Moving money is not spending it; both legs net to zero |
| Scheduled transfer into an excluded account | Counted as leaving | It ends in an account the headline does not count |
| Scheduled transfer out of an excluded account | Ignored until it happens | Set-aside money is not safe to spend while it is still set aside |
| Transfer scheduled for a goal | Counted once, as leaving | Reserving it as planned savings too would charge it twice |
| Mixed currencies across accounts | **Throws** `MixedCurrencyError` | Silently adding ₱ to $ is the worst possible outcome. MVP is single-currency; see [money-and-rounding.md](money-and-rounding.md) |
| `horizon.to` before `horizon.from` | **Throws** `InvalidHorizonError` | A caller bug; fail loudly |
| Scheduled item outside `H` | Ignored | That is what the horizon is for |
| `receivedIncomeThisPeriodMinor = 0` | Green band unreachable; amber when positive | Cannot claim a buffer against unknown income |

## Invariants for property tests

These hold for **all** valid inputs and are the specification a property-based
test suite encodes (fast-check, in
`tests/unit/core/safe-to-spend/invariants.test.ts`). They catch the class of
bug that example-based tests miss.

1. **Breakdown sums to the total.**
   `Σ term.totalMinor × term.sign === result.totalMinor`
   The single most important invariant: the UI can never contradict the headline.

2. **Adding an expense never increases Safe to Spend.**
   For any scheduled expense `e` inside `H`:
   `compute(input + e).totalMinor <= compute(input).totalMinor`

3. **Adding income never decreases it.**
   Symmetric to (2).

4. **Monotonic in balance.** Increasing any included account's balance by `δ > 0`
   increases the total by exactly `δ`.

5. **Excluded accounts have no effect.** Changing the balance of an account with
   `excludeFromSafeToSpend = true` leaves the total unchanged.

6. **Determinism.** Same input, same output — always. No clock, no randomness.

7. **Integrality.** Every returned amount is a safe integer. No fractional
   centavo can appear, since the function only adds and subtracts integers.

8. **Horizon boundedness.** Scheduled items outside `[from, to]` never affect the
   result.

9. **Dedupe idempotence.** Computing over occurrences that were already
   deduplicated changes nothing.

10. **Band consistency.** `status === 'red'` ⟺ `totalMinor <= 0`.

## Canonical unit-test fixture

Spec §9's worked example is **the** reference case. It appears verbatim in the
product spec, in the unit test, and in the E2E test (`M7-B06`), so all three
agree on what correct means.

```text
Current balance       ₱42,000
Expected income       ₱15,000
Upcoming bills       -₱18,500
Savings target       -₱10,000
Debt payments         -₱5,000
--------------------------------
Safe to spend         ₱23,500
```

`STS_FIXTURE_SPEC_S9` — in minor units, with `today = 2026-09-09` and a
September month-end horizon:

| Term | Sign | Minor units | Composition |
|---|---|---|---|
| `currentBalance` | `+` | `4_200_000` | Cash ₱5,000 + BPI ₱37,000 |
| `expectedIncome` | `+` | `1_500_000` | Freelance invoice ₱15,000, due Sep 20 |
| `upcomingExpenses` | `−` | `1_850_000` | Rent ₱15,000 (Sep 12) + Internet ₱1,800 (Sep 25) + Electricity ₱1,700 (Sep 28) |
| `plannedSavings` | `−` | `1_000_000` | Emergency Fund, ₱10,000 remaining this month |
| `debtPayments` | `−` | `500_000` | Credit card minimum ₱5,000 (Sep 15) |
| **total** | | **`2_350_000`** | **= ₱23,500** |

```typescript
// tests/unit/core/safe-to-spend/compute.test.ts
it('reproduces spec §9 exactly', () => {
  const result = computeSafeToSpend(STS_FIXTURE_SPEC_S9);
  expect(result.totalMinor).toBe(2_350_000);   // ₱23,500
  expect(result.status).toBe('green');         // > 0.15 × 15,000_00 (M7-B02)
  expect(sumTerms(result.terms)).toBe(result.totalMinor);
});
```

The status is green because ₱23,500 > 0.15 × ₱15,000 = ₱2,250.

### Required companion fixtures

| Fixture | Asserts |
|---|---|
| `STS_FIXTURE_EMPTY` | New user: total 0, red (the card replaces the band), all five terms present and empty |
| `STS_FIXTURE_NEGATIVE` | Committed beyond funds: negative total, red |
| `STS_FIXTURE_AMBER_BOUNDARY` | Exactly at `0.15 × periodIncome` — green requires strictly greater |
| `STS_FIXTURE_RED_BOUNDARY` | Exactly `0` → red, not amber |
| `STS_FIXTURE_PAID_EARLY` | Rent paid on the 9th for a rule dated the 12th: counted **once** |
| `STS_FIXTURE_EXCLUDED_SAVINGS` | ₱200,000 savings account excluded: does not inflate the total |
| `STS_FIXTURE_CREDIT_CARD_DEBT` | Card balance −₱8,500 reduces `currentBalance` |
| `STS_FIXTURE_TRANSFER` | An own-account transfer changes nothing |
| `STS_FIXTURE_MIXED_CURRENCY` | Throws `MixedCurrencyError` |
| `STS_FIXTURE_MONTH_END` | `today = 2026-09-28`: a three-day horizon still computes correctly (a separate test covers `today = periodEnd`) |

Coverage floor for `lib/core/safe-to-spend/**` is **95%** — higher than the 90%
that applies to the rest of `lib/core`. This is the number the product is named
after; see
[../../workflow/07-definition-of-ready-and-done.md](../../workflow/07-definition-of-ready-and-done.md).
