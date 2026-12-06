/**
 * The spending breakdown (M4-B02): spec §31 Q4, "Where did my money go?".
 *
 * Expense totals per category for a period, each with a share in basis
 * points. Shares are allocated by largest remainder over the amounts, so they
 * sum to exactly 10,000 (100.00%) — rounding each share on its own gives
 * 99.99% or 100.01% (docs/domain/money-and-rounding.md#worked-example--category-shares-summing-to-exactly-100).
 *
 * Uncategorised spending is one explicit slice, never dropped, so the slices
 * always add up to everything spent. Same exclusions as the monthly figures:
 * income, transfers and rows after `today` count nowhere.
 *
 * Ordering is deterministic: amount descending, then name, then id, with the
 * uncategorised slice after any category of equal amount. Names compare by
 * code unit, not locale, so the order is the same on every machine.
 */

import { allocate, assertSameCurrency, sumMinor } from '../money/arithmetic';
import type { Minor } from '../money/parse';
import type { Category, Transaction } from '../types';
import {
  assertPeriod,
  isActualInPeriod,
  type AggregatePeriod,
} from './monthly';

/** What a slice needs of its category: enough to label and colour it. */
export type BreakdownCategory = Pick<
  Category,
  'id' | 'name' | 'color' | 'icon'
>;

export type BreakdownSlice =
  | {
      readonly kind: 'category';
      readonly category: BreakdownCategory;
      readonly amountMinor: Minor;
      /** Share of the total in basis points; all slices sum to 10,000. */
      readonly shareBps: number;
    }
  | {
      readonly kind: 'uncategorised';
      readonly amountMinor: Minor;
      readonly shareBps: number;
    };

export interface CategoryBreakdown {
  /** Everything spent in the period; the slices' amounts sum to it. */
  readonly totalMinor: Minor;
  readonly slices: readonly BreakdownSlice[];
}

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Name, then id; the single uncategorised group sorts after every category. */
function compareCategories(
  a: BreakdownCategory | null,
  b: BreakdownCategory | null,
): number {
  if (a === null) return 1;
  if (b === null) return -1;
  return compare(a.name, b.name) || compare(a.id, b.id);
}

/**
 * Throws if a counted expense names a category not in `categories`: a slice
 * with no name would mislabel real spending, so a missing category is a
 * caller bug to surface, not a row to drop.
 */
export function categoryBreakdown(
  transactions: readonly Transaction[],
  categories: readonly BreakdownCategory[],
  period: AggregatePeriod,
): CategoryBreakdown {
  assertPeriod(period);
  const spent = transactions.filter(
    (t) => isActualInPeriod(t, period) && t.type === 'expense',
  );
  assertSameCurrency(period.currency, spent, 'category breakdown');

  const byId = new Map(categories.map((c) => [c.id, c]));
  const groups = new Map<BreakdownCategory | null, Minor[]>();
  for (const t of spent) {
    let category: BreakdownCategory | null = null;
    if (t.categoryId !== null) {
      const found = byId.get(t.categoryId);
      if (!found) {
        throw new Error(`category breakdown: unknown category ${t.categoryId}`);
      }
      category = found;
    }
    const list = groups.get(category) ?? [];
    list.push(t.amountMinor);
    groups.set(category, list);
  }

  const totals = [...groups].map(([category, list]) => ({
    category,
    amountMinor: sumMinor(list),
  }));
  totals.sort(
    (a, b) =>
      b.amountMinor - a.amountMinor ||
      compareCategories(a.category, b.category),
  );

  const totalMinor = sumMinor(totals.map((t) => t.amountMinor));
  if (totalMinor === 0) return { totalMinor, slices: [] };

  const shares = allocate(
    10_000,
    totals.map((t) => t.amountMinor),
  );
  const slices = totals.map((t, i): BreakdownSlice => {
    const shareBps = shares[i] ?? 0;
    return t.category === null
      ? { kind: 'uncategorised', amountMinor: t.amountMinor, shareBps }
      : {
          kind: 'category',
          category: t.category,
          amountMinor: t.amountMinor,
          shareBps,
        };
  });
  return { totalMinor, slices };
}
