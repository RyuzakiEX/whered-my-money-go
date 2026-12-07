/**
 * The cash-flow chart's series (M4-B02): income, expenses and net per bucket
 * over a date range. Every bucket in the range is present, with zeros when
 * nothing happened, so the chart draws no gaps and the series has the same
 * shape for an empty account as for a busy one.
 *
 * Bucket size follows the range's length:
 *
 * | Days in range | Bucket | Presets that land here |
 * |---|---|---|
 * | ≤ 45 | day | this month, last month |
 * | 46–92 | week: 7 days from `from`, the last clipped to `to` | last 3 months |
 * | > 92 | calendar month, clipped to the range | last 6 months, this year |
 *
 * Weeks are anchored on the range start, not on a weekday, for the reason
 * recurrence.md gives for weekly rules: ISO and locale weeks disagree, and an
 * anchored week needs no calendar convention at all.
 *
 * Same exclusions as the monthly figures (`isActualInPeriod`): transfers and
 * rows after `today` count nowhere.
 */

import { assertSameCurrency, sumMinor } from '../money/arithmetic';
import type { Minor } from '../money/parse';
import { addDays, daysInclusive, endOfMonth } from '../dates/calendar-date';
import type { Transaction } from '../types';
import { assertPeriod, isActualInPeriod } from './monthly';

export const DAILY_MAX_DAYS = 45;
export const WEEKLY_MAX_DAYS = 92;

export type CashFlowGranularity = 'day' | 'week' | 'month';

export interface CashFlowRange {
  /** First day, inclusive, `YYYY-MM-DD`. */
  readonly from: string;
  /** Last day, inclusive, `YYYY-MM-DD`. */
  readonly to: string;
  /** The user's local today. Rows after it are scheduled, not actual. */
  readonly today: string;
  /** The profile currency; a counted row in any other throws. */
  readonly currency: string;
}

export interface CashFlowBucket {
  /** First day of the bucket, inclusive. */
  readonly start: string;
  /** Last day of the bucket, inclusive. */
  readonly end: string;
  readonly incomeMinor: Minor;
  readonly expensesMinor: Minor;
  /** income − expenses for the bucket. */
  readonly netMinor: Minor;
}

export interface CashFlowSeries {
  readonly granularity: CashFlowGranularity;
  readonly buckets: readonly CashFlowBucket[];
  /** The whole range: what the chart's summary and empty state read. */
  readonly totals: {
    readonly incomeMinor: Minor;
    readonly expensesMinor: Minor;
    readonly netMinor: Minor;
  };
}

export function granularityFor(from: string, to: string): CashFlowGranularity {
  const days = daysInclusive(from, to);
  if (days <= DAILY_MAX_DAYS) return 'day';
  if (days <= WEEKLY_MAX_DAYS) return 'week';
  return 'month';
}

function bucketBounds(
  from: string,
  to: string,
  granularity: CashFlowGranularity,
): { start: string; end: string }[] {
  const bounds: { start: string; end: string }[] = [];
  let start = from;
  while (start <= to) {
    const natural =
      granularity === 'day'
        ? start
        : granularity === 'week'
          ? addDays(start, 6)
          : endOfMonth(start);
    const end = natural < to ? natural : to;
    bounds.push({ start, end });
    start = addDays(end, 1);
  }
  return bounds;
}

export function cashFlowSeries(
  transactions: readonly Transaction[],
  range: CashFlowRange,
): CashFlowSeries {
  const period = {
    periodStart: range.from,
    periodEnd: range.to,
    today: range.today,
    currency: range.currency,
  };
  assertPeriod(period);
  const counted = transactions.filter((t) => isActualInPeriod(t, period));
  assertSameCurrency(range.currency, counted, 'cash-flow series');

  const granularity = granularityFor(range.from, range.to);
  const buckets = bucketBounds(range.from, range.to, granularity).map(
    ({ start, end }) => {
      const inBucket = counted.filter(
        (t) => t.occurredOn >= start && t.occurredOn <= end,
      );
      const incomeMinor = sumMinor(
        inBucket.filter((t) => t.type === 'income').map((t) => t.amountMinor),
      );
      const expensesMinor = sumMinor(
        inBucket.filter((t) => t.type === 'expense').map((t) => t.amountMinor),
      );
      // Both are non-negative safe integers, so the difference is safe too.
      const netMinor = incomeMinor - expensesMinor;
      return { start, end, incomeMinor, expensesMinor, netMinor };
    },
  );
  const incomeMinor = sumMinor(buckets.map((b) => b.incomeMinor));
  const expensesMinor = sumMinor(buckets.map((b) => b.expensesMinor));
  return {
    granularity,
    buckets,
    // Both are non-negative safe integers, so the difference is safe too.
    totals: {
      incomeMinor,
      expensesMinor,
      netMinor: incomeMinor - expensesMinor,
    },
  };
}
