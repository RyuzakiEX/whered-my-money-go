/**
 * PlannedSavings (M6-B05): what the user still owes their active goals this
 * month, the term Safe to Spend subtracts (M7). Defined in
 * docs/domain/goal-projection.md#plannedsavings--the-term-safe-to-spend-consumes.
 *
 *   plannedSavings = Σ over active goals of
 *                      max(0, effectiveMonthlyTarget − contributedThisPeriod)
 *
 * The floor is per goal, before summing: over-funding one goal must not free
 * money earmarked for another. Pure; `today` injected.
 */

import { assertCalendarDate } from '../dates/calendar-date';
import {
  assertSameCurrency,
  divideRoundUp,
  MixedCurrencyError,
  sumMinor,
} from '../money/arithmetic';
import type { Minor } from '../money/parse';
import type { SupportedCurrency } from '../money/currency';
import type { PlannedSavingsEntry } from '../types';
import {
  monthsUntil,
  sumContributions,
  type ProjectionContribution,
  type ProjectionGoal,
} from './projection';

export interface PlannedSavingsInput {
  /** The user's local today, `YYYY-MM-DD`. */
  readonly today: string;
  readonly goals: readonly ProjectionGoal[];
  /** Each goal's contributions; at least this month's. Others are ignored. */
  readonly contributionsByGoalId: Readonly<
    Record<string, readonly ProjectionContribution[] | undefined>
  >;
  /** The profile currency Safe to Spend is computed in. */
  readonly currency: SupportedCurrency;
}

export interface PlannedSavings {
  readonly totalMinor: Minor;
  /** One line per goal, in input order; inactive goals carry 0. */
  readonly perGoal: readonly PlannedSavingsEntry[];
}

/**
 * The monthly figure a goal reserves this month:
 *
 * - an explicit `monthlyTargetMinor` wins, 0 included — never reserve money
 *   the user did not commit, and honour what they did — capped at what the
 *   goal still needed on the 1st;
 * - else, for a dated goal not yet past due, the requirement measured from
 *   the **start of the month**: what was left on the 1st over the months from
 *   the 1st. Measuring from today's remainder would shrink the requirement as
 *   the user contributes while also subtracting the contribution — so saving
 *   would raise Safe to Spend;
 * - else 0: an undated goal has no requirement to derive, and a past-due one
 *   would otherwise ask for its whole remainder in a single month.
 */
function effectiveMonthlyTarget(
  goal: ProjectionGoal,
  today: string,
  contributedThisPeriodMinor: Minor,
): Minor {
  const periodStart = `${today.slice(0, 7)}-01`;
  const savedAtPeriodStart = Math.max(
    0,
    goal.currentAmountMinor - contributedThisPeriodMinor,
  );
  const remainingAtPeriodStart = Math.max(
    0,
    goal.targetAmountMinor - savedAtPeriodStart,
  );
  // A commitment is capped at what the goal still needed on the 1st: ₱5,000 a
  // month toward a goal ₱100 short reserves ₱100. Uncapped, the ₱100 that met
  // the goal would release the other ₱4,900 into Safe to Spend.
  if (goal.monthlyTargetMinor !== null) {
    return Math.min(goal.monthlyTargetMinor, remainingAtPeriodStart);
  }
  if (goal.targetDate === null || goal.targetDate < today) return 0;
  // Not 0: the target date is today or later, so its month is available.
  return divideRoundUp(
    remainingAtPeriodStart,
    monthsUntil(periodStart, goal.targetDate),
  );
}

export function computePlannedSavings(
  input: PlannedSavingsInput,
): PlannedSavings {
  const { today, currency } = input;
  assertCalendarDate(today, 'today');
  const periodStart = `${today.slice(0, 7)}-01`;

  const perGoal = input.goals.map((goal): PlannedSavingsEntry => {
    const inert = {
      goalId: goal.id,
      goalName: goal.name,
      effectiveMonthlyTargetMinor: 0,
      contributedThisPeriodMinor: 0,
      plannedMinor: 0,
    };
    // Inactive goals are inert (G11): nothing about them is read, so a paused
    // goal left in an old currency cannot break Safe to Spend.
    if (goal.status !== 'active') return inert;
    if (goal.currency !== currency) {
      throw new MixedCurrencyError(currency, goal.currency, `goal ${goal.id}`);
    }
    const contributions = input.contributionsByGoalId[goal.id] ?? [];
    assertSameCurrency(currency, contributions, `goal ${goal.id}`);
    const contributedThisPeriodMinor = sumContributions(
      contributions.filter((c) => {
        assertCalendarDate(c.occurredOn, 'occurredOn');
        return c.occurredOn >= periodStart && c.occurredOn <= today;
      }),
    );
    // A met goal stops reserving money, commitment or not.
    if (goal.currentAmountMinor >= goal.targetAmountMinor) {
      return { ...inert, contributedThisPeriodMinor };
    }
    const effectiveMonthlyTargetMinor = effectiveMonthlyTarget(
      goal,
      today,
      contributedThisPeriodMinor,
    );
    return {
      goalId: goal.id,
      goalName: goal.name,
      effectiveMonthlyTargetMinor,
      contributedThisPeriodMinor,
      plannedMinor: Math.max(
        0,
        effectiveMonthlyTargetMinor - contributedThisPeriodMinor,
      ),
    };
  });

  return {
    totalMinor: sumMinor(perGoal.map((e) => e.plannedMinor)),
    perGoal,
  };
}
