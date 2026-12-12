// The dashboard (M4): spec §8's command center, answering spec §31 Q2–Q4
// with zero clicks. A Server Component: every figure comes from
// getDashboardSummary (lib/core on the server) and arrives in the markup
// already computed; components only format and lay out.

import type { Metadata } from 'next';
import { redirect } from 'next/navigation';

import {
  MetricTiles,
  type MetricTileData,
} from '@/components/dashboard/metric-tiles';
import {
  parseRange,
  RANGE_LABELS,
  RangeSelector,
} from '@/components/dashboard/range-selector';
import { OnboardingChecklist } from '@/components/dashboard/onboarding-checklist';
import {
  BudgetHealthWidget,
  type BudgetHealth,
} from '@/components/dashboard/budget-health';
import { GoalsSlot, UpcomingSlot } from '@/components/dashboard/reserved-slots';
import { RecentTransactions } from '@/components/dashboard/recent-transactions';
import { SafeToSpendSlot } from '@/components/dashboard/safe-to-spend-slot';
import { CashFlowChart } from '@/components/charts/cash-flow-chart';
import { CategoryBreakdown } from '@/components/charts/category-breakdown';
import { budgetAlerts } from '@/lib/core/budgets/alerts';
import type { DateRangePreset } from '@/lib/core/dates/date-range';
import { MixedCurrencyError } from '@/lib/core/money/arithmetic';
import { listBudgets } from '@/lib/server/queries/budgets';
import { getDashboardSummary } from '@/lib/server/queries/dashboard';
import { getOnboardingProgress } from '@/lib/server/queries/onboarding';
import { getProfile } from '@/lib/server/queries/profile';

export const metadata: Metadata = { title: 'Dashboard' };

const NOTHING_THIS_MONTH = 'Nothing recorded this month yet.';
const NOTHING_LAST_MONTH = 'Nothing last month to compare.';

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [profile, params] = await Promise.all([getProfile(), searchParams]);
  if (!profile) redirect('/auth/signout');
  const range = parseRange(params['range']);

  const [summary, progress, budgetHealth] = await Promise.all([
    summaryOrNull(range),
    getOnboardingProgress(),
    budgetHealthOf(),
  ]);

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6">
      <h1 tabIndex={-1} className="text-2xl font-semibold outline-none">
        Dashboard
      </h1>
      <SafeToSpendSlot />
      {progress ? <OnboardingChecklist progress={progress} /> : null}
      {summary ? (
        <>
          <MetricTiles currency={summary.currency} tiles={tilesOf(summary)} />
          <BudgetHealthWidget
            health={budgetHealth}
            currency={summary.currency}
          />
          {/* Side by side on a wide screen, stacked on a phone. The
              breakdown comes first: spec §31 Q4 is the question the product
              is named after. */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <section
              aria-labelledby="breakdown-title"
              className="flex min-w-0 flex-col gap-4 rounded-xl p-4 ring-1 ring-foreground/10"
            >
              <h2 id="breakdown-title" className="text-lg font-semibold">
                Where did my money go?
              </h2>
              <CategoryBreakdown
                breakdown={summary.breakdown}
                currency={summary.currency}
                periodLabel="This month"
              />
            </section>
            <section
              aria-labelledby="cash-flow-title"
              className="flex min-w-0 flex-col gap-4 rounded-xl p-4 ring-1 ring-foreground/10"
            >
              <div className="flex flex-col gap-3">
                <h2 id="cash-flow-title" className="text-lg font-semibold">
                  Cash flow
                </h2>
                <RangeSelector current={range} />
              </div>
              <CashFlowChart
                series={summary.cashFlow}
                currency={summary.currency}
                rangeLabel={RANGE_LABELS[range]}
              />
            </section>
          </div>
          <GoalsSlot />
          <UpcomingSlot />
          <section
            aria-labelledby="recent-title"
            className="flex flex-col gap-4 rounded-xl p-4 ring-1 ring-foreground/10"
          >
            <h2 id="recent-title" className="text-lg font-semibold">
              Recent transactions
            </h2>
            <RecentTransactions items={summary.recent} today={summary.today} />
          </section>
        </>
      ) : (
        <section
          aria-labelledby="mixed-currency-title"
          className="flex flex-col gap-2 rounded-xl p-6 ring-1 ring-foreground/10"
        >
          <h2 id="mixed-currency-title" className="text-lg font-semibold">
            Figures unavailable
          </h2>
          <p className="text-muted-foreground">
            Some of your records are in a different currency from your profile’s
            ({profile.currency}), so these totals can’t be added up correctly.
            Check your currency in Settings.
          </p>
        </section>
      )}
    </div>
  );
}

/**
 * The summary, or null for a row in another currency than the profile's
 * (possible after a currency change in Settings): no figures rather than
 * wrong ones. Anything else still throws.
 */
async function summaryOrNull(range: DateRangePreset) {
  try {
    return await getDashboardSummary({ range });
  } catch (error) {
    if (!(error instanceof MixedCurrencyError)) throw error;
    return null;
  }
}

/**
 * This month's budgets, judged: the alerts worth raising, or why there are
 * none. Spend in another currency than the profile's makes listBudgets throw
 * (as the summary does); the widget then says so rather than guess.
 */
async function budgetHealthOf(): Promise<BudgetHealth> {
  let view;
  try {
    view = await listBudgets();
  } catch (error) {
    if (!(error instanceof MixedCurrencyError)) throw error;
    return { kind: 'unavailable' };
  }
  if (!view || view.items.length === 0) return { kind: 'none' };
  return { kind: 'budgets', alerts: budgetAlerts(view.items) };
}

type Summary = NonNullable<Awaited<ReturnType<typeof getDashboardSummary>>>;

function tilesOf(summary: Summary): MetricTileData[] {
  const spendable = summary.accounts.filter((a) => !a.excludeFromSafeToSpend);
  const active = summary.activity.current;
  const compared = summary.activity.prior;
  const monthly = (
    id: string,
    label: string,
    key: 'incomeMinor' | 'expensesMinor' | 'savingsMinor',
  ): MetricTileData => ({
    id,
    label,
    valueMinor: active ? summary.current[key] : null,
    emptyText: NOTHING_THIS_MONTH,
    deltaMinor: active && compared ? summary.delta[key] : null,
    deltaEmptyText: NOTHING_LAST_MONTH,
  });

  return [
    {
      id: 'balance',
      label: 'Current balance',
      valueMinor: summary.accounts.length > 0 ? summary.balanceMinor : null,
      emptyText: 'Add an account to see your balance.',
      deltaMinor: null,
      caption:
        spendable.length === summary.accounts.length
          ? `Across ${plural(spendable.length, 'account')}`
          : `Across ${plural(spendable.length, 'spendable account')}`,
    },
    monthly('income', 'Monthly income', 'incomeMinor'),
    monthly('expenses', 'Monthly expenses', 'expensesMinor'),
    monthly('savings', 'Monthly savings', 'savingsMinor'),
  ];
}

function plural(count: number, noun: string): string {
  return `${String(count)} ${noun}${count === 1 ? '' : 's'}`;
}
