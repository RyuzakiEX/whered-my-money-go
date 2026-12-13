/**
 * Goal progress and projection (M6-B04), per docs/domain/goal-projection.md:
 * where a goal stands, what its target date demands each month, how fast the
 * user is actually saving, and when — or whether — it will be reached.
 *
 * Pure: `today` is the user's local calendar date, injected (ADR-0003). Every
 * money figure is an exact integer of minor units; the only divisions go
 * through divideRoundUp (the required contribution, rounded up so it never
 * falls a centavo short) and divideRoundHalfUp (the observed rate).
 *
 * V2's What-If and Goal Impact (`extraSpendThisPeriodMinor`,
 * `monthlyContributionOverrideMinor`, `compareScenarios`) are not here yet:
 * they are additive inputs to this same function when they land.
 */

import { assertCalendarDate, endOfMonth } from '../dates/calendar-date';
import {
  assertSameCurrency,
  divideRoundHalfUp,
  divideRoundUp,
  sumMinor,
} from '../money/arithmetic';
import type { Minor } from '../money/parse';
import type {
  Goal,
  GoalContribution,
  GoalProgress,
  GoalProjection,
  ProjectedCompletion,
  ProjectionConfidence,
} from '../types';

/** Completed months the observed rate averages over (goal-projection.md#observed-contribution-rate). */
export const TRAILING_PERIODS = 3;

/** Past 50 years a projected date is noise: shown as `beyond_horizon`. */
export const MAX_PROJECTION_MONTHS = 600;

/** Input the database's constraints already forbid: a broken write path. */
export class InvalidGoalError extends Error {
  override name = 'InvalidGoalError';
}

/** The goal fields a projection reads. */
export type ProjectionGoal = Pick<
  Goal,
  | 'id'
  | 'name'
  | 'targetAmountMinor'
  | 'currentAmountMinor'
  | 'currency'
  | 'targetDate'
  | 'monthlyTargetMinor'
  | 'status'
>;

/** The contribution fields a projection reads. */
export type ProjectionContribution = Pick<
  GoalContribution,
  'id' | 'amountMinor' | 'currency' | 'occurredOn'
>;

export interface GoalProjectionInput {
  /** The user's local today, `YYYY-MM-DD`. Never the clock. */
  readonly today: string;
  readonly goal: ProjectionGoal;
  /**
   * The goal's contributions — all of them, or at least every one from the
   * start of the trailing window on. Order-independent.
   */
  readonly contributions: readonly ProjectionContribution[];
  /**
   * The goal's earliest contribution date, when `contributions` is only the
   * window (the query loads them separately). Defaults to the earliest date
   * in `contributions` on or before `today`.
   */
  readonly firstContributionOn?: string | null;
  /** Defaults to TRAILING_PERIODS. A positive integer. */
  readonly trailingPeriods?: number;
}

export interface GoalProjectionResult extends GoalProgress, GoalProjection {
  readonly goalId: string;
  readonly currency: Goal['currency'];
}

/** A month as an integer index, so stepping months is addition. */
function monthIndex(date: string): number {
  return Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
}

function monthKey(index: number): string {
  const year = Math.floor(index / 12);
  const month = index - year * 12 + 1;
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
}

/**
 * Whole months from `today` to `targetDate`, counting the target's month as
 * available when its day has not passed: due on the 30th, seen on the 10th, is
 * 1. Floored at 0 for a past date (goal-projection.md#term-definitions).
 */
export function monthsUntil(today: string, targetDate: string): number {
  assertCalendarDate(today, 'today');
  assertCalendarDate(targetDate, 'targetDate');
  const months =
    monthIndex(targetDate) -
    monthIndex(today) +
    (Number(targetDate.slice(8, 10)) >= Number(today.slice(8, 10)) ? 1 : 0);
  return Math.max(0, months);
}

/** A goal's saved amount: the sum of its contributions (invariant G1). */
export function sumContributions(
  contributions: readonly Pick<GoalContribution, 'amountMinor'>[],
): Minor {
  return sumMinor(contributions.map((c) => c.amountMinor));
}

