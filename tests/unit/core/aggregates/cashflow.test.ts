import { describe, expect, it } from 'vitest';

import {
  cashFlowSeries,
  type CashFlowBucket,
} from '@/lib/core/aggregates/cashflow';
import { presetRange } from '@/lib/core/dates/date-range';
import type { IncomeOrExpense, TransferLeg } from '@/lib/core/types';

/**
 * The cash-flow chart's series (M4-B02): income vs expenses over the chosen
 * range, one bucket per day, week or month, with empty buckets present as
 * zeros so the chart has no gaps.
 */

let nextId = 0;

function row(
  type: 'income' | 'expense',
  amountMinor: number,
  occurredOn: string,
): IncomeOrExpense {
  nextId += 1;
  return {
    id: `tx-${String(nextId)}`,
    accountId: 'acct-1',
    type,
    amountMinor,
    currency: 'PHP',
    description: null,
    occurredOn,
    categoryId: null,
    transferGroupId: null,
    transferDirection: null,
    createdAt: '2026-09-01T00:00:00Z',
    updatedAt: '2026-09-01T00:00:00Z',
  };
}

function transferLeg(direction: 'out' | 'in', occurredOn: string): TransferLeg {
  return {
    id: `leg-${direction}`,
    accountId: direction === 'out' ? 'acct-1' : 'acct-2',
    type: 'transfer',
    amountMinor: 500_000,
    currency: 'PHP',
    description: null,
    occurredOn,
    categoryId: null,
    transferGroupId: 'group-1',
    transferDirection: direction,
    createdAt: '2026-09-01T00:00:00Z',
    updatedAt: '2026-09-01T00:00:00Z',
  };
}

const total = (buckets: readonly CashFlowBucket[], key: keyof CashFlowBucket) =>
  buckets.reduce((sum, b) => sum + (b[key] as number), 0);

