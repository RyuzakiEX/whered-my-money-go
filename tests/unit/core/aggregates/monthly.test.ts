import { describe, expect, it } from 'vitest';

import {
  monthlyAggregates,
  monthOverMonthDelta,
  type AggregatePeriod,
} from '@/lib/core/aggregates/monthly';
import { presetRange } from '@/lib/core/dates/date-range';
import { MixedCurrencyError, MoneyError } from '@/lib/core/money/arithmetic';
import type {
  IncomeOrExpense,
  Transaction,
  TransferLeg,
} from '@/lib/core/types';

/**
 * The dashboard's monthly figures (M4-B01): spec §8's Monthly Income,
 * Monthly Expenses and Monthly Savings, answering spec §31 Q2 and Q3
 * (docs/product/success-criteria.md #2, #3). Actuals only: transfers and
 * scheduled (future-dated) rows count in no total
 * (docs/domain/safe-to-spend.md#the-mvp-degradation-path).
 */

let nextId = 0;

function row(
  type: 'income' | 'expense',
  amountMinor: number,
  occurredOn: string,
  overrides: Partial<IncomeOrExpense> = {},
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
    ...overrides,
  };
}

const income = (amount: number, on: string) => row('income', amount, on);
const expense = (amount: number, on: string) => row('expense', amount, on);

function transfer(amountMinor: number, occurredOn: string): TransferLeg[] {
  const leg = (direction: 'out' | 'in', accountId: string): TransferLeg => ({
    id: `leg-${direction}`,
    accountId,
    type: 'transfer',
    amountMinor,
    currency: 'PHP',
    description: null,
    occurredOn,
    categoryId: null,
    transferGroupId: 'group-1',
    transferDirection: direction,
    createdAt: '2026-09-01T00:00:00Z',
    updatedAt: '2026-09-01T00:00:00Z',
  });
  return [leg('out', 'acct-1'), leg('in', 'acct-2')];
}

/** September 2026, viewed on the 15th. */
const september: AggregatePeriod = {
  periodStart: '2026-09-01',
  periodEnd: '2026-09-30',
  today: '2026-09-15',
  currency: 'PHP',
};

const zero = { incomeMinor: 0, expensesMinor: 0, savingsMinor: 0, netMinor: 0 };

