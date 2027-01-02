# Success Criteria

**The bar:** spec §31 lists nine questions. If a user can answer all nine
quickly in the running app, the MVP succeeded. This document turns each into a
testable criterion, names the milestone that delivers it, and names the E2E test
that proves it.

Spec §31 closes with: *"If the application can answer these questions clearly,
the MVP is successful."* That is the definition of done for the whole MVP, so it
gets to be checkable rather than aspirational.

## The nine questions

| # | Question | Answered by | Milestone | E2E test |
|---|---|---|---|---|
| 1 | How much money do I have? | Accounts list total + dashboard balance tile | M2 → M4 | `accounts.spec.ts` |
| 2 | How much did I earn this month? | Monthly income tile | M3 → M4 | `dashboard-metrics.spec.ts` |
| 3 | How much did I spend? | Monthly expenses tile | M3 → M4 | `dashboard-metrics.spec.ts` |
| 4 | Where did my money go? | Spending breakdown by category | M4 | `spending-breakdown.spec.ts` |
| 5 | **How much can I safely spend?** | **Safe to Spend hero card + breakdown** | **M7** | `safe-to-spend.spec.ts` |
| 6 | What bills are coming up? | Money Timeline + upcoming expenses widget | M8 | `timeline.spec.ts` |
| 7 | Am I staying within my budget? | Budget page progress bars | M5 | `budget-progress.spec.ts` |
| 8 | How much have I saved? | Goals page progress | M6 | `goals.spec.ts` |
| 9 | Am I on track for my savings goal? | Goal projected completion date | M6 | `goals.spec.ts` |

**Groundwork for Q2–Q4 (M3):** `transactions.spec.ts` (M3-B10) proves the
record-and-find path those three questions stand on. Income and expenses are
recorded through the UI, listed with explicit signs, found by category through
a URL filter that survives a reload, and edits and deletes move the account
balances, while a transfer leaves the total unchanged. It does not answer the
questions itself: the tiles and breakdown that do arrive in M4, so no box below
is ticked for it.

`M9-B05` completes the suite and holds it to a hard bar: **every question
covered by an assertion, under 10 minutes, flake-free over three consecutive
runs.**

## Criteria in detail

### 1. How much money do I have?

- [x] Accounts page lists every non-archived account with its current balance — *M2-F01*
- [x] A total across spendable accounts is shown — *M2-F01; `accounts.spec.ts`*
- [x] Balances are **derived** from transactions, not a stored column — *M2-B02 (in M3): the `account_balances` view, opening balance plus actual transactions; every account read takes its balance from it*
- [ ] Credit-card balances display as negative (owed), never as available credit — *M2-F01 shows a negative balance as negative (minus sign, destructive colour) and adds it to the total as a negative; what makes a card's balance negative is charges against it, which arrive with M3*
- [x] Excluded accounts are visibly distinguished from spendable ones — *M2-F01: a "Not counted in Safe to Spend" badge*
- [x] Dashboard balance tile agrees with the accounts page total — *M4-B05: `dashboard-metrics.spec.ts` compares them on the demo seed*

**Reachable in:** one click from the dashboard.

### 2. How much did I earn this month?

- [x] Monthly income tile shows the current period's income — *M4-B05: the exact figure on the demo seed, worked out independently of lib/core*
- [x] Transfers between own accounts are **excluded** — *M4-B05: the seed has transfers this month and the exact figures still match*
- [x] Scheduled (future-dated) transactions are **excluded** — *M4-B05: the seed's scheduled rows change no figure and are absent from recent transactions*
- [x] A month-over-month delta is shown — *M4-F01; exact on the demo seed in M4-B05*
- [ ] Correct on the 1st of the month (a single day elapsed, not a divide-by-zero) — *no division exists (M4-B01), but the E2E runs on today's date; proving the 1st end to end needs a controllable clock, left to `M9-B05`*

**Reachable in:** zero clicks — on the dashboard.

### 3. How much did I spend?

- [x] Monthly expenses tile shows the current period's spending — *M4-B05*
- [x] Transfers and scheduled transactions **excluded** — *M4-B05*
- [x] Month-over-month delta shown — *M4-B05*
- [x] Savings tile equals income − expenses (spec §8) — *M4-B05*

