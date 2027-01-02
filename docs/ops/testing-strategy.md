# Testing Strategy

**Shape in one sentence:** thousands of fast unit tests on the money math,
enough integration tests to prove authorization actually works, and a thin
browser suite covering only the nine questions the product exists to answer.

Related: [../adr/0004-testing-stack-vitest-playwright.md](../adr/0004-testing-stack-vitest-playwright.md),
[../domain/](../domain/) (each doc names its canonical fixtures),
[../../workflow/07-definition-of-ready-and-done.md](../../workflow/07-definition-of-ready-and-done.md),
[../../workflow/08-ci-gates.md](../../workflow/08-ci-gates.md).

## The shape of the pyramid

```text
        ╱ E2E ╲          ~15 tests    Playwright, Chromium
       ╱───────╲                      The 9 spec §31 questions
      ╱ Integr. ╲        ~60 tests    Vitest + local Supabase
     ╱───────────╲                    Actions, queries, RLS
    ╱    Unit     ╲      ~400 tests   Vitest, pure
   ╱───────────────╲                  lib/core money math
  ╱     pgTAP       ╲     ~40 tests   In-database
 ╱───────────────────╲                Row Level Security isolation
```

Deliberately bottom-heavy. The money math has enormous input variety and no
dependencies, so it is cheap to test exhaustively — and it is where a bug costs
the user money. The browser suite is expensive and flaky by nature, so it stays
thin and covers only end-to-end truths nothing else can.

## The four layers

| Layer | Tool | Runs against | Speed | Answers |
|---|---|---|---|---|
| **Unit** | Vitest | Nothing — pure functions | ms | Is the math right? |
| **pgTAP** | `supabase test db` | Local Postgres | seconds | Can a user reach another's rows? |
| **Integration** | Vitest | Local Supabase | seconds | Do actions validate, authorize, and persist? |
| **E2E** | Playwright | Running app + DB | minutes | Can a user actually do this? |

### Unit — `tests/unit/`

Everything in `lib/core`, plus `lib/utils`. No database, no network, no clock.