describe('monthlyAggregates', () => {
  it('returns zeros, not null, for an empty month', () => {
    expect(monthlyAggregates([], september)).toEqual(zero);
  });

  it('sums income and expenses, with savings = income − expenses (spec §8)', () => {
    const result = monthlyAggregates(
      [
        income(5_000_000, '2026-09-05'),
        expense(1_250_050, '2026-09-06'),
        expense(249_950, '2026-09-10'),
      ],
      september,
    );
    expect(result).toEqual({
      incomeMinor: 5_000_000,
      expensesMinor: 1_500_000,
      savingsMinor: 3_500_000,
      netMinor: 3_500_000,
    });
  });

  it('handles a month with income only', () => {
    expect(
      monthlyAggregates([income(100_00, '2026-09-02')], september),
    ).toEqual({
      incomeMinor: 100_00,
      expensesMinor: 0,
      savingsMinor: 100_00,
      netMinor: 100_00,
    });
  });

  it('handles a month with expenses only, so savings is negative', () => {
    expect(
      monthlyAggregates([expense(75_25, '2026-09-02')], september),
    ).toEqual({
      incomeMinor: 0,
      expensesMinor: 75_25,
      savingsMinor: -75_25,
      netMinor: -75_25,
    });
  });

  it('a ₱5,000 transfer between own accounts changes no figure', () => {
    const base = [
      income(5_000_000, '2026-09-05'),
      expense(1_000_000, '2026-09-06'),
    ];
    const withTransfer: Transaction[] = [
      ...base,
      ...transfer(500_000, '2026-09-07'),
    ];
    expect(monthlyAggregates(withTransfer, september)).toEqual(
      monthlyAggregates(base, september),
    );
  });

  it('a transaction dated tomorrow is not in this month’s expenses', () => {
    const result = monthlyAggregates(
      [expense(10_000, '2026-09-15'), expense(99_999, '2026-09-16')],
      september,
    );
    expect(result.expensesMinor).toBe(10_000);
  });

  it('counts a transaction dated today (it is actual, not scheduled)', () => {
    expect(
      monthlyAggregates([income(1, '2026-09-15')], september).incomeMinor,
    ).toBe(1);
  });

  it('includes a transaction on exactly periodStart and exactly periodEnd', () => {
    const lastMonthViewedLater: AggregatePeriod = {
      ...september,
      today: '2026-10-05',
    };
    const result = monthlyAggregates(
      [expense(1_00, '2026-09-01'), expense(2_00, '2026-09-30')],
      lastMonthViewedLater,
    );
    expect(result.expensesMinor).toBe(3_00);
  });

  it('excludes a transaction one day outside each bound', () => {
    const lastMonthViewedLater: AggregatePeriod = {
      ...september,
      today: '2026-10-05',
    };
    const result = monthlyAggregates(
      [expense(1_00, '2026-08-31'), expense(2_00, '2026-10-01')],
      lastMonthViewedLater,
    );
    expect(result).toEqual(zero);
  });

  it('includes 29 February in a leap year', () => {
    const feb = presetRange('this-month', '2028-02-10');
    expect(feb.to).toBe('2028-02-29');
    const result = monthlyAggregates([expense(5_00, '2028-02-29')], {
      periodStart: feb.from,
      periodEnd: feb.to,
      today: '2028-03-01',
      currency: 'PHP',
    });
    expect(result.expensesMinor).toBe(5_00);
  });

  it('ends February on the 28th in a non-leap year', () => {
    const feb = presetRange('this-month', '2027-02-10');
    expect(feb.to).toBe('2027-02-28');
    const result = monthlyAggregates(
      [expense(5_00, '2027-02-28'), expense(7_00, '2027-03-01')],
      {
        periodStart: feb.from,
        periodEnd: feb.to,
        today: '2027-03-15',
        currency: 'PHP',
      },
    );
    expect(result.expensesMinor).toBe(5_00);
  });

  it('throws MixedCurrencyError on a counted row in another currency', () => {
    expect(() =>
      monthlyAggregates(
        [row('expense', 1_00, '2026-09-02', { currency: 'USD' })],
        september,
      ),
    ).toThrow(MixedCurrencyError);
  });

  it('throws on a non-integer amount rather than drifting', () => {
    expect(() =>
      monthlyAggregates([expense(1.5, '2026-09-02')], september),
    ).toThrow(MoneyError);
  });

  it('throws when the period is inverted', () => {
    expect(() =>
      monthlyAggregates([], {
        ...september,
        periodStart: '2026-09-30',
        periodEnd: '2026-09-01',
      }),
    ).toThrow(RangeError);
  });

  it('throws on a date that is not YYYY-MM-DD', () => {
    expect(() =>
      monthlyAggregates([], { ...september, today: '2026-09-15T00:00:00Z' }),
    ).toThrow(RangeError);
  });
});

describe('monthOverMonthDelta', () => {
  it('is current minus prior for every figure', () => {
    const current = {
      incomeMinor: 5_000_000,
      expensesMinor: 1_500_000,
      savingsMinor: 3_500_000,
      netMinor: 3_500_000,
    };
    const prior = {
      incomeMinor: 4_000_000,
      expensesMinor: 2_000_000,
      savingsMinor: 2_000_000,
      netMinor: 2_000_000,
    };
    expect(monthOverMonthDelta(current, prior)).toEqual({
      incomeMinor: 1_000_000,
      expensesMinor: -500_000,
      savingsMinor: 1_500_000,
      netMinor: 1_500_000,
    });
  });

  it('equals the current figures when the prior month is empty', () => {
    const lastMonth = presetRange('last-month', september.today);
    const prior = monthlyAggregates([income(9_99, '2026-09-03')], {
      periodStart: lastMonth.from,
      periodEnd: lastMonth.to,
      today: september.today,
      currency: 'PHP',
    });
    expect(prior).toEqual(zero);
    const current = monthlyAggregates(
      [income(9_99, '2026-09-03'), expense(3_33, '2026-09-04')],
      september,
    );
    expect(monthOverMonthDelta(current, prior)).toEqual(current);
  });

  it('throws rather than losing precision past the safe-integer ceiling', () => {
    const huge = { ...zero, incomeMinor: Number.MAX_SAFE_INTEGER };
    const negative = { ...zero, incomeMinor: -Number.MAX_SAFE_INTEGER };
    expect(() => monthOverMonthDelta(huge, negative)).toThrow(MoneyError);
  });
});
