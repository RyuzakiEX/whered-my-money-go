// The dashboard's goals widget (M6-F03), in the slot M4-F05 reserved: spec
// §31 Q8 at a glance. The active goals, most important first (the goals
// page's order), each as saved / target with its bar and percent, and a link
// to the goals page. Every figure arrives computed (listGoals, lib/core);
// this only formats.

import Link from 'next/link';

import type { DashboardGoals } from '@/lib/core/types';
import { formatMoney } from '@/lib/utils/format-money';
import { formatGoalPercent, goalBarValue } from '@/lib/utils/goal-copy';

const SECTION = 'flex flex-col gap-3 rounded-xl p-4 ring-1 ring-foreground/10';
const LINK =
  'inline-flex min-h-11 items-center text-sm underline underline-offset-4';

/** How many goals the widget shows before "See all". */
export const GOALS_WIDGET_LIMIT = 3;

export function GoalsWidget({ goals }: { goals: DashboardGoals }) {
  if (goals.kind === 'error') {
    return (
      <section aria-labelledby="goals-widget-title" className={SECTION}>
        <h2 id="goals-widget-title" className="text-lg font-semibold">
          Savings goals
        </h2>
        <p className="text-muted-foreground">
          Your goals didn’t load this time. They’re safe; refresh to try again.
        </p>
      </section>
    );
  }
  const { items } = goals;
  const active = items.filter((item) => item.goal.status === 'active');
  const shown = active.slice(0, GOALS_WIDGET_LIMIT);
  const reached = items.filter((item) => item.goal.status === 'achieved');

  return (
    <section aria-labelledby="goals-widget-title" className={SECTION}>
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <h2 id="goals-widget-title" className="text-lg font-semibold">
          Savings goals
        </h2>
        {items.length > 0 ? (
          <Link href="/goals" className={LINK}>
            See all goals
          </Link>
        ) : null}
      </div>

      {items.length === 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-x-3">
          <p className="text-muted-foreground">
            Saving for something? Name it, and we’ll show how close you are.
          </p>
          <Link href="/goals" className={LINK}>
            Set a goal
          </Link>
        </div>
      ) : shown.length === 0 ? (
        <p className="text-muted-foreground">
          {reached.length > 0
            ? 'Every goal you’re working on is reached. Time for a new one?'
            : 'No goal is in progress right now.'}
        </p>
      ) : (
        <ul
          aria-labelledby="goals-widget-title"
          className="flex flex-col gap-4"
        >
          {shown.map(({ goal, projection: p }) => {
            const nameId = `goals-widget-${goal.id}`;
            const percent = formatGoalPercent(p.progressBps);
            return (
              <li
                key={goal.id}
                aria-labelledby={nameId}
                className="flex flex-col gap-1.5"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
                  <span id={nameId} className="min-w-0 truncate font-medium">
                    {goal.name}
                  </span>
                  <span
                    data-testid="goal-widget-percent"
                    className="tabular-nums"
                  >
                    {percent}
                  </span>
                </div>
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
                    className="h-full rounded-full bg-primary"
                    style={{ width: `${String(goalBarValue(p.progressBps))}%` }}
                  />
                </div>
                <span
                  data-testid="goal-widget-figures"
                  className="text-sm text-muted-foreground tabular-nums"
                >
                  {formatMoney(p.currentAmountMinor, goal.currency)} /{' '}
                  {formatMoney(p.targetAmountMinor, goal.currency)}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {active.length > shown.length ? (
        <p className="text-sm text-muted-foreground">
          And {active.length - shown.length} more on the goals page.
        </p>
      ) : null}
    </section>
  );
}
