// The Safe to Spend hero card (M7-F01): spec §9's headline, first on the
// dashboard. The figure arrives computed (getSafeToSpend, lib/core); this only
// formats it, and no arithmetic happens here. The band is a dot AND words, so
// it survives greyscale and colour blindness.
//
// The copy per band is spec §32's: warm when there is room, plain when there
// is not (docs/architecture/frontend-architecture.md#the-rule-that-matters-most).
// Each line must hold for every total in its band: amber covers a single
// centavo and a large total with no known income, and red an overdrawn account
// with nothing planned.

import Link from 'next/link';

import { SafeToSpendBreakdown } from '@/components/dashboard/safe-to-spend-breakdown';
import { ConvertedNote } from '@/components/money/converted-note';
import { SafeToSpendExplainer } from '@/components/dashboard/safe-to-spend-explainer';
import { cn } from '@/components/ui/cn';
import { Skeleton } from '@/components/ui/skeleton';
import { addDays } from '@/lib/core/dates/calendar-date';
import type {
  DashboardSafeToSpend,
  SafeToSpendResult,
  SafeToSpendStatus,
} from '@/lib/core/safe-to-spend';
import { formatMonthDay } from '@/lib/utils/format-date';
import { formatMoney } from '@/lib/utils/format-money';
import { filtersToSearch } from '@/lib/validation/transaction-filters';

const SECTION =
  'flex min-h-64 flex-col gap-2 rounded-xl bg-card p-6 ring-1 ring-foreground/10 sm:min-h-48';
const LINK =
  'inline-flex min-h-11 items-center self-start text-sm underline underline-offset-4';

const BAND: Readonly<
  Record<
    SafeToSpendStatus,
    { dot: string; label: string; tone: string; line: string }
  >
> = {
  green: {
    dot: '🟢',
    label: 'Comfortable',
    tone: 'text-status-green',
    line: 'Good news: future-you still has money.',
  },
  amber: {
    dot: '🟡',
    label: 'Go steady',
    tone: 'text-status-amber',
    line: 'Your plans are covered. Keep a little cushion.',
  },
  red: {
    dot: '🔴',
    label: 'Nothing to spare',
    tone: 'text-status-red',
    line: 'There’s nothing left over once your plans are counted.',
  },
};

export function SafeToSpendCard({
  state,
  onDismissExplainer,
}: {
  state: DashboardSafeToSpend;
  /** Shows the first-run note until dismissed (M7-F03); none once it was. */
  onDismissExplainer?: (() => Promise<void>) | undefined;
}) {
  return (
    <section aria-labelledby="safe-to-spend-title" className={SECTION}>
      <h2
        id="safe-to-spend-title"
        tabIndex={-1}
        className="text-lg font-semibold outline-none"
      >
        Safe to Spend
      </h2>
      <Body state={state} />
      {/* Only beside a figure: the other states explain themselves. */}
      {onDismissExplainer && state.kind === 'ready' ? (
        <SafeToSpendExplainer onDismiss={onDismissExplainer} />
      ) : null}
    </section>
  );
}

function Body({ state }: { state: DashboardSafeToSpend }) {
  switch (state.kind) {
    case 'no_accounts':
      return (
        <>
          <p className="text-muted-foreground">
            Add an account and we’ll work out what’s left to spend after your
            bills and savings.
          </p>
          <Link href="/accounts" className={LINK}>
            Go to accounts
          </Link>
        </>
      );
    case 'all_excluded':
      return (
        <>
          <p className="text-muted-foreground">
            All your accounts are left out of Safe to Spend, so there’s nothing
            to count. Edit an account to include it.
          </p>
          <Link href="/accounts" className={LINK}>
            Go to accounts
          </Link>
        </>
      );
    case 'unavailable':
      return (
        <p className="text-muted-foreground">
          Some of your money is in another currency and can’t be converted right
          now, so this can’t be worked out correctly.
        </p>
      );
    case 'error':
      return (
        <p className="text-muted-foreground">
          Safe to Spend didn’t load this time. Your records are fine. Try
          refreshing the page.
        </p>
      );
    case 'ready': {
      const { result, convertedAt } = state;
      const band = BAND[result.status];
      const countsIncome = result.terms.some(
        (term) => term.key === 'expectedIncome' && term.totalMinor > 0,
      );
      return (
        <>
          <p
            data-testid="safe-to-spend-figure"
            className="text-4xl font-semibold tracking-tight break-all tabular-nums sm:text-5xl"
          >
            {formatMoney(result.totalMinor, result.currency)}
          </p>
          <p className="text-sm text-muted-foreground">
            Through {formatMonthDay(result.horizon.to)}
            {countsIncome ? ', counting income still to come and' : ','} after
            the bills and savings you’ve planned.
          </p>
          <p className="flex flex-wrap items-center gap-x-2">
            <span aria-hidden="true">{band.dot}</span>
            <span className={cn('font-medium', band.tone)}>{band.label}</span>
            <span>{band.line}</span>
          </p>
          {convertedAt ? (
            <ConvertedNote rateDate={convertedAt} currency={result.currency} />
          ) : null}
          {result.status === 'red' ? <NextStep result={result} /> : null}
          <SafeToSpendBreakdown result={result} convertedAt={convertedAt} />
        </>
      );
    }
  }
}

/**
 * Bad news always comes with something to do about it, said once and without
 * alarm. The link opens the scheduled rows themselves when there are some, or
 * the goals when savings are what is set aside. A recurring bill is in neither
 * place, so with one counted the card points to the breakdown, which has them
 * all. The link moves to the timeline when M8-F01 builds that page.
 */
function NextStep({ result }: { result: SafeToSpendResult }) {
  const { from, to } = result.horizon;
  const bills = result.terms
    .filter(({ key }) => key === 'upcomingExpenses' || key === 'debtPayments')
    .flatMap((term) => term.contributions);
  const hasRecurring = bills.some((item) => item.sourceKind === 'recurring');
  const hasScheduled = bills.length > 0 && !hasRecurring;
  const savesForGoals =
    !hasRecurring &&
    result.terms.some(
      (term) => term.key === 'plannedSavings' && term.contributions.length > 0,
    );
  return (
    <div className="flex flex-col">
      <p>
        {hasScheduled
          ? 'Take a look at what’s scheduled, in case something can wait.'
          : savesForGoals
            ? 'Part of this is set aside for your goals. A goal’s amount or date can change.'
            : 'Open the breakdown to see what’s counted.'}
      </p>
      {hasScheduled ? (
        <Link
          href={`/transactions${filtersToSearch({ range: 'custom', from: addDays(from, 1), to })}`}
          className={LINK}
        >
          See what’s coming up
        </Link>
      ) : savesForGoals ? (
        <Link href="/goals" className={LINK}>
          Review your goals
        </Link>
      ) : null}
    </div>
  );
}

/** The card's loading state: the same box, at the height the card has. */
export function SafeToSpendCardSkeleton() {
  return (
    <div className={SECTION}>
      <Skeleton className="h-7 w-32" />
      <Skeleton className="h-10 w-56 max-w-full sm:h-12" />
      <Skeleton className="h-5 w-72 max-w-full" />
      <Skeleton className="h-6 w-64 max-w-full" />
      <Skeleton className="h-11 w-48 max-w-full" />
    </div>
  );
}
