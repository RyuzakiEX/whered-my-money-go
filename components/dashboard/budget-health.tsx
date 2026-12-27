// The dashboard's budget-health widget (M5-F03): spec §31 Q7 with zero
// clicks. Quiet when there is no news: a list only when a budget needs
// attention, worst first, each a link to the budget page. Copy per band in
// spec §32's voice (docs/domain/budget-forecasting.md#copy-hooks): at-risk
// warns without alarm, exceeded is factual and never scolding. Every figure
// arrives computed (budgetAlerts, lib/core); this only formats.

import { ChevronRightIcon } from 'lucide-react';
import Link from 'next/link';

import {
  BUDGET_STATUS_LABEL,
  BUDGET_STATUS_TONE,
} from '@/components/budgets/budget-status';
import { cn } from '@/components/ui/cn';
import type { BudgetAlert, BudgetHealth } from '@/lib/core/budgets/alerts';
import { formatMoney } from '@/lib/utils/format-money';

const SECTION = 'flex flex-col gap-3 rounded-xl p-4 ring-1 ring-foreground/10';
const LINK =
  'inline-flex min-h-11 items-center text-sm underline underline-offset-4';

function headline(alert: BudgetAlert, currency: string): string {
  switch (alert.status) {
    case 'exceeded':
      return `You spent ${formatMoney(alert.spentMinor, currency)} on ${alert.categoryName}. We won’t judge.`;
    case 'at_risk':
      return `Hala. You’re getting close to your ${alert.categoryName} budget.`;
    // V2's projected band; the MVP never returns it.
    case 'over':
      return `At this rate you’ll pass your ${alert.categoryName} budget.`;
  }
}

function detail(alert: BudgetAlert, currency: string): string {
  const limit = formatMoney(alert.budgetMinor, currency);
  return alert.overMinor > 0
    ? `${formatMoney(alert.overMinor, currency)} over the ${limit} limit`
    : `${formatMoney(alert.spentMinor, currency)} of ${limit} spent`;
}

export function BudgetHealthWidget({
  health,
  currency,
}: {
  health: BudgetHealth;
  currency: string;
}) {
  return (
    <section aria-labelledby="budget-health-title" className={SECTION}>
      <h2 id="budget-health-title" className="text-lg font-semibold">
        Budget health
      </h2>
      {health.kind === 'none' ? (
        <div className="flex flex-wrap items-center justify-between gap-x-3">
          <p className="text-muted-foreground">
            No budgets this month. Give a category a limit and we’ll keep an eye
            on it.
          </p>
          <Link href="/budget" className={LINK}>
            Set up a budget
          </Link>
        </div>
      ) : health.kind === 'other_currency' ? (
        <div className="flex flex-wrap items-center justify-between gap-x-3">
          <p className="text-muted-foreground">
            This month’s budgets are set in another currency, so they aren’t
            compared with your spending.
          </p>
          <Link href="/budget" className={LINK}>
            See your budgets
          </Link>
        </div>
      ) : health.kind === 'unavailable' ? (
        // Mostly defensive: the same mixed-currency spend usually stops the
        // dashboard's own figures first.
        <p className="text-muted-foreground">
          Budget health is unavailable: some spending this month is in a
          different currency from your profile’s, and there are no exchange
          rates yet to convert it. Check your currency in{' '}
          <Link
            href="/settings/profile"
            className="underline underline-offset-4"
          >
            Settings
          </Link>
          .
        </p>
      ) : health.kind === 'error' ? (
        <div className="flex flex-wrap items-center justify-between gap-x-3">
          <p className="text-muted-foreground">
            Budget health didn’t load this time. Your budgets are fine.
          </p>
          <Link href="/budget" className={LINK}>
            See your budgets
          </Link>
        </div>
      ) : health.alerts.length === 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-x-3">
          <p>All budgets on track.</p>
          <Link href="/budget" className={LINK}>
            See your budgets
          </Link>
        </div>
      ) : (
        <ul className="flex flex-col divide-y">
          {health.alerts.map((alert) => (
            <li
              key={alert.budgetId}
              className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2"
            >
              <span className="flex min-w-0 flex-col gap-0.5">
                <span
                  className={cn(
                    'text-sm font-medium',
                    BUDGET_STATUS_TONE[alert.status].text,
                  )}
                >
                  {BUDGET_STATUS_LABEL[alert.status]}
                </span>
                <span>{headline(alert, currency)}</span>
                <span className="text-sm tabular-nums text-muted-foreground">
                  {detail(alert, currency)}
                </span>
              </span>
              {/* The next step, said out loud (frontend-architecture.md
                  #brand-voice), rather than one link wrapping three lines. */}
              {/* The name starts with the visible words, so that saying them
                  activates the link (WCAG 2.5.3). */}
              <Link
                href="/budget"
                aria-label={`See budget for ${alert.categoryName}`}
                className={cn(LINK, 'gap-1')}
              >
                See budget
                <ChevronRightIcon aria-hidden="true" className="size-4" />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