**Reachable in:** zero clicks.

### 4. Where did my money go?

- [x] Spending breakdown by category for the period — *M4-B05: `spending-breakdown.spec.ts`, each category's exact amount on the demo seed*
- [ ] Category colours come from the user's own category records
- [x] Percentage shares sum to **exactly 100%** (largest-remainder rounding) — *M4-B05: the legend's shares sum to 10,000 basis points*
- [x] Clicking a category opens the transactions list filtered to it — *M4-B05 (a segment) and M4-F03 (a legend row)*
- [x] An accessible fallback table carries the same numbers — *M4-F03*
- [x] Empty state guides a user with no transactions yet — *M4-F03, and M4-F05's first-run checklist*

**Reachable in:** zero clicks. This is the question the product is named after.

### 5. How much can I safely spend? ⭐

The differentiator. Spec §9.

- [x] Hero card at the top of the dashboard, the most prominent element
- [x] Status band 🟢 / 🟡 / 🔴, **stated in text as well as colour**
- [x] Breakdown drawer shows all five terms in spec §9's arithmetic layout
- [x] Each breakdown line lists its contributing items, linked to source records
- [x] Terms **sum to** the headline figure — asserted by a property test
- [x] Recomputes when a transaction, account, or goal changes (budgets do not enter it)
- [x] Spec §9's example reproduces exactly: ₱42,000 + ₱15,000 − ₱18,500 − ₱10,000 − ₱5,000 = **₱23,500**
- [x] Negative state uses non-judgmental copy and offers a next step
- [x] Breakdown is a real `<table>` with headers, screen-reader navigable

**Reachable in:** zero clicks, and it is the first thing the eye lands on.

### 6. What bills are coming up? ⭐

Spec §10.

- [x] Timeline page lists upcoming events chronologically from a `TODAY` anchor
- [x] Each event shows its projected balance after
- [x] Ordering is deterministic; income sorts before expense on the same date
- [x] Shortfall date highlighted when the projection goes negative
- [x] Horizon selector: 7 / 30 / 60 / 90 days
- [x] Filters by account, category, and direction, reflected in the URL
- [x] A filtered projection is **labelled as filtered**
- [x] Dashboard widget shows the next few commitments, linking to the timeline
- [ ] A bill paid early appears **once**, not twice, when it is recorded from
      the bill or linked to it. Recording works; one typed into the ordinary add
      sheet cannot be linked yet, so it is still projected (M8-B12, M8-F07)

**Reachable in:** one click, plus a dashboard widget.

**Proven by** `timeline.spec.ts` (M8-B08): spec §10's example in order with every
balance, a shortfall named by its date, and a recorded early payment shown once.
`timeline-page.spec.ts` covers the direction filter and the filtered label. The
other filters, the longer horizons and same-date ordering are proven below the
browser, in `timeline-page.test.tsx`, `timeline-controls.test.tsx` and
`build.test.ts`.

### 7. Am I staying within my budget?

Spec §11.

