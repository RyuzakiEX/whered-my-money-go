// Budget rows and budget_spend's jsonb -> domain types (M5-B05).
//
// MAY BE IMPORTED BY: lib/server/**.
//
// The only place that knows the `budgets` column names and the shape of
// budget_spend: queries select BUDGET_LIST_COLUMNS and hand rows here, so no
// generated row type escapes into lib/core or components
// (docs/architecture/api-and-data-access.md#mapper-discipline).
//
// Parsed, not cast: a shape the code does not expect throws here rather than
// becoming a plausible wrong figure.

import { z } from 'zod';

import {
  isSupportedCurrency,
  SUPPORTED_CURRENCIES,
} from '@/lib/core/money/currency';
import type { Budget, BudgetCategory, IncomeOrExpense } from '@/lib/core/types';
import { budgetPeriodSchema } from '@/lib/validation/budgets';
import type { Json, Tables } from '@/types/database';

/** Named columns, never `*`: a column added later must not flow out unasked. */
export const BUDGET_COLUMNS =
  'id, category_id, amount_minor, currency, period, period_start, created_at, updated_at';

/** The budget plus its category, embedded through the foreign key. */
export const BUDGET_LIST_COLUMNS = `${BUDGET_COLUMNS}, category:categories(id, name, color, icon, archived_at)`;

type BudgetRow = Pick<
  Tables<'budgets'>,
  | 'id'
  | 'category_id'
  | 'amount_minor'
  | 'currency'
  | 'period'
  | 'period_start'
  | 'created_at'
  | 'updated_at'
>;

type CategoryRow = Pick<
  Tables<'categories'>,
  'id' | 'name' | 'color' | 'icon' | 'archived_at'
>;

export type BudgetListRow = BudgetRow & { category: CategoryRow | null };

export function toBudget(row: BudgetRow): Budget {
  // The column's check allows only supported currencies; anything else means
  // the allowlists drifted, and must not render as pesos.
  if (!isSupportedCurrency(row.currency)) {
    throw new Error(`budget ${row.id} has an unsupported currency`);
  }
  return {
    id: row.id,
    categoryId: row.category_id,
    amountMinor: row.amount_minor,
    currency: row.currency,
    period: budgetPeriodSchema.parse(row.period),
    periodStart: row.period_start,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toBudgetCategory(row: CategoryRow): BudgetCategory {
  return {
    id: row.id,
    name: row.name,
    color: row.color,
    icon: row.icon,
    archivedAt: row.archived_at,
  };
}

/**
 * A budget row with its category. The cross-table policies let a budget
 * reference only its owner's category, and the foreign key cascades on
 * delete, so a missing category is a broken invariant, not an empty state.
 */
export function toBudgetListRow(row: BudgetListRow): {
  budget: Budget;
  category: BudgetCategory;
} {
  if (row.category === null) {
    throw new Error(`budget ${row.id} has no readable category`);
  }
  return { budget: toBudget(row), category: toBudgetCategory(row.category) };
}

/** A jsonb sum: numeric in Postgres, a safe integer here or an error. */
const minor = z
  .union([z.number(), z.string()])
  .transform((v) => Number(v))
  .refine(Number.isSafeInteger, 'sum is not a safe integer');

const spendSchema = z.array(
  z.object({
    category_id: z.uuid(),
    name: z.string(),
    color: z.string(),
    icon: z.string(),
    archived_at: z.string().nullable(),
    currency: z.enum(SUPPORTED_CURRENCIES),
    amount_minor: minor,
  }),
);

export interface BudgetSpendRows {
  /**
   * One expense row per category and currency, dated `periodStart` and
   * carrying the summed amount: budgetSpentByCategory only sums, so feeding
   * it sums gives the same answer as the underlying rows, without moving them.
   */
  readonly rows: IncomeOrExpense[];
  /** Every category that has spend in the period. */
  readonly categories: BudgetCategory[];
}

export function toBudgetSpendRows(
  json: Json,
  periodStart: string,
): BudgetSpendRows {
  const sums = spendSchema.parse(json);
  const categories = new Map<string, BudgetCategory>();
  const rows = sums.map((s, i): IncomeOrExpense => {
    categories.set(s.category_id, {
      id: s.category_id,
      name: s.name,
      color: s.color,
      icon: s.icon,
      archivedAt: s.archived_at,
    });
    return {
      id: `spend-${String(i)}`,
      accountId: '',
      type: 'expense',
      amountMinor: s.amount_minor,
      currency: s.currency,
      description: null,
      occurredOn: periodStart,
      categoryId: s.category_id,
      transferGroupId: null,
      transferDirection: null,
      createdAt: '',
      updatedAt: '',
    };
  });
  return { rows, categories: [...categories.values()] };
}