function assertGoal(goal: ProjectionGoal): void {
  const { targetAmountMinor, currentAmountMinor, monthlyTargetMinor } = goal;
  if (!Number.isSafeInteger(targetAmountMinor) || targetAmountMinor <= 0) {
    throw new InvalidGoalError(
      `a goal's target must be a positive integer of minor units: ${String(targetAmountMinor)}`,
    );
  }
  if (!Number.isSafeInteger(currentAmountMinor) || currentAmountMinor < 0) {
    throw new InvalidGoalError(
      `a goal's saved amount must be a non-negative integer: ${String(currentAmountMinor)}`,
    );
  }
  if (
    monthlyTargetMinor !== null &&
    (!Number.isSafeInteger(monthlyTargetMinor) || monthlyTargetMinor < 0)
  ) {
    throw new InvalidGoalError(
      `a monthly target must be a non-negative integer: ${String(monthlyTargetMinor)}`,
    );
  }
  if (goal.targetDate !== null)
    assertCalendarDate(goal.targetDate, 'targetDate');
}

/** Progress in basis points, floored so one centavo short is never 100%. */
function progressBps(current: Minor, target: Minor): number {
  if (current >= target) return 10_000;
  return Number((BigInt(current) * 10_000n) / BigInt(target));
}

/**
 * How far the rate can be trusted (goal-projection.md#function-contract):
 * `low` under two months with money in them, `high` at three or more with a
 * coefficient of variation under 0.5, `medium` otherwise. The CV test is
 * decided on integers: with n months summing to S and squares summing to Q,
 * population CV < 0.5 ⟺ 4nQ < 5S².
 */
function confidenceOf(perPeriod: readonly Minor[]): ProjectionConfidence {
  const funded = perPeriod.filter((amount) => amount > 0).length;
  if (funded < 2) return 'low';
  if (funded < 3) return 'medium';
  const n = BigInt(perPeriod.length);
  const s = perPeriod.reduce((acc, x) => acc + BigInt(x), 0n);
  const q = perPeriod.reduce((acc, x) => acc + BigInt(x) * BigInt(x), 0n);
  return 4n * n * q < 5n * s * s ? 'high' : 'medium';
}

