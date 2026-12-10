// Budget reads (M5-B05).
//
// MAY BE IMPORTED BY: app/ Server Components, lib/server/actions/**.
//
// A period's budgets with their computed progress, from a fixed set of round
// trips: the profile (shared with the layout via React's cache()), the
// budgets with their categories embedded, and one budget_spend call for every
// category's spend. The count does not grow with budgets or transactions.
//
// SQL sums rows; lib/core makes the judgements (ADR-0003): the spend per
// category and each budget's progress come from the M5-B04 functions the unit
// tests pin. The user comes from the verified session, and RLS scopes every
// read to that same user.

import { cache } from 'react';

import {
  budgetSpentByCategory,
  computeBudgetProgress,
} from '@/lib/core/budgets/progress';
import { assertCalendarDate, endOfMonth } from '@/lib/core/dates/calendar-date';
import { presetRange } from '@/lib/core/dates/date-range';
import { assertSameCurrency, sumMinor } from '@/lib/core/money/arithmetic';
import type { SupportedCurrency } from '@/lib/core/money/currency';
import type { Minor } from '@/lib/core/money/parse';
import type { BudgetListItem, UnbudgetedSpend } from '@/lib/core/types';
import {
  BUDGET_LIST_COLUMNS,
  toBudgetListRow,
  toBudgetSpendRows,
} from '@/lib/server/mappers/budgets';
import { getProfile } from '@/lib/server/queries/profile';
import { createServerSupabaseClient } from '@/lib/server/supabase/server';
import { todayIn } from '@/lib/utils/today';
import { isMonthStart } from '@/lib/validation/budgets';

export interface BudgetPeriodOptions {
  /**
   * The period to show, as its first day (`YYYY-MM-01`). The user's current
   * month — in their timezone — when omitted.
   */
  readonly periodStart?: string;
}

export interface BudgetPeriodView {
  /** The user's local today; spend counts actuals up to it. */
  readonly today: string;
  readonly currency: SupportedCurrency;
  readonly periodStart: string;
  readonly periodEnd: string;
  /** One per budget, ordered by category name. */
  readonly items: readonly BudgetListItem[];
  /** Categories with spend this period and no budget, biggest first. */
  readonly unbudgeted: readonly UnbudgetedSpend[];
  /** Sums over the budgeted rows, so the page's total row does no arithmetic. */
  readonly totals: {
    readonly budgetMinor: Minor;
    readonly spentMinor: Minor;
    /** budget − spent; negative when over, never clamped. */
    readonly remainingMinor: Minor;
  };
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The signed-in user's budgets for a period, or null without a session or
 * profile. Throws on an infrastructure failure, on a `periodStart` that is
 * not the first of a month (a caller bug: the page parses its URL), and on
 * data lib/core refuses — a budget or a spend row in a currency other than
 * the profile's: a figure compared across currencies must not render
 * (data-model.md decision 7).
 */
export const listBudgets = cache(async function listBudgets(
  options: BudgetPeriodOptions = {},
): Promise<BudgetPeriodView | null> {
  const profile = await getProfile();
  if (!profile) return null;

  const today = todayIn(profile.timezone);
  const periodStart =
    options.periodStart ?? presetRange('this-month', today).from;
  assertCalendarDate(periodStart, 'periodStart');
  if (!isMonthStart(periodStart)) {
    throw new RangeError(`periodStart must be the 1st: ${periodStart}`);
  }
  const periodEnd = endOfMonth(periodStart);
  const currency = profile.currency;

  const supabase = await createServerSupabaseClient();
  const [budgets, spend] = await Promise.all([
    supabase
      .from('budgets')
      .select(BUDGET_LIST_COLUMNS)
      .eq('period_start', periodStart),
    supabase.rpc('budget_spend', {
      p_period_start: periodStart,
      p_period_end: periodEnd,
      p_today: today,
    }),
  ]);
  if (budgets.error) {
    throw new Error(`budgets read failed: ${budgets.error.code}`);
  }
  if (spend.error) {
    throw new Error(`budget spend read failed: ${spend.error.code}`);
  }

  const rows = budgets.data.map(toBudgetListRow);
  // A budget set in another currency (the profile's changed since) is never
  // compared against this currency's spend.
  assertSameCurrency(
    currency,
    rows.map((r) => r.budget),
    'budgets',
  );
  const sums = toBudgetSpendRows(spend.data, periodStart);
  const spent = budgetSpentByCategory(sums.rows, {
    periodStart,
    periodEnd,
    today,
    currency,
  });

  const items: BudgetListItem[] = rows
    .map(({ budget, category }) => ({
      budget,
      category,
      progress: computeBudgetProgress({
        today,
        periodStart,
        periodEnd,
        budgetMinor: budget.amountMinor,
        spentToDateMinor: spent.get(budget.categoryId) ?? 0,
      }),
    }))
    .sort(
      (a, b) =>
        compare(a.category.name, b.category.name) ||
        compare(a.budget.id, b.budget.id),
    );

  const budgeted = new Set(items.map((i) => i.budget.categoryId));
  const unbudgeted: UnbudgetedSpend[] = sums.categories
    .filter((c) => !budgeted.has(c.id))
    .map((category) => ({ category, spentMinor: spent.get(category.id) ?? 0 }))
    .sort(
      (a, b) =>
        b.spentMinor - a.spentMinor ||
        compare(a.category.name, b.category.name),
    );

  const budgetMinor = sumMinor(items.map((i) => i.progress.budgetMinor));
  const spentMinor = sumMinor(items.map((i) => i.progress.spentMinor));

  return {
    today,
    currency,
    periodStart,
    periodEnd,
    items,
    unbudgeted,
    totals: {
      budgetMinor,
      spentMinor,
      remainingMinor: budgetMinor - spentMinor,
    },
  };
});
