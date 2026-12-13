// Goal rows, goal_progress rows and contribution rows -> domain types (M6-B06).
//
// MAY BE IMPORTED BY: lib/server/**.
//
// The only place that knows the goals, goal_contributions and goal_progress
// column names: queries select the column lists here and hand rows over, so no
// generated row type escapes into lib/core or components
// (docs/architecture/api-and-data-access.md#mapper-discipline).
//
// Parsed, not cast: a shape the code does not expect throws here rather than
// becoming a plausible wrong figure.

import { z } from 'zod';

import type { ProjectionContribution } from '@/lib/core/goals';
import { isSupportedCurrency } from '@/lib/core/money/currency';
import type { Goal } from '@/lib/core/types';
import { goalStatusSchema } from '@/lib/validation/goals';
import type { Tables } from '@/types/database';

/** Named columns, never `*`: a column added later must not flow out unasked. */
export const GOAL_COLUMNS =
  'id, name, target_amount_minor, currency, target_date, monthly_target_minor, status, account_id, achieved_at, display_order, created_at, updated_at';

export const GOAL_PROGRESS_COLUMNS =
  'goal_id, saved_minor, contribution_count, first_contribution_on';

export const CONTRIBUTION_WINDOW_COLUMNS =
  'id, goal_id, amount_minor, currency, occurred_on';

type GoalRow = Pick<
  Tables<'goals'>,
  | 'id'
  | 'name'
  | 'target_amount_minor'
  | 'currency'
  | 'target_date'
  | 'monthly_target_minor'
  | 'status'
  | 'account_id'
  | 'achieved_at'
  | 'display_order'
  | 'created_at'
  | 'updated_at'
>;

/** A goal_progress row: every column nullable in the generated view type. */
const progressSchema = z.object({
  goal_id: z.uuid(),
  saved_minor: z.number().int().nonnegative().refine(Number.isSafeInteger),
  contribution_count: z.number().int().nonnegative(),
  first_contribution_on: z.string().nullable(),
});

export interface GoalProgressRow {
  readonly savedMinor: number;
  readonly contributionCount: number;
  readonly firstContributionOn: string | null;
}

/** goal_progress rows keyed by goal id. */
export function toGoalProgressRows(
  rows: readonly unknown[],
): Map<string, GoalProgressRow> {
  const byGoal = new Map<string, GoalProgressRow>();
  for (const row of rows) {
    const parsed = progressSchema.parse(row);
    byGoal.set(parsed.goal_id, {
      savedMinor: parsed.saved_minor,
      contributionCount: parsed.contribution_count,
      firstContributionOn: parsed.first_contribution_on,
    });
  }
  return byGoal;
}

/**
 * A goal with its saved amount, which the database derives (goal_progress)
 * rather than stores. A goal the view does not list has no contributions.
 */
export function toGoal(row: GoalRow, savedMinor: number): Goal {
  // The column's check allows only supported currencies; anything else means
  // the allowlists drifted, and must not render as pesos.
  if (!isSupportedCurrency(row.currency)) {
    throw new Error(`goal ${row.id} has an unsupported currency`);
  }
  return {
    id: row.id,
    name: row.name,
    targetAmountMinor: row.target_amount_minor,
    currentAmountMinor: savedMinor,
    currency: row.currency,
    targetDate: row.target_date,
    monthlyTargetMinor: row.monthly_target_minor,
    status: goalStatusSchema.parse(row.status),
    accountId: row.account_id,
    achievedAt: row.achieved_at,
    displayOrder: row.display_order,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

type ContributionRow = Pick<
  Tables<'goal_contributions'>,
  'id' | 'goal_id' | 'amount_minor' | 'currency' | 'occurred_on'
>;

/** A contribution in the projection's shape, with its goal id beside it. */
export function toProjectionContribution(row: ContributionRow): {
  goalId: string;
  contribution: ProjectionContribution;
} {
  if (!isSupportedCurrency(row.currency)) {
    throw new Error(`contribution ${row.id} has an unsupported currency`);
  }
  return {
    goalId: row.goal_id,
    contribution: {
      id: row.id,
      amountMinor: row.amount_minor,
      currency: row.currency,
      occurredOn: row.occurred_on,
    },
  };
}