/** Projects one goal. Pure: `today` injected, no clock, no I/O. */
export function projectGoal(input: GoalProjectionInput): GoalProjectionResult {
  const { today, goal, contributions } = input;
  const trailingPeriods = input.trailingPeriods ?? TRAILING_PERIODS;
  assertCalendarDate(today, 'today');
  assertGoal(goal);
  if (!Number.isSafeInteger(trailingPeriods) || trailingPeriods < 1) {
    throw new InvalidGoalError(
      `the trailing window must be a positive whole number of months: ${String(trailingPeriods)}`,
    );
  }
  assertSameCurrency(goal.currency, contributions, `goal ${goal.id}`);
  for (const c of contributions) {
    assertCalendarDate(c.occurredOn, 'occurredOn');
    if (!Number.isSafeInteger(c.amountMinor) || c.amountMinor <= 0) {
      throw new InvalidGoalError(
        `a contribution must be a positive integer of minor units: ${String(c.amountMinor)}`,
      );
    }
  }
  if (input.firstContributionOn != null) {
    assertCalendarDate(input.firstContributionOn, 'firstContributionOn');
  }

  // --- position -----------------------------------------------------------
  const { targetAmountMinor: target, currentAmountMinor: current } = goal;
  const remainingMinor = Math.max(0, target - current);

  // --- forward-looking ----------------------------------------------------
  const monthsUntilTarget =
    goal.targetDate === null ? null : monthsUntil(today, goal.targetDate);
  let requiredMonthlyContributionMinor: Minor | null = null;
  if (monthsUntilTarget !== null) {
    // Past due (0 months): the honest figure is all of it, now.
    requiredMonthlyContributionMinor =
      monthsUntilTarget === 0
        ? remainingMinor
        : divideRoundUp(remainingMinor, monthsUntilTarget);
  }
  const effectiveMonthlyTargetMinor =
    goal.monthlyTargetMinor ?? requiredMonthlyContributionMinor ?? 0;

  // --- backward-looking: the trailing window of completed months ----------
  const thisMonth = monthIndex(today);
  const windowStart = thisMonth - trailingPeriods;
  const past = contributions.filter((c) => c.occurredOn <= today);
  // The caller's first date and the rows passed must agree on the earliest:
  // take whichever is earlier, so a late `firstContributionOn` can never
  // shrink the divisor below the months the rows themselves span.
  const first = [
    input.firstContributionOn ?? null,
    ...past.map((c) => c.occurredOn),
  ].reduce<string | null>(
    (min, d) => (d !== null && (min === null || d < min) ? d : min),
    null,
  );
  const firstMonth = first === null ? null : monthIndex(first);

  const perPeriod: Minor[] = [];
  for (let m = windowStart; m < thisMonth; m += 1) {
    if (firstMonth !== null && m >= firstMonth) {
      perPeriod.push(
        sumContributions(past.filter((c) => monthIndex(c.occurredOn) === m)),
      );
    }
  }
  const inWindow = past.filter((c) => {
    const m = monthIndex(c.occurredOn);
    return m >= windowStart && m < thisMonth;
  });
  const contributedMinor = sumContributions(inWindow);
  const periodsCounted = perPeriod.length;
  const observedMonthlyRateMinor =
    contributedMinor === 0
      ? 0
      : divideRoundHalfUp(contributedMinor, periodsCounted);

  // --- projection -----------------------------------------------------------
  let projectedCompletion: ProjectedCompletion;
  if (remainingMinor === 0) {
    projectedCompletion = {
      kind: 'already_reached',
      date: today,
      monthsNeeded: 0,
    };
  } else if (observedMonthlyRateMinor <= 0) {
    projectedCompletion = { kind: 'never_at_this_rate', date: null };
  } else {
    const monthsNeeded = divideRoundUp(
      remainingMinor,
      observedMonthlyRateMinor,
    );
    projectedCompletion =
      monthsNeeded > MAX_PROJECTION_MONTHS
        ? { kind: 'beyond_horizon', date: null, monthsNeeded }
        : {
            kind: 'projected',
            // Monthly evidence, so a month end: never false precision to the day.
            date: endOfMonth(`${monthKey(thisMonth + monthsNeeded)}-01`),
            monthsNeeded,
          };
  }

  // Behind is judged in months, on the same count the requirement uses: a
  // user saving exactly `requiredMonthlyContributionMinor` needs exactly
  // `monthsUntilTarget` months, and is on track. Comparing the projected
  // month-end date with targetDate instead would call that user behind,
  // because the projection lands its first month at the end of next month
  // while monthsUntil counts this one.
  let behindTarget = false;
  if (monthsUntilTarget !== null) {
    behindTarget =
      projectedCompletion.kind === 'projected'
        ? projectedCompletion.monthsNeeded > monthsUntilTarget
        : projectedCompletion.kind !== 'already_reached';
  }

  return {
    goalId: goal.id,
    currency: goal.currency,
    targetAmountMinor: target,
    currentAmountMinor: current,
    remainingMinor,
    progressBps: progressBps(current, target),
    monthsUntilTarget,
    requiredMonthlyContributionMinor,
    effectiveMonthlyTargetMinor,
    observedMonthlyRateMinor,
    trailingWindow: {
      periods: Array.from({ length: trailingPeriods }, (_, i) =>
        monthKey(windowStart + i),
      ),
      contributedMinor,
      periodsCounted,
      contributionsConsidered: inWindow.map((c) => c.id).sort(),
    },
    projectedCompletion,
    behindTarget,
    confidence: confidenceOf(perPeriod),
  };
}
