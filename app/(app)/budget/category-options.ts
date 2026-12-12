// What the budget dialog's category picker offers (M5-F02). Only expense
// categories, and only those without a budget in the month shown, so the
// unique-constraint error is unreachable through normal use (the action still
// answers the race). Each carries its spend so far and last month's limit.

import type { BudgetCategoryOption } from '@/components/budgets/budget-form';
import type { BudgetCategory, CategoryListItem } from '@/lib/core/types';
import type { BudgetPeriodView } from '@/lib/server/queries/budgets';

const byName = (a: { name: string }, b: { name: string }) =>
  a.name.toLowerCase() < b.name.toLowerCase()
    ? -1
    : a.name.toLowerCase() > b.name.toLowerCase()
      ? 1
      : 0;

export interface BudgetPickerOptions {
  /** For a new budget: active expense categories with none this month. */
  readonly create: readonly BudgetCategoryOption[];
  /** For editing a budget: the same, plus that budget's own category. */
  forEdit(own: BudgetCategory): readonly BudgetCategoryOption[];
}

/**
 * @param categories the user's active categories (listCategories)
 * @param lastMonth the month before's view, for suggestions; null for none
 */
export function budgetPickerOptions(
  view: BudgetPeriodView,
  categories: readonly CategoryListItem[],
  lastMonth: BudgetPeriodView | null,
): BudgetPickerOptions {
  const spent = new Map<string, number>();
  for (const item of view.items) {
    spent.set(item.category.id, item.progress.spentMinor);
  }
  for (const row of view.unbudgeted) spent.set(row.category.id, row.spentMinor);

  // A limit set in another currency is no suggestion for this one.
  const last = new Map<string, number>();
  for (const item of lastMonth?.items ?? []) {
    if (item.budget.currency === view.currency) {
      last.set(item.category.id, item.budget.amountMinor);
    }
  }

  // One budget per category per month, whatever its currency.
  const budgeted = new Set([
    ...view.items.map((item) => item.category.id),
    ...view.otherCurrency.map((item) => item.category.id),
  ]);

  const option = (category: {
    id: string;
    name: string;
  }): BudgetCategoryOption => ({
    id: category.id,
    name: category.name,
    spentMinor: spent.get(category.id) ?? 0,
    lastMonthMinor: last.get(category.id) ?? null,
  });

  const create = categories
    .filter(
      (c) =>
        c.type === 'expense' && c.archivedAt === null && !budgeted.has(c.id),
    )
    .map(option)
    .sort(byName);

  return {
    create,
    forEdit: (own) => [...create, option(own)].sort(byName),
  };
}
