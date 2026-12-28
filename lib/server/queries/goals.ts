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
  type ProjectionContribution,
} from '@/lib/core/goals';
import type { SupportedCurrency } from '@/lib/core/money/currency';
import type { Goal, GoalListItem } from '@/lib/core/types';

export type { GoalListItem };
import {
  CONTRIBUTION_WINDOW_COLUMNS,
  GOAL_COLUMNS,
  GOAL_PROGRESS_COLUMNS,
  toGoal,
  toGoalProgressRows,
  toProjectionContribution,
  type GoalProgressRow,
} from '@/lib/server/mappers/goals';
import { getProfile } from '@/lib/server/queries/profile';
import { createServerSupabaseClient } from '@/lib/server/supabase/server';
import { todayIn } from '@/lib/utils/today';

/**
 * PostgREST returns at most this many rows (supabase/config.toml max_rows)
 * and truncates silently past it. Reaching it on any read would show part
 * of the truth — a goal with nothing saved, or a projection from part of the
 * evidence — so readGoals throws instead.
 */
export const READ_LIMIT = 1000;

export interface GoalsView {
  /** The user's local today: every projection is as of this date. */
  readonly today: string;
  /** The profile's, for a form that reads today when it opens. */
  readonly timeZone: string;
  /** The profile currency. A goal carries its own, which may differ. */
  readonly currency: SupportedCurrency;
  /** Ordered by display order, then by creation. */
  readonly items: readonly GoalListItem[];
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The goals as read, before lib/core judges them. */
export interface GoalReads {
  readonly today: string;
  readonly timeZone: string;
  readonly currency: SupportedCurrency;
  /** Each with its saved amount, in display order. */
  readonly goals: readonly Goal[];
  readonly progressByGoal: ReadonlyMap<string, GoalProgressRow>;
  /**
   * From the start of the trailing window to today, so this month's are all
   * here.
   */
  readonly contributionsByGoal: ReadonlyMap<
    string,
    readonly ProjectionContribution[]
  >;
}

/**
 * The three reads the goals page and Safe to Spend (M7-B04) share; cache()
 * makes them one set per request. Null without a session or profile. Throws
 * on an infrastructure failure.
 */
export const readGoals = cache(
  async function readGoals(): Promise<GoalReads | null> {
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

    return {
      today,
      timeZone: profile.timezone,
      currency: profile.currency,
      goals: goals.data
        .map((row) => toGoal(row, progressByGoal.get(row.id)?.savedMinor ?? 0))
        .sort(
          (a, b) =>
            a.displayOrder - b.displayOrder ||
            compare(a.createdAt, b.createdAt) ||
            compare(a.id, b.id),
        ),
      progressByGoal,
      contributionsByGoal: windowByGoal,
    };
  },
);

/**
 * The signed-in user's goals with their saved amounts and projections, or
 * null without a session or profile. Throws on an infrastructure failure.
 */
export const listGoals = cache(
  async function listGoals(): Promise<GoalsView | null> {
    const reads = await readGoals();
    if (!reads) return null;
    const { today, currency, goals, progressByGoal, contributionsByGoal } =
      reads;

    const items = goals.map((goal): GoalListItem => {
      const saved = progressByGoal.get(goal.id);
      return {
        goal,
        projection: projectGoal({
          today,
          goal,
          contributions: contributionsByGoal.get(goal.id) ?? [],
          firstContributionOn: saved?.firstContributionOn ?? null,
        }),
        contributionCount: saved?.contributionCount ?? 0,
      };
    });
    return { today, timeZone: reads.timeZone, currency, items };
  },
);
