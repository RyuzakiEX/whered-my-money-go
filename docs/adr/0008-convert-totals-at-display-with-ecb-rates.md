# 0008 — Convert totals into the profile currency at display time, at stored ECB rates

| | |
|---|---|
| **Status** | Accepted |
| **Date** | 2026-12-12 |
| **Deciders** | @jorge |
| **Affects** | [money-and-rounding.md](../domain/money-and-rounding.md#single-currency-per-user), [data-model.md](../architecture/data-model.md#exchange_rates), [system-architecture.md](../architecture/system-architecture.md#non-goals), [rls-policies.md](../architecture/rls-policies.md#exchange_rates), [M9-B11 and M9-B12](../../tasks/backlog/m9-mvp-hardening-and-launch.md), and later Safe to Spend (M7) and the Timeline (M8) |

## Context

The MVP was single-currency per user: a row in a currency other than the
profile's made a total throw `MixedCurrencyError`, and the page showed
"figures unavailable". That held while the target user kept GCash, Maya and a
bank account all in pesos.

It breaks as soon as a user changes their profile currency. Every account,
transaction and budget keeps the currency it was recorded in (data-model.md
decision 7, deliberately), so the accounts total, the dashboard and the budget
page all go blank — for a user who did nothing wrong. The product owner asked
for totals to be recomputed across PHP, USD and EUR instead.

The forces in tension:

- **Exactness.** ADR-0005 makes money integer minor units precisely so no float
  touches it. A rate is a decimal ratio; multiplying by it must not reintroduce
  floats.
- **Honesty.** A converted figure is an estimate at some rate on some date. A
  user must be able to see that, or a converted total reads as a fact.
- **History.** A transaction is a historical fact in its own currency. Rewriting
  it into another currency loses that fact and makes every later rate question
  unanswerable.
- **Operations.** The app is Vercel plus Supabase on free plans. No container
  host, no paid API, and the project already refuses to put a service-role key
  in CI.

## Decision

> We will keep every amount in the currency it was recorded in, and convert a
> total into the profile currency only when it is shown, at the latest stored
> European Central Bank reference rate, which the database fetches itself on
> a schedule.

The specifics:

1. **Stored amounts never change currency.** No `amount_in_base_currency`
   column, no rewrite on a profile change. Conversion is a read-time step.
2. **The rate source is the ECB, via Frankfurter** (`api.frankfurter.dev`):
   free, no API key, open source, daily reference rates for PHP, USD and JPY
   against EUR. Only the allowlisted currencies are stored.
3. **The database fetches the rates.** `pg_cron` runs
   `refresh_exchange_rates()` hourly; it sends a `pg_net` request when none is
   outstanding and the last is three or more hours old, and collects earlier
   responses through `ingest_exchange_rates()`, which validates before storing.
   No key or secret exists anywhere. No client can read or write the table:
   signed-in users call `latest_exchange_rates()` (`security definer`), and
   each rate must fall inside its currency's plausible band, so a shifted
   decimal point is refused rather than stored.
4. **Rates are exact decimals.** `exchange_rates.per_eur` is `numeric(20,10)`
   (a ratio, not money, so ADR-0005's ban on `numeric` money columns does not
   apply), read only as text through `latest_exchange_rates()`, and turned into an
   exact BigInt fraction in `lib/core`. A cross rate (USD → PHP) is the ratio of
   two per-euro rates, computed in the same exact arithmetic.
5. **One rate for everything: the latest complete one.** Balances, monthly
   totals and budget spend all convert at the same rate, so figures on one
   screen agree with each other. Each converted figure says so, with the rate's
   date ("Converted at ECB rates of 11 Dec 2026").
6. **Rounding happens once per converted amount**, half away from zero, the
   rule [money-and-rounding.md](../domain/money-and-rounding.md#division-and-rounding)
   already uses. Rows are summed exactly in their own currency first, then each
   currency's sum is converted, so a month of transactions rounds once, not once
   per transaction.
7. **`lib/core` stays pure.** The rates are injected like `today`; the
   conversion functions do no I/O and read no clock.
8. **No rate is still an answer.** With no complete set of rates stored, a
   total that spans currencies keeps today's behaviour: "figures unavailable",
   never a guessed number. A single-currency total never needs a rate.
9. **A budget's limit stays in its own currency.** A limit is the user's intent,
   not a fact to convert; a budget set before a currency change stays listed
   separately, editable and deletable, as it is today. Spend against a budget
   in the profile currency is converted like any other total.

## Consequences

### What this makes easier

- Changing the profile currency no longer blanks the app.
- A user with a USD freelance account and a PHP bank account sees one total.
- History stays exact: switching the profile currency back restores every
  figure, because nothing stored changed.
- Safe to Spend (M7) and the Timeline (M8) inherit one conversion step instead
  of each deciding their own.

### What this makes harder

- **Converted figures are estimates.** They move when the rate moves, even
  when no transaction changed. The rate date on screen is the mitigation.
- **One rate for the past.** Last March's spending converts at today's rate,
  not March's. Simple and consistent, and wrong for anyone comparing a past
  month to what they actually paid. The table keeps every day's rates, so a
  per-date conversion stays possible later without new data.
- **An external dependency.** If Frankfurter stops answering, rates go stale
  (with their date shown) rather than the app breaking; if it changes its
  response shape, `ingest_exchange_rates` refuses it and records why.
- **The job trusts `pg_net`'s response table**, which every database role can
  write. No client can reach the `net` schema today; the job still takes only
  the single response created after its request, and the plausibility bands
  limit what a planted one could set. Exposing `net` through PostgREST would
  break this assumption.
- **The plausibility bands need a look if a currency moves a lot.** A real rate
  outside its band is refused (and recorded), so rates stop updating for that
  currency until the band is widened by a migration.
- **A paused free-tier database misses its fetches.** The every-two-days ping
  (M9-B10) keeps both projects awake; the date on screen covers the rest.
- **Two new extensions** (`pg_cron`, `pg_net`) in every environment, and the
  first table no user owns.

### What this forecloses

- Converting at transaction time and storing the result. Reversible only by a
  data migration, so it is not done.
- Treating the rate as authoritative for anything but display. No write path
  converts.

## Alternatives considered

### Convert stored amounts on a profile change

**Rewrite every amount into the new currency when the profile changes.**
Rejected: it destroys the historical fact (₱450 for lunch becomes $7.80
forever), rounds every row, and makes the original unrecoverable. A second
currency change compounds the damage.

### Keep throwing (the MVP rule)

**Leave mixed currency as an error.** Rejected because it now has a real
victim: any user who changes currency loses their totals, and the product owner
asked for conversion.

### Fetch rates from Vercel Cron or a GitHub workflow

**A scheduled route in the app, or the existing live-smoke workflow, writes the
rates.** Rejected: the writer needs a credential that can write a table no user
owns — a service-role key in Vercel or GitHub, or an endpoint secret — and the
project refuses to place a service key in CI. Inside the database, the job
needs no credential at all.

### Self-host Frankfurter

**Run the open-source server in a container.** Rejected: neither Vercel nor
Supabase hosts containers, so it would add a third platform for one daily
number.

### Fetch on demand when a page renders

**Call the API from the server on each request, cached.** Rejected: it puts a
third-party round trip on the critical path of the dashboard, and an outage
there becomes an outage here.

### A paid or keyed API (Open Exchange Rates, exchangerate.host, …)

Rejected for now: a key to store and rotate, for intraday precision that daily
totals do not need.

## Revisit when

- Users ask for historical accuracy (convert each month at its own rates).
- A currency outside the ECB's list is added to the allowlist.
- Frankfurter becomes unreliable or adds keys or limits.
- A write path needs conversion (for example a transfer between accounts in
  different currencies) — that is a product decision, not a display one.

## References

- [ADR-0005](0005-money-as-integer-minor-units.md) — integer minor units
- [money-and-rounding.md](../domain/money-and-rounding.md#single-currency-per-user) — the rule this replaces, and its stated migration path
- [data-model.md decision 7](../architecture/data-model.md#7-currency-char3-denormalized-onto-transactions) — why every row keeps its currency
- <https://frankfurter.dev> — the API; <https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html> — the source
- Supabase docs: `pg_cron` and `pg_net`
