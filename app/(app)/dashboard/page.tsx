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
import { SafeToSpendSlot } from '@/components/dashboard/safe-to-spend-slot';
import { MixedCurrencyError } from '@/lib/core/money/arithmetic';
import { getDashboardSummary } from '@/lib/server/queries/dashboard';
import { getProfile } from '@/lib/server/queries/profile';

export const metadata: Metadata = { title: 'Dashboard' };

const NOTHING_THIS_MONTH = 'Nothing recorded this month yet.';
const NOTHING_LAST_MONTH = 'Nothing last month to compare.';

export default async function DashboardPage() {
  const profile = await getProfile();
  if (!profile) redirect('/auth/signout');

  let summary;
  try {
    summary = await getDashboardSummary();
  } catch (error) {
    // A row in another currency than the profile's (possible after a
    // currency change in Settings). Show no figures rather than wrong ones.
    if (!(error instanceof MixedCurrencyError)) throw error;
    summary = null;
  }

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6">
      <h1 tabIndex={-1} className="text-2xl font-semibold outline-none">
        Dashboard
      </h1>
      <SafeToSpendSlot />
      {summary ? (
        <MetricTiles currency={summary.currency} tiles={tilesOf(summary)} />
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
