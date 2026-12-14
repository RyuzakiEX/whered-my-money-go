// A goal card (M6-F01): spec §13's `₱35,000.00 / ₱100,000.00`, a bar, the
// percent in numbers too, and the target date beside the projected one so
// being ahead or behind needs no arithmetic. Every figure arrives computed
// (listGoals, lib/core on the server); this only formats and lays it out.
// While a contribution saves (M6-F03), the figures dim and the amount is
// listed as pending — the client never adds it into them.

import type { ReactNode } from 'react';

import { cn } from '@/components/ui/cn';
import {
  ContributionScope,
  PendingProgress,
} from '@/components/goals/contribution-scope';
import type { GoalListItem } from '@/lib/core/types';
import { formatCalendarDate } from '@/lib/utils/format-date';
import { formatMoney } from '@/lib/utils/format-money';
import {
  formatGoalPercent,
  goalBarValue,
  projectedLabel,
  projectionCopy,
  requiredCopy,
} from '@/lib/utils/goal-copy';

const STATUS_LABEL = {
  active: null,
  paused: 'Paused',
  achieved: 'Reached',
  archived: 'Archived',
} as const;

export function GoalCard({
  item,
  actions,
}: {
  item: GoalListItem;
  /** Contribute, edit and delete (M6-F02, M6-F03). */
  actions?: ReactNode;
}) {
  const { goal, projection: p, contributionCount } = item;
  const nameId = `goal-${goal.id}`;
  const reached = p.projectedCompletion.kind === 'already_reached';
  const status = STATUS_LABEL[goal.status];
  const required = requiredCopy(p, goal.targetDate);
  const percent = formatGoalPercent(p.progressBps);

  return (
    <li
      aria-labelledby={nameId}
      data-testid="goal-card"
      className={cn(
        'flex flex-col gap-3 rounded-xl p-4 ring-1 ring-foreground/10',
        reached && 'bg-emerald-50 ring-emerald-600/30 dark:bg-emerald-950/30',
      )}
    >
      <ContributionScope>
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <h3 id={nameId} className="min-w-0 truncate font-medium">
            {goal.name}
          </h3>
          {status ? (
            <span
              data-testid="goal-status"
              className={cn(
                'text-sm font-medium',
                reached
                  ? 'text-emerald-800 dark:text-emerald-300'
                  : 'text-muted-foreground',
              )}
            >
              {status}
            </span>
          ) : null}
        </div>

        <PendingProgress currency={goal.currency}>
          <div className="flex flex-col gap-3">
            <div
              role="progressbar"
              aria-label={`${goal.name} saved`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={goalBarValue(p.progressBps)}
              aria-valuetext={`${percent} saved`}
              className="h-2 w-full overflow-hidden rounded-full bg-muted"
            >
              <div
                className={cn(
                  'h-full rounded-full',
                  reached ? 'bg-emerald-600' : 'bg-primary',
                )}
                style={{ width: `${String(goalBarValue(p.progressBps))}%` }}
              />
            </div>

            <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
              <span
                data-testid="goal-figures"
                className="font-medium tabular-nums"
              >
                {formatMoney(p.currentAmountMinor, goal.currency)} /{' '}
                {formatMoney(p.targetAmountMinor, goal.currency)}
              </span>
              <span data-testid="goal-percent" className="tabular-nums">
                {percent} saved
              </span>
            </div>

            <dl className="grid grid-cols-2 gap-3 text-sm">
              <div>
                <dt className="text-muted-foreground">Target date</dt>
                <dd data-testid="goal-target-date">
                  {goal.targetDate
                    ? formatCalendarDate(goal.targetDate)
                    : 'No deadline'}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">Projected</dt>
                <dd
                  data-testid="goal-projected"
                  className={cn(
                    p.behindTarget &&
                      'font-medium text-amber-800 dark:text-amber-300',
                  )}
                >
                  {projectedLabel(p)}
                  {p.behindTarget ? (
                    <span className="sr-only"> (behind the target date)</span>
                  ) : null}
                </dd>
              </div>
            </dl>

            <p data-testid="goal-projection" className="text-sm">
              {projectionCopy(p, contributionCount)}
            </p>
            {required ? (
              <p
                data-testid="goal-required"
                className="text-sm text-muted-foreground"
              >
                {required}
              </p>
            ) : null}
          </div>
        </PendingProgress>

        {actions ? (
          <div className="flex flex-wrap justify-end gap-2">{actions}</div>
        ) : null}
      </ContributionScope>
    </li>
  );
}
