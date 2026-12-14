// The goal card's words (M6-F01), from a projection lib/core computed: the
// copy table in docs/domain/goal-projection.md#the-four-outcomes-and-their-copy,
// in spec §32's register — non-judgmental, never scolding. Formatting only;
// the one division here turns months into whole years for display.

import type { GoalProjectionResult } from '@/lib/core/goals';
import { formatCalendarDate, formatMonthLabel } from '@/lib/utils/format-date';
import { formatMoney } from '@/lib/utils/format-money';

/** `35%` from 3,500 basis points. Floored: one centavo short is never 100%. */
export function formatGoalPercent(bps: number): string {
  if (!Number.isSafeInteger(bps)) {
    throw new RangeError(`not an integer basis-point count: ${String(bps)}`);
  }
  return `${String(Math.floor(bps / 100))}%`;
}

/** The progress bar's whole-percent value, floored, so full means reached. */
export function goalBarValue(bps: number): number {
  return Math.floor(bps / 100);
}

/** The "Projected" figure beside the target date. */
export function projectedLabel(p: GoalProjectionResult): string {
  const c = p.projectedCompletion;
  switch (c.kind) {
    case 'already_reached':
      return 'Reached';
    case 'projected':
      return formatMonthLabel(c.date);
    case 'never_at_this_rate':
      return 'Not yet';
    case 'beyond_horizon':
      return 'Over 50 years';
  }
}

/**
 * The projection as a sentence. `contributionCount` tells a goal that has
 * never had money apart from one that has stalled: "you haven't added to
 * this in a while" is wrong for a goal created this morning.
 */
export function projectionCopy(
  p: GoalProjectionResult,
  contributionCount: number,
): string {
  const c = p.projectedCompletion;
  const rate = formatMoney(p.observedMonthlyRateMinor, p.currency);
  switch (c.kind) {
    case 'already_reached':
      return `Done! You hit ${formatMoney(p.targetAmountMinor, p.currency)}. 🎉`;
    case 'never_at_this_rate':
      return contributionCount === 0
        ? 'Not moving right now. Add your first contribution and we’ll project a date.'
        : 'Not moving right now. You haven’t added to this in a while. Even a little each month gets it going.';
    case 'beyond_horizon':
      return `That’s a long way off. At ${rate} a month this takes about ${String(Math.round(c.monthsNeeded / 12))} years. Want to bump it up?`;
    case 'projected': {
      const month = formatMonthLabel(c.date);
      if (p.behindTarget) {
        return p.confidence === 'low'
          ? `Early days, but roughly ${month} at ${rate}/month, later than your target date.`
          : `Projected ${month} at ${rate}/month, later than your target date.`;
      }
      return p.confidence === 'low'
        ? `Early days, but roughly ${month} at ${rate}/month.`
        : `On track for ${month} at ${rate}/month.`;
    }
  }
}

/**
 * What the target date asks for each month, or null when there is nothing
 * to ask: no date, or already reached.
 */
export function requiredCopy(
  p: GoalProjectionResult,
  targetDate: string | null,
): string | null {
  const required = p.requiredMonthlyContributionMinor;
  if (targetDate === null || required === null || p.remainingMinor === 0) {
    return null;
  }
  if (p.monthsUntilTarget === 0) {
    return `Past its target date, with ${formatMoney(p.remainingMinor, p.currency)} to go`;
  }
  return `${formatMoney(required, p.currency)} a month to reach it by ${formatCalendarDate(targetDate)}`;
}
