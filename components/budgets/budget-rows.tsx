// The budget page's rows (M5-F01): spec §11's "spent / budget", a bar, the
// status in words, and what is left. Every figure arrives computed
// (listBudgets, lib/core on the server); this only formats and lays it out.

import type { ReactNode } from 'react';

import { cn } from '@/components/ui/cn';
import type { Minor } from '@/lib/core/money/parse';
import type { BudgetListItem } from '@/lib/core/types';
import { formatMoney } from '@/lib/utils/format-money';
import { formatPercentUsed } from '@/lib/utils/format-share';

import { BUDGET_STATUS_LABEL, BUDGET_STATUS_TONE } from './budget-status';

/** `₱7,200.00 / ₱10,000.00`: spent first, as spec §11 lists it. */
function Figures({
  spentMinor,
  budgetMinor,
  currency,
}: {
  spentMinor: Minor;
  budgetMinor: Minor;
  currency: string;
}) {
  return (
    <span data-testid="budget-figures" className="tabular-nums">
      {formatMoney(spentMinor, currency)} / {formatMoney(budgetMinor, currency)}
    </span>
  );
}

/** What is left; negative when over, never clamped. */
function Remaining({
  remainingMinor,
  currency,
}: {
  remainingMinor: Minor;
  currency: string;
}) {
  return (
    <span data-testid="budget-remaining" className="tabular-nums">
      {formatMoney(remainingMinor, currency)} left
    </span>
  );
}

export function BudgetRow({
  item,
  currency,
  actions,
}: {
  item: BudgetListItem;
  currency: string;
  /** Edit and Delete, in a writable month (M5-F02). */
  actions?: ReactNode;
}) {
  const { category, progress } = item;
  const tone = BUDGET_STATUS_TONE[progress.status];
  const nameId = `budget-${item.budget.id}`;
  // percentUsed is the one non-integer (33.33…): whole percent for the bar,
  // which is capped at full; the figures beside it show the true overspend.
  const filled = Math.min(Math.floor(progress.percentUsed), 100);
  return (
    <li
      aria-labelledby={nameId}
      className="flex flex-col gap-2 rounded-xl p-4 ring-1 ring-foreground/10"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span className="flex min-w-0 items-center gap-2 font-medium">
          <span
            aria-hidden="true"
            className="size-3 shrink-0 rounded-full"
            style={{ backgroundColor: category.color }}
          />
          <span id={nameId} className="truncate">
            {category.name}
          </span>
          {category.archivedAt ? (
            <span className="text-sm font-normal text-muted-foreground">
              (archived)
            </span>
          ) : null}
        </span>
        <span className={cn('text-sm font-medium', tone.text)}>
          {BUDGET_STATUS_LABEL[progress.status]}
        </span>
      </div>
      <div
        role="progressbar"
        aria-label={`${category.name} budget used`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={filled}
        aria-valuetext={`${formatPercentUsed(progress.percentUsed)} used`}
        className="h-2 w-full overflow-hidden rounded-full bg-muted"
      >
        <div
          className={cn('h-full rounded-full', tone.bar)}
          style={{ width: `${String(filled)}%` }}
        />
      </div>
      <div className="flex flex-wrap justify-between gap-x-3 text-sm">
        <Figures
          spentMinor={progress.spentMinor}
          budgetMinor={progress.budgetMinor}
          currency={currency}
        />
        <span className="text-muted-foreground">
          <Remaining
            remainingMinor={progress.remainingMinor}
            currency={currency}
          />
        </span>
      </div>
      {actions ? (
        <div className="flex flex-wrap justify-end gap-2">{actions}</div>
      ) : null}
    </li>
  );
}

/** The total row: sums the query made, never added up here. */
export function BudgetTotal({
  totals,
  currency,
}: {
  totals: { budgetMinor: Minor; spentMinor: Minor; remainingMinor: Minor };
  currency: string;
}) {
  return (
    <div
      data-testid="budget-total"
      className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 rounded-xl bg-muted/50 p-4"
    >
      <span className="font-semibold">Total</span>
      <span className="flex flex-wrap gap-x-3 text-sm">
        <span className="font-medium">
          <Figures
            spentMinor={totals.spentMinor}
            budgetMinor={totals.budgetMinor}
            currency={currency}
          />
        </span>
        <span className="text-muted-foreground">
          <Remaining
            remainingMinor={totals.remainingMinor}
            currency={currency}
          />
        </span>
      </span>
    </div>
  );
}