`lib/core` is pure by construction
([source-structure.md](../architecture/source-structure.md#why-libcore-is-quarantined)),
so a unit test is a function call with an expected value. `today` is injected,
which means month-boundary and leap-year cases are ordinary test inputs rather
than something requiring a fake clock.

**Every domain doc names its canonical fixture**, drawn from the product spec's
own worked example:

| Fixture | Asserts | Source |
|---|---|---|
| `STS_FIXTURE_SPEC_S9` | ₱23,500 | [safe-to-spend.md](../domain/safe-to-spend.md#canonical-unit-test-fixture) |
| `TIMELINE_FIXTURE_SPEC_S10` | Order + projected balances | [money-timeline.md](../domain/money-timeline.md#canonical-unit-test-fixture) |
| `BUDGET_FIXTURE_SPEC_S11` | Four-row progress | [budget-forecasting.md](../domain/budget-forecasting.md#canonical-unit-test-fixtures) |
| `BUDGET_FIXTURE_SPEC_S12` | Projection arithmetic | same |
| `RECURRENCE_FIXTURE_MONTHEND_ANCHOR_31` | Jan 31 → Feb 28 → **Mar 31** | [recurrence.md](../domain/recurrence.md) |

**Why this matters:** the same numbers appear in the product spec, the domain
doc, the unit test, and the E2E test. All four agree on what "correct" means, so
a disagreement is a test failure rather than a discussion.

**Component tests** live under `tests/unit/components/` and run in the same
project. The project's environment is `node`; a file that needs a DOM opts in
with a `// @vitest-environment jsdom` first line and uses Testing Library. They
cover behaviour a user depends on that has no browser-free equivalent — the
mobile drawer's Escape, backdrop, focus trap, and focus restore (`M0-F02`). They
do not replace E2E: jsdom has no layout, so breakpoints and visibility are E2E's
job.

**Design-token contrast** is a unit test too: `tests/unit/design/contrast.test.ts`
asserts WCAG AA for every token pair in both themes (`M0-F01`).

**Property tests** (fast-check) encode the invariants each domain doc lists —
"adding an expense never increases Safe to Spend", "the breakdown sums to the
total", "shuffling timeline input yields identical output". These catch the
class of bug example-based tests miss, and they are cheap because the functions
are pure.

### pgTAP — `supabase/tests/rls/`

Row Level Security tested **inside the database**, where it actually runs.

`M1-B03` builds a harness with two seeded users and a reusable
"table is user-isolated" assertion that every later milestone reuses. For each
table it asserts:

- User B selecting user A's rows returns **zero rows** (not an error — zero rows,
  which is what RLS does).
- User B inserting a row with A's `user_id` **fails**.
- User B updating or deleting A's rows **affects nothing**.
- **The cross-table case**: user B inserting a transaction referencing A's
  `account_id` **fails**. This is the subtle vulnerability described in
  [rls-policies.md](../architecture/rls-policies.md#cross-table-ownership), and
  it needs its own explicit test because a naive policy passes every other check.

Tested here rather than through the app because RLS is the last line of defence
([security-model.md](../security/security-model.md#the-three-layer-rule)) — a
test that goes through application code proves the app is careful, not that the
database is safe.

### Integration — `tests/integration/`

Server Actions and queries against a real local Supabase.

Covers what unit tests cannot: does the Zod schema reject what it should, does
the ownership re-check actually run, does the write persist the right columns,
do the cache tags get invalidated, does a cross-user attempt return not-found.

Each test runs in a transaction rolled back afterwards, so tests are order-
independent. Two users are always seeded, because "does this work" and "does
this work *only* for the owner" are the same test.

Mandatory for: every new Server Action, every new query, every mutation's cache
invalidation set.

### E2E — `tests/e2e/`

Playwright, Chromium only. A cross-browser matrix triples runtime for a suite
whose job is catching broken flows, not rendering differences.

**CI runs it against a production build** (`npm run build`, then
`playwright.config.ts` starts `npm run start`), with two retries, a trace on the
first retry, and screenshots on failure; the HTML report is uploaded on every
run. Locally there are no retries — a flaky test should be seen, not absorbed.

Alongside the smoke test (`M0-B09`), `tests/e2e/shell.spec.ts` asserts the app
shell's 768px breakpoint, the one `M0-F02` behaviour jsdom cannot see.

**Sessions.** App pages need a session since `M1-B06`. `tests/e2e/session.ts`
creates a fresh user per test through a real sign-up and hands the browser the
exact cookies `@supabase/ssr` writes — never a shared fixture account, so tests
run in parallel and repeat. **Accessibility** is checked with
`@axe-core/playwright` (`tests/e2e/auth-pages.spec.ts`, from `M1-F01`): zero
violations, at 1280px and 360px.

**Local runs against `next dev` can time out on a cold route.** The dev server
compiles each route on first request, and parallel workers hitting uncompiled
routes can exceed the 30s test timeout. Observed in `M1-F01`: one local run in
three failed two sign-up tests this way, while the same suite passed 54/54
(three repeats, retries off) against a production build. CI always uses the
production build. Locally, warm the routes or run
`npm run build && CI=1 npx playwright test --retries=0` before calling a test
flaky.

**The suite is scoped to spec §31's nine questions.** Each gets one assertion,
and each is owned by the milestone that makes it answerable:

| Question | Milestone |
|---|---|
| How much money do I have? | M2 |
| How much did I earn this month? | M3 → M4 |
| How much did I spend? | M3 → M4 |
| Where did my money go? | M4 |
| **How much can I safely spend?** | **M7** |
| What bills are coming up? | M8 |
| Am I staying within my budget? | M5 |
| How much have I saved? | M6 |
| Am I on track for my savings goal? | M6 |

`M9-B05` completes the suite and holds it to a hard bar: **under 10 minutes,
flake-free over three consecutive runs.** A flaky E2E suite gets ignored, and an
ignored suite is worse than none — it provides false confidence while consuming
CI minutes.

## Coverage thresholds

Enforced in `vitest.config.ts`, not in CI — so `npm run test` fails identically
on a developer's machine and in the pipeline.

| Scope | Floor | Why |
|---|---|---|
| `lib/core/safe-to-spend/**` | **95%** | The product is named after this number |
| `lib/core/timeline/**` | **95%** | The second named differentiator |
| `lib/core/**` (rest) | **90%** | All money math |
| Global | 60% | UI coverage has diminishing returns |

Coverage is a floor, not a goal. 95% on Safe to Spend with no property tests is
worse than 90% with them — the threshold catches untested files, while the
invariants catch untested *behaviour*.

## Fixtures and factories

`tests/fixtures/` holds builders with sensible defaults and overrides:

```typescript
const txn = aTransaction({ amountMinor: 150_000, type: 'expense' });
const user = aUserWithAccounts(['cash', 'bank']);
```

Rules:

- **Factories, not shared mutable fixtures.** A shared object one test mutates
  breaks another, and the failure is order-dependent and maddening.
- **Amounts always in minor units**, always integers. A factory that accepts
  `150.00` teaches the wrong habit.
- **The spec fixtures are frozen.** `STS_FIXTURE_SPEC_S9` reproduces spec §9
  exactly and is never adjusted to make a test pass — if it fails, the code is
  wrong.
- **`M4-B04`'s seed script is shared** across integration, E2E, and manual QA:
  six months of plausible transactions for a demo user, ~5,000 rows, which is
  also the performance baseline for `M9-B03`. See [the demo seed](#the-demo-seed).

### The demo seed

```bash
npm run db:seed:demo                          # anchor = today in Asia/Manila
npm run db:seed:demo -- --anchor=2026-12-07   # reproduce exact figures
```

It signs up `demo@example.com` (local password `demo-password-123`; preview
requires `DEMO_PASSWORD`) and writes:

- **Five accounts**: cash, a payroll bank account, an e-wallet, a credit card
  that ends **negative**, and a savings account with
  `exclude_from_safe_to_spend`.
- **About 5,000 transactions** from the first of the sixth month before the
  anchor through the anchor. There are two paydays a month, rent, utilities and
  subscriptions, plus 20-odd meals and rides a day, weekly groceries, and
  occasional larger purchases. It also includes uncategorised expenses and
  transfers for cash withdrawals, e-wallet top-ups, savings and the card bill.
- **Five recurring rules** (M8-B11): rent, internet, a streaming subscription,
  and a payday on the 15th and on the month's last day. Every past payment is
  linked to its rule, so none shows as not recorded.
- **The edge cases later milestones need**: two scheduled rows dated after the
  anchor, and next month's rent paid early and linked to its rule.

Properties to rely on:

- **Deterministic.** A fixed PRNG seed in
  [`scripts/seed-demo/generate.mjs`](../../scripts/seed-demo/generate.mjs), so
  the same anchor produces identical rows. A unit test pins a fingerprint;
  changing the generator means updating it on purpose. Figures for "this
  month" depend on the anchor, so tests that assert exact amounts pass one.
- **Idempotent.** Each run deletes the demo user (cascading to their rows) and
  recreates them.
- **Never production.** [`guard.mjs`](../../scripts/seed-demo/guard.mjs)
  allows only the local stack and the preview project, and refuses every other
  host.
- **E2E uses it as the `demo` Playwright project** (M4-B05):
  `dashboard-metrics.spec.ts` and `spending-breakdown.spec.ts` assert exact
  figures against it. The `demo-seed` setup project reseeds the demo user
  first, anchored on today in Asia/Manila, so the app's "this month" is the
  seed's. The expected figures come from `tests/e2e/demo.ts`, which sums the
  generator's own rows by hand and deliberately bypasses `lib/core`. Every
  other spec still makes its own user and runs in parallel. Running E2E
  locally therefore resets your demo user. CI needs the local stack's
  service-role key for this, and exports it in `e2e.yml`.
- **Budgets arrived with their table** (`M5-B01`): Housing ₱20,000, Food
  ₱50,000 and Transportation ₱12,000, for the anchor's month and the one
  before. Housing is always over, because next month's rent is paid early
  within this month, Food usually is, and Transportation is under. Over budget
  is the normal case, not an edge case. Goals arrive with `M6-B01`.

## Hosted E2E

The local suite signs up a fresh user per test. That must never be pointed at
a hosted project: on production it would write real accounts, and hosted Auth
rate-limits sign-ups. Hosted runs use seeded accounts instead (M9-B09).

```bash
npm run db:seed:smoke -- --target=preview      # once, and after a reset
npm run db:seed:smoke -- --target=production   # once
npm run test:e2e:preview      # local prod build on the preview project:
                              # demo-seed specs + live smoke
npm run test:e2e:production   # the deployed site: live smoke only
```

- **Preview** builds the app with the preview project's URL and anon key.
  Preview deployments sit behind Vercel's team login, which is why it uses a
  local build. It then reseeds `demo@example.com` there, and runs
  `dashboard-metrics` and `spending-breakdown` against exact figures, plus the
  smoke spec.
- **Production** runs only `live-smoke.spec.ts` against
  `https://whered-my-money-go.vercel.app`. It signs in **through the UI** as
  `smoke-test@example.com`, checks the fixed figures from
  `scripts/seed-smoke/data.mjs` (₱1,379.50 across one account and two rows
  dated 2026-01-15), then adds a ₱1.23 expense and deletes it again. **No user
  is created, and every run leaves the data as it found it.** A row left by an
  interrupted run is deleted at the start, by the smoke user through RLS.
- **Credentials** live in `.env.hosted.local`, which is gitignored and kept at
  0600. It holds `PREVIEW_SUPABASE_ANON_KEY`,
  `PREVIEW_SUPABASE_SERVICE_ROLE_KEY`, `PRODUCTION_SUPABASE_ANON_KEY`,
  `PRODUCTION_SUPABASE_SERVICE_ROLE_KEY` (only for reseeding the smoke
  account), `SMOKE_PASSWORD` and `DEMO_PASSWORD`. The keys come from the
  Supabase dashboard (Project settings → API keys) or the Management API.
  **No test reads a service-role key.** The preview run hands it only to the
  demo seed.
- **Targets are an allowlist.** `scripts/hosted/targets.mjs` pins `preview`
  and `production` to their project hosts and refuses any other name. The
  smoke seed only ever deletes and recreates its own user. The demo seed still
  refuses production.
- **It runs on a schedule** (M9-B10, [`live-smoke.yml`](../../.github/workflows/live-smoke.yml)).
  Every two days at 01:17 UTC, and on demand from the Actions tab, it runs
  `npm run test:e2e:production` and `npm run ping:hosted -- preview`. The ping
  signs in as the smoke account and reads its account, without a browser or
  a build. A failure emails the maintainer.
  - **Why:** free-tier Supabase projects pause after about a week without
    activity, which took production down twice. The schedule keeps both
    awake until the Pro plan at launch (M9-B06). This is a workaround that
    Supabase does not promise to honour, because Supabase decides what
    counts as activity.
  - **Secrets:** `PRODUCTION_SUPABASE_ANON_KEY`, `PREVIEW_SUPABASE_ANON_KEY`
    and `SMOKE_PASSWORD` only. There is never a service-role key.
  - **No artifacts:** the repository is public, and a Playwright trace records
    the typed password, so CI turns traces and screenshots off.
  - **Caveats:** GitHub disables scheduled workflows in a repository with no
    commits for 60 days. Reseeding the smoke account with a new
    `SMOKE_PASSWORD` means updating that secret too.
- `test:e2e:preview` replaces any local production build in `.next`. Run
  `npm run build` again before a local `npm run start`.

## What is not tested

Stated so the gaps are deliberate:

- **Visual regression.** No screenshot diffing. High maintenance, low signal at
  this scale; accessibility and responsive checks are manual passes in
  `M9-F01`/`M9-F02`.
- **Supabase's own behaviour.** We test our policies, not that Postgres enforces
  RLS correctly.
- **Cross-browser rendering.** Chromium only.
- **Load and stress testing.** Performance budgets are measured against the 5k
  seed (`M9-B03`), not under synthetic load.
