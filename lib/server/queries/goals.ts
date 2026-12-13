// Goal reads (M6-B06).
//
// MAY BE IMPORTED BY: app/ Server Components, lib/server/actions/**.
//
// Every goal with its derived saved amount and its projection, from a fixed
// set of round trips: the profile (shared with the layout via React's
// cache()), the goals, goal_progress for each goal's saved amount and first
// contribution date, and the contributions inside the trailing window. The
// count does not grow with goals or contributions.
//
// SQL sums rows; lib/core makes the judgements (ADR-0003): progress, the
// required contribution and the projected completion come from M6-B04's
// projectGoal, which the unit tests pin. RLS scopes every read to the
// session's user.

import { cache } from 'react';

import { budgetPeriodOf, shiftPeriod } from '@/lib/core/budgets/period';
import {
  projectGoal,
  TRAILING_PERIODS,
  type GoalProjectionResult,
  type ProjectionContribution,
} from '@/lib/core/goals';
import type { SupportedCurrency } from '@/lib/core/money/currency';
import type { Goal } from '@/lib/core/types';
import {
  CONTRIBUTION_WINDOW_COLUMNS,
  GOAL_COLUMNS,
  GOAL_PROGRESS_COLUMNS,
  toGoal,
  toGoalProgressRows,
  toProjectionContribution,
} from '@/lib/server/mappers/goals';
import { getProfile } from '@/lib/server/queries/profile';
import { createServerSupabaseClient } from '@/lib/server/supabase/server';
import { todayIn } from '@/lib/utils/today';

/**
 * PostgREST returns at most this many rows (supabase/config.toml max_rows)
 * and truncates silently past it. Reaching it on any read would show part
 * of the truth — a goal with nothing saved, or a projection from part of the
 * evidence — so listGoals throws instead.
 */
export const READ_LIMIT = 1000;

export interface GoalListItem {
  readonly goal: Goal;
  /** Position, requirement, observed rate and projection: computed, not to be recomputed. */
  readonly projection: GoalProjectionResult;
  /** For the delete confirmation: how many contributions go with the goal. */
  readonly contributionCount: number;
}

export interface GoalsView {
  /** The user's local today: every projection is as of this date. */
  readonly today: string;
  /** The profile currency. A goal carries its own, which may differ. */
  readonly currency: SupportedCurrency;
  /** Ordered by display order, then by creation. */
  readonly items: readonly GoalListItem[];
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The signed-in user's goals with their saved amounts and projections, or
 * null without a session or profile. Throws on an infrastructure failure.
 */
export const listGoals = cache(
  async function listGoals(): Promise<GoalsView | null> {
    const profile = await getProfile();
    if (!profile) return null;

    const today = todayIn(profile.timezone);
    const windowStart = shiftPeriod(
      budgetPeriodOf(today).periodStart,
      -TRAILING_PERIODS,
    );

    const supabase = await createServerSupabaseClient();
    const [goals, progress, contributions] = await Promise.all([
      supabase
        .from('goals')
        .select(GOAL_COLUMNS)
        .range(0, READ_LIMIT - 1),
      supabase
        .from('goal_progress')
        .select(GOAL_PROGRESS_COLUMNS)
        .range(0, READ_LIMIT - 1),
      supabase
        .from('goal_contributions')
        .select(CONTRIBUTION_WINDOW_COLUMNS)
        .gte('occurred_on', windowStart)
        .lte('occurred_on', today)
        .range(0, READ_LIMIT - 1),
    ]);
    if (goals.error) throw new Error(`goals read failed: ${goals.error.code}`);
    if (progress.error) {
      throw new Error(`goal progress read failed: ${progress.error.code}`);
    }
    if (contributions.error) {
      throw new Error(
        `goal contributions read failed: ${contributions.error.code}`,
      );
    }
    // Every read is checked against the cap: a goal missing from a truncated
    // goal_progress read would show nothing saved.
    if (
      goals.data.length >= READ_LIMIT ||
      progress.data.length >= READ_LIMIT ||
      contributions.data.length >= READ_LIMIT
    ) {
      throw new Error('goals read reached the row limit');
    }

    const progressByGoal = toGoalProgressRows(progress.data);
    const windowByGoal = new Map<string, ProjectionContribution[]>();
    for (const row of contributions.data) {
      const { goalId, contribution } = toProjectionContribution(row);
      const list = windowByGoal.get(goalId) ?? [];
      list.push(contribution);
      windowByGoal.set(goalId, list);
    }

    const items = goals.data
      .map((row): GoalListItem => {
        const saved = progressByGoal.get(row.id);
        const goal = toGoal(row, saved?.savedMinor ?? 0);
        return {
          goal,
          projection: projectGoal({
            today,
            goal,
            contributions: windowByGoal.get(goal.id) ?? [],
            firstContributionOn: saved?.firstContributionOn ?? null,
          }),
          contributionCount: saved?.contributionCount ?? 0,
        };
      })
      .sort(
        (a, b) =>
          a.goal.displayOrder - b.goal.displayOrder ||
          compare(a.goal.createdAt, b.goal.createdAt) ||
          compare(a.goal.id, b.goal.id),
      );

    return { today, currency: profile.currency, items };
  },
);
