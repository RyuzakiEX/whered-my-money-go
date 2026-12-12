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
  budgetPeriodAccess,
  budgetPeriodOf,
  type BudgetPeriodAccess,
} from '@/lib/core/budgets/period';
import {
  budgetSpentByCategory,
  computeBudgetProgress,
} from '@/lib/core/budgets/progress';
import { assertCalendarDate, endOfMonth } from '@/lib/core/dates/calendar-date';
import { sumMinor } from '@/lib/core/money/arithmetic';
import { convertItems } from '@/lib/core/money/convert';
import type { SupportedCurrency } from '@/lib/core/money/currency';
import type { Minor } from '@/lib/core/money/parse';
import type { BudgetListItem, UnbudgetedSpend } from '@/lib/core/types';
import {
  BUDGET_LIST_COLUMNS,
  toBudgetListRow,
  toBudgetSpendRows,
} from '@/lib/server/mappers/budgets';
import { ratesFor } from '@/lib/server/queries/exchange-rates';
import { getProfile } from '@/lib/server/queries/profile';
import { createServerSupabaseClient } from '@/lib/server/supabase/server';
import { todayIn } from '@/lib/utils/today';
import { isMonthStart } from '@/lib/validation/budgets';

export interface BudgetPeriodView {
  /** The user's local today; spend counts actuals up to it. */
  readonly today: string;
  readonly currency: SupportedCurrency;
  readonly periodStart: string;
  readonly periodEnd: string;
  /** Where the period stands against today: past, current, next, or beyond. */
  readonly access: BudgetPeriodAccess;
  /**
   * The contract for the page (M5-B06): a past period is read-only — its
   * budgets can be neither added, changed, nor deleted — and one beyond next
   * month takes no budgets yet. The actions hold the same rules server-side.
   */
  readonly readOnly: boolean;
  /** One per budget, ordered by category name. */
  readonly items: readonly BudgetListItem[];
  /**
   * Categories with spend this period and no budget in this currency,
   * biggest first.
   */
  readonly unbudgeted: readonly UnbudgetedSpend[];
  /**
   * Budgets set in a currency other than the profile's (the profile changed
   * since). Never compared against this currency's spend, so they carry no
   * progress — listed so they stay reachable to edit or delete.
   */
  readonly otherCurrency: readonly Omit<BudgetListItem, 'progress'>[];
  /**
   * The ECB rate date when spend in another currency was converted into
   * `currency` (ADR-0008); null when none needed converting.
   */
  readonly convertedAt: string | null;
  /** Sums over the budgeted rows, so the page's total row does no arithmetic. */
  readonly totals: {
    readonly budgetMinor: Minor;
    readonly spentMinor: Minor;
    /** budget − spent; negative when over, never clamped. */
    readonly remainingMinor: Minor;
  };
}

/**
 * The user's current budget period, resolved from their timezone — never the
 * server's or UTC's: at 00:30 on the 1st in Manila it is already the new
 * month, though UTC is still on the last day of the old one
 * (docs/domain/recurrence.md#the-timezone-rule).
 */
export function currentBudgetPeriod(
  timeZone: string,
  now: Date = new Date(),
): string {
  return budgetPeriodOf(todayIn(timeZone, now)).periodStart;
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Case-insensitively, then exactly: "food" sorts beside "Food", not after
 * "Transport". Code units rather than locale, so the order is the same on
 * every machine (as in the spending breakdown).
 */
const byName = (a: string, b: string) =>
  compare(a.toLowerCase(), b.toLowerCase()) || compare(a, b);

/**
 * The signed-in user's budgets for the period starting `periodStart`
 * (`YYYY-MM-01`) — the user's current month, in their timezone, when omitted
 * — or null without a session or profile.
 *
 * A plain string argument, not an options object: cache() matches arguments
 * by identity, so the page and a widget asking for the same month share one
 * set of round trips.
 *
 * Throws on an infrastructure failure, and on a `periodStart` that is not the
 * 1st of a month (a caller bug: the page parses its URL). Spend in a currency
 * other than the profile's is converted into it at the latest ECB rate
 * (ADR-0008, `convertedAt`); with no rates stored it throws
 * MixedCurrencyError, since a figure summed across currencies must not
 * render. A budget's LIMIT is never converted: a budget in another currency
 * is listed in `otherCurrency`, uncompared.
 */
export const listBudgets = cache(async function listBudgets(
  requestedPeriodStart?: string,
): Promise<BudgetPeriodView | null> {
  const profile = await getProfile();
  if (!profile) return null;

  // One reading of the clock for both, so they cannot straddle midnight.
  const now = new Date();
  const today = todayIn(profile.timezone, now);
  const periodStart =
    requestedPeriodStart ?? currentBudgetPeriod(profile.timezone, now);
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

  const rows = budgets.data
    .map(toBudgetListRow)
    .sort(
      (a, b) =>
        byName(a.category.name, b.category.name) ||
        compare(a.budget.id, b.budget.id),
    );
  // A budget set in another currency (the profile's changed since) is never
  // compared against this currency's spend.
  const comparable = rows.filter((r) => r.budget.currency === currency);
  const otherCurrency = rows.filter((r) => r.budget.currency !== currency);
  const sums = toBudgetSpendRows(spend.data, periodStart);
  const rates = await ratesFor(currency, sums.rows);
  const spent = budgetSpentByCategory(
    // One group: the month's spend converts once and splits over the
    // categories, so per-category spend adds up to the converted whole.
    convertItems(sums.rows, 'amountMinor', currency, rates, 'budget spend', {
      groupBy: () => 'month',
    }),
    { periodStart, periodEnd, today, currency },
  );

  const items: BudgetListItem[] = comparable.map(({ budget, category }) => ({
    budget,
    category,
    progress: computeBudgetProgress({
      today,
      periodStart,
      periodEnd,
      budgetMinor: budget.amountMinor,
      spentToDateMinor: spent.get(budget.categoryId) ?? 0,
    }),
  }));

  const budgeted = new Set(items.map((i) => i.budget.categoryId));
  const unbudgeted: UnbudgetedSpend[] = sums.categories
    .filter((c) => !budgeted.has(c.id))
    .map((category) => ({ category, spentMinor: spent.get(category.id) ?? 0 }))
    .sort(
      (a, b) =>
        b.spentMinor - a.spentMinor || byName(a.category.name, b.category.name),
    );

  const budgetMinor = sumMinor(items.map((i) => i.progress.budgetMinor));
  const spentMinor = sumMinor(items.map((i) => i.progress.spentMinor));

  const access = budgetPeriodAccess(periodStart, today);

  return {
    today,
    currency,
    periodStart,
    periodEnd,
    access,
    readOnly: access === 'past' || access === 'beyond',
    items,
    unbudgeted,
    otherCurrency,
    totals: {
      budgetMinor,
      spentMinor,
      remainingMinor: budgetMinor - spentMinor,
    },
    convertedAt: rates?.rateDate ?? null,
  };
});