- [x] Budget page shows one row per budgeted category as `spent / limit` — *M5-B07: `budget-progress.spec.ts` asserts `₱0.00 / ₱10,000.00`, then `₱9,200.00 / ₱10,000.00`*
- [x] Progress bar coloured by status, with status also in text — *M5-F01's status token, with `budget-page.test.tsx` asserting the words; M5-B07 asserts the text moves On track → Getting close → Over budget, and the old text is gone*
- [x] Over-budget rows render correctly (two of spec §11's four examples are over) — *M5-B07: `₱10,200.00 / ₱10,000.00`, the bar reading `102% used`; spec §11's four rows in M5-B04's unit fixture*
- [x] `remaining` may be negative and is never clamped to zero — *M5-B04 unit tests; M5-B07 asserts `-₱200.00 left` on screen*
- [x] Period switcher for viewing past periods — *M5-F01: previous / next month links, past months read-only, asserted by `budget-page.spec.ts`*
- [x] Dashboard budget-health widget lists at-risk and exceeded categories — *M5-B07 (at risk: Food appears once it reaches 92%); `budget-health.spec.ts` (exceeded: the seed's Housing)*
- [x] At-risk copy matches spec §32's voice — *M5-B07 asserts "Hala. You’re getting close to your Food budget."*
- [x] Progress updates immediately after a matching expense — *M5-B07: each expense added from the global sheet shows on the budget row without a reload*

**Reachable in:** zero clicks for the warning, one for the detail.

### 8. How much have I saved?

Spec §13.

- [x] Goals page shows each goal as `saved / target` (spec §13's format) — *M6-B07: `goals.spec.ts` asserts `₱0.00 / ₱120,000.00`, then `₱42,000.00 / ₱120,000.00` and `35% saved`, through the UI only*
- [x] Progress bar or ring per goal — *M6-F01's bar, its value asserted (`aria-valuenow` 35) by M6-B07*
- [x] Current amount is **derived** from contributions, not stored — *M6-B01 has no `current_amount` column; M6-B06's `goal_progress` view sums the contributions on read*
- [x] Contributions are addable from the goal card — *M6-F03's Add money sheet; M6-B07 adds ₱42,000 through it, and `contribution-sheet.spec.ts` moves real money between accounts*
- [x] Dashboard widget shows active goals (spec §8) — *M6-F03; M6-B07 asserts the widget's `₱42,000.00 / ₱120,000.00` and 35% match the card*

**Reachable in:** one click, plus a dashboard widget.

### 9. Am I on track for my savings goal?

- [x] Each goal shows its **projected completion date** — *M6-B07: ₱78,000 left at ₱42,000 a month projects the month two ahead, asserted exactly*
- [x] Required monthly contribution shown, and updates live while editing a goal — *M6-B07: ₱20,000.00 a month for six months, ₱13,000.00 once ₱42,000 is in; `goal-dialog.spec.ts` watches it change as the amount and date are typed (M6-F02)*
- [x] Projected vs target date compared visibly — *M6-F01: side by side, the projected one in amber and announced when behind; M6-B07 asserts "Not yet (behind the target date)"*
- [x] *"At this rate, never"* handled explicitly when the contribution rate is not positive — *M6-B07: "Not yet" and "Not moving right now. Add your first contribution and we’ll project a date.", never a date*
- [x] A goal already met, and one past its target date, both render sensibly — *met: M6-B07 contributes past the target and asserts Reached, "Done! You hit ₱5,000.00. 🎉" and the celebration; past its date: "Past its target date, with ₱X to go" (`goal-copy.test.ts`), and the dialog accepts a past date with a note (`goal-dialog.test.tsx`)*

**Reachable in:** one click.

## Cross-cutting requirements

Spec §31 says *"quickly"* and *"clearly"*, which are requirements too.

### Quickly

| Requirement | Where |
|---|---|
| Questions 2, 3, 4, 5 answerable with **zero clicks** from the dashboard | Dashboard layout |
| Every other question within **one click** | Sidebar nav, spec §25 |
| Dashboard TTFB < 600 ms, LCP < 2.5 s against the 5,000-transaction seed | `M9-B03` |
| `+ Add Transaction` reachable from anywhere | `M3-F01` |

### Clearly

| Requirement | Where |
|---|---|
| Every figure formatted with the profile currency, `₱` default | `lib/utils/money.ts` |
| No figure conveyed by colour alone | `M9-F01` |
| AA contrast, both themes | `M9-F01` |
| Every route usable at 360 px, touch targets ≥ 44 px | `M9-F02` |
| Charts carry an accessible fallback table | `M4-F02`, `M4-F03` |
| Empty states explain what to do next, in spec §32's voice | Per feature |
| Bad news is non-judgmental and actionable | [frontend-architecture.md](../architecture/frontend-architecture.md#brand-voice) |

## The real test

Spec §33 sets a different kind of bar:

> Build the smallest product that makes the user say: *"Ohhh. Now I know where
> my money is going."*

The nine questions are checkable; that sentence is not. It is worth keeping in
view anyway, because a product could pass every checkbox above and still fail
it — nine correct numbers arranged badly do not produce that reaction. Question
4 and question 5, on one screen, understood without effort, are what do.
