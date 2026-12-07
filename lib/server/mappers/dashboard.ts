// Maps dashboard_totals' jsonb (M4-B03) into rows lib/core can aggregate.
//
// The function returns sums, not transactions. Each sum becomes one
// income/expense row carrying the summed amount on a representative date:
// every lib/core aggregate is a sum, and sums are associative, so the result
// is identical to feeding it the underlying rows — without moving them.
//
// The jsonb is parsed, not cast: a shape the code does not expect throws here
// rather than becoming a plausible wrong figure.

import { z } from 'zod';

import type { BreakdownCategory } from '@/lib/core/aggregates/breakdown';
import { SUPPORTED_CURRENCIES } from '@/lib/core/money/currency';
import type { IncomeOrExpense } from '@/lib/core/types';
import type { Json } from '@/types/database';

/** A jsonb sum: numeric in Postgres, a safe integer here or an error. */
const minor = z
  .union([z.number(), z.string()])
  .transform((v) => Number(v))
  .refine(Number.isSafeInteger, 'sum is not a safe integer');
const calendarDate = z.iso.date();
const flow = z.enum(['income', 'expense']);
const currency = z.enum(SUPPORTED_CURRENCIES);

const totalsSchema = z.object({
  daily: z.array(
    z.object({
      occurred_on: calendarDate,
      type: flow,
      currency,
      amount_minor: minor,
    }),
  ),
  periods: z.array(
    z.object({
      period: z.enum(['current', 'prior']),
      type: flow,
      currency,
      amount_minor: minor,
    }),
  ),
  categories: z.array(
    z.object({
      category_id: z.uuid().nullable(),
      name: z.string().nullable(),
      color: z.string().nullable(),
      icon: z.string().nullable(),
      currency,
      amount_minor: minor,
    }),
  ),
});

export interface DashboardTotalRows {
  /** Per day and type in the cash-flow range. */
  readonly daily: IncomeOrExpense[];
  /** Per type, dated `periodStart` (current) or `priorStart` (prior). */
  readonly periods: IncomeOrExpense[];
  /** This period's expenses per category, dated `periodStart`. */
  readonly categoryRows: IncomeOrExpense[];
  readonly categories: BreakdownCategory[];
}

function row(
  id: string,
  type: 'income' | 'expense',
  amountMinor: number,
  occurredOn: string,
  rowCurrency: (typeof SUPPORTED_CURRENCIES)[number],
  categoryId: string | null = null,
): IncomeOrExpense {
  return {
    id,
    accountId: '',
    type,
    amountMinor,
    currency: rowCurrency,
    description: null,
    occurredOn,
    categoryId,
    transferGroupId: null,
    transferDirection: null,
    createdAt: '',
    updatedAt: '',
  };
}

export function toDashboardTotalRows(
  json: Json,
  dates: { readonly periodStart: string; readonly priorStart: string },
): DashboardTotalRows {
  const totals = totalsSchema.parse(json);

  const categories: BreakdownCategory[] = [];
  const categoryRows = totals.categories.map((c, i) => {
    if (c.category_id !== null) {
      // RLS hides no category a user's own transaction can reference
      // (cross-table ownership), so a missing name is a broken invariant.
      if (c.name === null || c.color === null || c.icon === null) {
        throw new Error(
          `dashboard totals: category ${c.category_id} unreadable`,
        );
      }
      categories.push({
        id: c.category_id,
        name: c.name,
        color: c.color,
        icon: c.icon,
      });
    }
    return row(
      `category-${String(i)}`,
      'expense',
      c.amount_minor,
      dates.periodStart,
      c.currency,
      c.category_id,
    );
  });

  return {
    daily: totals.daily.map((d, i) =>
      row(
        `daily-${String(i)}`,
        d.type,
        d.amount_minor,
        d.occurred_on,
        d.currency,
      ),
    ),
    periods: totals.periods.map((p, i) =>
      row(
        `period-${String(i)}`,
        p.type,
        p.amount_minor,
        p.period === 'current' ? dates.periodStart : dates.priorStart,
        p.currency,
      ),
    ),
    categoryRows,
    categories,
  };
}
