// The goal card's words (M6-F01), from a projection lib/core computed: the
// copy table in docs/domain/goal-projection.md#the-four-outcomes-and-their-copy,
// in spec §32's register — non-judgmental, never scolding. Formatting only;
// the one division here turns months into whole years for display. goalPlan
// (M6-F02) gives the goal dialog the same words live, from projectGoal.

import { projectGoal, type GoalProjectionResult } from '@/lib/core/goals';
import type { SupportedCurrency } from '@/lib/core/money/currency';
import type { Minor } from '@/lib/core/money/parse';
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

export interface GoalPlanInput {
  /** The user's local today, from the page. */
  readonly today: string;
  readonly currency: SupportedCurrency;
  readonly targetAmountMinor: Minor;
  /** What the goal already holds: 0 for a new goal. */
  readonly savedMinor: Minor;
  readonly targetDate: string | null;
}

export interface GoalPlan {
  /** The commitment line, or null when there is nothing to commit to. */
  readonly required: string | null;
  /** The date has passed: the goal will show as behind (M6-B03 accepts it). */
  readonly pastDue: boolean;
}

/**
 * The goal dialog's live commitment line (M6-F02): lib/core's projectGoal on
 * the typed values, worded as the card words it, so the figure the user agrees
 * to is the figure the card then shows. No contributions are passed: only the
 * required contribution is read, and it depends on the saved amount alone.
 */
export function goalPlan(input: GoalPlanInput): GoalPlan {
  const p = projectGoal({
    today: input.today,
    goal: {
      id: 'preview',
      name: 'preview',
      targetAmountMinor: input.targetAmountMinor,
      currentAmountMinor: input.savedMinor,
      currency: input.currency,
      targetDate: input.targetDate,
      monthlyTargetMinor: null,
      status: 'active',
    },
    contributions: [],
  });
  return {
    required: requiredCopy(p, input.targetDate),
    pastDue: p.monthsUntilTarget === 0 && p.remainingMinor > 0,
  };
}