describe('cashFlowSeries', () => {
  const september = {
    from: '2026-09-01',
    to: '2026-09-30',
    today: '2026-09-15',
    currency: 'PHP',
  };

  it('is daily for a month, one bucket per day, with empty days as zeros', () => {
    const series = cashFlowSeries(
      [row('expense', 1_00, '2026-09-03')],
      september,
    );
    expect(series.granularity).toBe('day');
    expect(series.buckets).toHaveLength(30);
    expect(series.buckets[0]).toEqual({
      start: '2026-09-01',
      end: '2026-09-01',
      incomeMinor: 0,
      expensesMinor: 0,
      netMinor: 0,
    });
    expect(series.buckets[2]).toMatchObject({
      start: '2026-09-03',
      expensesMinor: 1_00,
      netMinor: -1_00,
    });
    expect(series.buckets.at(-1)?.start).toBe('2026-09-30');
  });

  it('returns every bucket, all zeros, for an empty range', () => {
    const series = cashFlowSeries([], september);
    expect(series.buckets).toHaveLength(30);
    expect(
      series.buckets.every((b) => b.incomeMinor === 0 && b.expensesMinor === 0),
    ).toBe(true);
  });

  it('excludes transfers and future-dated rows', () => {
    const series = cashFlowSeries(
      [
        transferLeg('out', '2026-09-05'),
        transferLeg('in', '2026-09-05'),
        row('expense', 9_99, '2026-09-16'),
        row('income', 5_00, '2026-09-15'),
      ],
      september,
    );
    expect(total(series.buckets, 'expensesMinor')).toBe(0);
    expect(total(series.buckets, 'incomeMinor')).toBe(5_00);
  });

  it('crosses a month boundary day by day', () => {
    const series = cashFlowSeries(
      [row('income', 1_00, '2026-09-30'), row('expense', 2_00, '2026-10-01')],
      {
        from: '2026-09-25',
        to: '2026-10-05',
        today: '2026-10-05',
        currency: 'PHP',
      },
    );
    expect(series.granularity).toBe('day');
    expect(series.buckets.map((b) => b.start)).toEqual([
      '2026-09-25',
      '2026-09-26',
      '2026-09-27',
      '2026-09-28',
      '2026-09-29',
      '2026-09-30',
      '2026-10-01',
      '2026-10-02',
      '2026-10-03',
      '2026-10-04',
      '2026-10-05',
    ]);
    expect(series.buckets[5]?.incomeMinor).toBe(1_00);
    expect(series.buckets[6]?.expensesMinor).toBe(2_00);
  });

  it('stays daily up to 45 days and turns weekly at 46', () => {
    const at45 = cashFlowSeries([], {
      from: '2026-01-01',
      to: '2026-02-14',
      today: '2026-02-14',
      currency: 'PHP',
    });
    expect(at45.granularity).toBe('day');
    expect(at45.buckets).toHaveLength(45);
    const at46 = cashFlowSeries([], {
      from: '2026-01-01',
      to: '2026-02-15',
      today: '2026-02-15',
      currency: 'PHP',
    });
    expect(at46.granularity).toBe('week');
  });

  it('is weekly for last-3-months: 7-day buckets from the range start, the last clipped', () => {
    const range = presetRange('last-3-months', '2026-09-15'); // 07-01 .. 09-30, 92 days
    const series = cashFlowSeries([row('expense', 3_00, '2026-07-08')], {
      ...range,
      today: '2026-09-15',
      currency: 'PHP',
    });
    expect(series.granularity).toBe('week');
    expect(series.buckets).toHaveLength(14);
    expect(series.buckets[0]).toMatchObject({
      start: '2026-07-01',
      end: '2026-07-07',
      expensesMinor: 0,
    });
    expect(series.buckets[1]).toMatchObject({
      start: '2026-07-08',
      end: '2026-07-14',
      expensesMinor: 3_00,
    });
    expect(series.buckets.at(-1)).toMatchObject({
      start: '2026-09-30',
      end: '2026-09-30',
    });
  });

  it('is monthly for last-6-months and this-year, one bucket per calendar month', () => {
    const six = presetRange('last-6-months', '2026-09-15');
    const sixSeries = cashFlowSeries([row('income', 7_00, '2026-04-30')], {
      ...six,
      today: '2026-09-15',
      currency: 'PHP',
    });
    expect(sixSeries.granularity).toBe('month');
    expect(sixSeries.buckets.map((b) => [b.start, b.end])).toEqual([
      ['2026-04-01', '2026-04-30'],
      ['2026-05-01', '2026-05-31'],
      ['2026-06-01', '2026-06-30'],
      ['2026-07-01', '2026-07-31'],
      ['2026-08-01', '2026-08-31'],
      ['2026-09-01', '2026-09-30'],
    ]);
    expect(sixSeries.buckets[0]?.incomeMinor).toBe(7_00);

    const year = presetRange('this-year', '2028-03-01');
    const yearSeries = cashFlowSeries([], {
      ...year,
      today: '2028-03-01',
      currency: 'PHP',
    });
    expect(yearSeries.buckets).toHaveLength(12);
    expect(yearSeries.buckets[1]).toMatchObject({
      start: '2028-02-01',
      end: '2028-02-29',
    });
  });

  it('clips a monthly range that starts mid-month', () => {
    const series = cashFlowSeries([], {
      from: '2026-01-15',
      to: '2026-05-10',
      today: '2026-05-10',
      currency: 'PHP',
    });
    expect(series.granularity).toBe('month');
    expect(series.buckets[0]).toMatchObject({
      start: '2026-01-15',
      end: '2026-01-31',
    });
    expect(series.buckets.at(-1)).toMatchObject({
      start: '2026-05-01',
      end: '2026-05-10',
    });
  });

  it('every in-range actual lands in exactly one bucket', () => {
    const rows = [
      row('income', 1_00, '2026-07-01'),
      row('expense', 2_00, '2026-07-31'),
      row('expense', 4_00, '2026-08-15'),
      row('income', 8_00, '2026-09-15'),
    ];
    for (const preset of [
      'last-3-months',
      'last-6-months',
      'this-year',
    ] as const) {
      const series = cashFlowSeries(rows, {
        ...presetRange(preset, '2026-09-15'),
        today: '2026-09-15',
        currency: 'PHP',
      });
      expect(total(series.buckets, 'incomeMinor')).toBe(9_00);
      expect(total(series.buckets, 'expensesMinor')).toBe(6_00);
    }
  });

  it('carries the range totals, so no caller has to add the buckets up', () => {
    const series = cashFlowSeries(
      [
        row('income', 5_00, '2026-09-02'),
        row('expense', 2_00, '2026-09-03'),
        row('expense', 9_99, '2026-09-16'),
      ],
      september,
    );
    expect(series.totals).toEqual({
      incomeMinor: 5_00,
      expensesMinor: 2_00,
      netMinor: 3_00,
    });
    expect(cashFlowSeries([], september).totals).toEqual({
      incomeMinor: 0,
      expensesMinor: 0,
      netMinor: 0,
    });
  });

  it('throws on an inverted range', () => {
    expect(() =>
      cashFlowSeries([], {
        from: '2026-09-30',
        to: '2026-09-01',
        today: '2026-09-15',
        currency: 'PHP',
      }),
    ).toThrow(RangeError);
  });
});
