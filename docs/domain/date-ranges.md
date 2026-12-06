# Date ranges

**One sentence:** `presetRange` turns one of spec §16's date presets into an
inclusive range of **calendar dates** on an injected `today`, and every range
that includes the current month runs to that month's **end**, not to today.

The presets first appear in the transactions filter bar (M3-F03). Reports
(spec §16), when built, reuse the same function, so "last 3 months" can never mean one
thing on the transactions page and another on a chart.

Related: [recurrence.md](recurrence.md#the-timezone-rule),
[../architecture/state-and-caching.md](../architecture/state-and-caching.md#url-as-view-state)

## The presets

`today` is the user's calendar date in their profile timezone. Both ends are
inclusive.

| Preset (URL value) | From | To | On 2026-11-20 |
|---|---|---|---|
| This month (`this-month`) | 1st of this month | last day of this month | 2026-11-01 – 2026-11-30 |
| Last month (`last-month`) | 1st of last month | last day of last month | 2026-10-01 – 2026-10-31 |
| Last 3 months (`last-3-months`) | 1st of the month 2 months back | last day of this month | 2026-09-01 – 2026-11-30 |
| Last 6 months (`last-6-months`) | 1st of the month 5 months back | last day of this month | 2026-06-01 – 2026-11-30 |
| This year (`this-year`) | January 1 | December 31 | 2026-01-01 – 2026-12-31 |
| Custom (`custom`) | `from`, if given | `to`, if given | either end may be open |

## Decisions

The spec lists the presets without defining them. These were decided in
M3-F03:

- **Whole months, not rolling days.** "Last 3 months" counts calendar months
  (the current one and the two before it), not the last 90 days. A month is
  the unit budgets and reports already use.
- **The current month runs to its end.** A scheduled (future-dated)
  transaction later this month is part of "this month". Stopping at today would
  hide it on a page that otherwise lists scheduled rows.
- **Last month excludes this month.** It is the previous whole month only.

## Implementation rules

- The math works on the `YYYY-MM-DD` parts, never on `Date` instants, so no
  timezone can shift a boundary.
- `today` is a parameter (`lib/core/dates/date-range.ts`): month lengths, leap
  February, and year boundaries are ordinary test inputs.
- In a URL, a preset is stored by name (`?range=last-month`), not as the
  resolved dates. A bookmarked "this month" keeps meaning this month.
