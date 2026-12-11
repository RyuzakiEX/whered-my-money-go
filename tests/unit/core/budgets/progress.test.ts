import { describe, expect, it } from 'vitest';

import {
  budgetSpentByCategory,
  computeBudgetProgress,
  InvalidBudgetError,
  InvalidPeriodError,
  type BudgetProgressInput,
  type BudgetSpendPeriod,
} from '@/lib/core/budgets/progress';
import { MixedCurrencyError, MoneyError } from '@/lib/core/money/arithmetic';
import type {
  IncomeOrExpense,
  Transaction,
  TransferLeg,
} from '@/lib/core/types';

import {
  BUDGET_FIXTURE_AT_RISK_BOUNDARY,
  BUDGET_FIXTURE_EXCEEDED_DOMINANCE,
  BUDGET_FIXTURE_FEBRUARY,
  BUDGET_FIXTURE_LEAP_FEBRUARY,
  BUDGET_FIXTURE_SPEC_S11,
  BUDGET_FIXTURE_ZERO_BUDGET,
  BUDGET_FIXTURE_ZERO_SPEND,
} from './fixtures';

/**
 * M5-B04: budget progress, per docs/domain/budget-forecasting.md#progress-mvp.
 * Pure, with `today` injected (ADR-0003).
 */

const base: BudgetProgressInput = {
  today: '2026-09-20',
  periodStart: '2026-09-01',
  periodEnd: '2026-09-30',
  budgetMinor: 1_000_000,
  spentToDateMinor: 0,
};

const progress = (overrides: Partial<BudgetProgressInput>) =>
  computeBudgetProgress({ ...base, ...overrides });

describe('computeBudgetProgress — spec §11 (BUDGET_FIXTURE_SPEC_S11)', () => {
  it.each(BUDGET_FIXTURE_SPEC_S11.map((row) => [row.category, row] as const))(
    '%s reproduces the spec row exactly',
    (_name, { input, expected }) => {
      expect(computeBudgetProgress(input)).toEqual({
        budgetMinor: input.budgetMinor,
        spentMinor: input.spentToDateMinor,
        remainingMinor: expected.remainingMinor,
        percentUsed: expected.percentUsed,
        status: expected.status,
        daysElapsed: 20,
        daysRemaining: 10,
        daysInPeriod: 30,
      });
    },
  );

  it('has two of the four rows over budget', () => {
    const statuses = BUDGET_FIXTURE_SPEC_S11.map(
      (row) => computeBudgetProgress(row.input).status,
    );
    expect(statuses.filter((s) => s === 'exceeded')).toHaveLength(2);
  });
});

describe('companion fixtures (MVP)', () => {
  it('BUDGET_FIXTURE_FEBRUARY: 28 days, not 30', () => {
    expect(computeBudgetProgress(BUDGET_FIXTURE_FEBRUARY).daysInPeriod).toBe(
      28,
    );
  });

  it('BUDGET_FIXTURE_LEAP_FEBRUARY: 29 days', () => {
    expect(
      computeBudgetProgress(BUDGET_FIXTURE_LEAP_FEBRUARY).daysInPeriod,
    ).toBe(29);
  });

  it('BUDGET_FIXTURE_ZERO_SPEND: on track', () => {
    expect(computeBudgetProgress(BUDGET_FIXTURE_ZERO_SPEND)).toMatchObject({
      spentMinor: 0,
      percentUsed: 0,
      status: 'on_track',
    });
  });

  it('BUDGET_FIXTURE_AT_RISK_BOUNDARY: exactly 90% is at risk', () => {
    expect(
      computeBudgetProgress(BUDGET_FIXTURE_AT_RISK_BOUNDARY),
    ).toMatchObject({
      percentUsed: 90,
      status: 'at_risk',
    });
  });

  it('BUDGET_FIXTURE_EXCEEDED_DOMINANCE: past the limit is exceeded, not at risk', () => {
    expect(
      computeBudgetProgress(BUDGET_FIXTURE_EXCEEDED_DOMINANCE).status,
    ).toBe('exceeded');
  });

  it('BUDGET_FIXTURE_ZERO_BUDGET: throws InvalidBudgetError', () => {
    expect(() => computeBudgetProgress(BUDGET_FIXTURE_ZERO_BUDGET)).toThrow(
      InvalidBudgetError,
    );
  });
});

describe('remaining and percent', () => {
  it('lets remaining go negative — never clamped to zero', () => {
    const r = progress({ budgetMinor: 400_000, spentToDateMinor: 480_000 });
    expect(r.remainingMinor).toBe(-80_000);
    expect(r.remainingMinor).toBe(r.budgetMinor - r.spentMinor);
  });

  it('lets percent exceed 100', () => {
    expect(
      progress({ budgetMinor: 100, spentToDateMinor: 350 }).percentUsed,
    ).toBe(350);
  });

  it('computes percent exactly where a float multiply would drift', () => {
    // 720000 / 1000000 * 100 is 72.00000000000001 in IEEE-754.
    expect(
      progress({ budgetMinor: 1_000_000, spentToDateMinor: 720_000 })
        .percentUsed,
    ).toBe(72);
  });

  it('keeps a fractional percent for display', () => {
    expect(
      progress({ budgetMinor: 3, spentToDateMinor: 1 }).percentUsed,
    ).toBeCloseTo(33.3333, 4);
  });

  it('counts nothing spent as on track, 0%', () => {
    const r = progress({ spentToDateMinor: 0 });
    expect(r).toMatchObject({
      spentMinor: 0,
      remainingMinor: 1_000_000,
      percentUsed: 0,
      status: 'on_track',
    });
  });
});

describe('status bands', () => {
  it.each([
    [899_999, 'on_track'],
    [900_000, 'at_risk'], // exactly 90%
    [999_999, 'at_risk'],
    [1_000_000, 'at_risk'], // exactly the limit: spent, not exceeded
    [1_000_001, 'exceeded'], // one centavo over
  ] as const)('spent %i of 1,000,000 is %s', (spent, status) => {
    expect(progress({ spentToDateMinor: spent }).status).toBe(status);
  });

  it('decides 90% on integers, not on a rounded percent', () => {
    // 8,999 / 10,000 is 89.99%: not at risk, however it would display.
    expect(
      progress({ budgetMinor: 10_000, spentToDateMinor: 8_999 }).status,
    ).toBe('on_track');
    expect(progress({ budgetMinor: 3, spentToDateMinor: 3 }).status).toBe(
      'at_risk',
    );
  });

  it('never returns `over`, which needs a forecast (V2)', () => {
    for (let spent = 0; spent <= 1_200; spent += 7) {
      expect(
        progress({ budgetMinor: 1_000, spentToDateMinor: spent }).status,
      ).not.toBe('over');
    }
  });

  it('ranks exceeded above everything, on the first day too', () => {
    const r = progress({
      today: '2026-09-01',
      budgetMinor: 1_000,
      spentToDateMinor: 1_001,
    });
    expect(r.status).toBe('exceeded');
  });
});

describe('period arithmetic', () => {
  it('counts the first of the month as day 1, never 0', () => {
    const r = progress({ today: '2026-09-01' });
    expect(r.daysElapsed).toBe(1);
    expect(r.daysRemaining).toBe(29);
  });

  it('ends at 0 days remaining on the last day', () => {
    const r = progress({ today: '2026-09-30' });
    expect(r.daysElapsed).toBe(30);
    expect(r.daysRemaining).toBe(0);
  });

  it.each([
    ['2026-02-01', '2026-02-28', 28],
    ['2024-02-01', '2024-02-29', 29],
    ['2026-04-01', '2026-04-30', 30],
    ['2026-01-01', '2026-01-31', 31],
  ])('uses the real month length: %s → %s is %i days', (start, end, days) => {
    const r = progress({ periodStart: start, periodEnd: end, today: start });
    expect(r.daysInPeriod).toBe(days);
    expect(r.daysElapsed + r.daysRemaining).toBe(days);
  });

  it('crosses a year boundary', () => {
    const r = progress({
      periodStart: '2026-12-01',
      periodEnd: '2026-12-31',
      today: '2026-12-31',
    });
    expect(r).toMatchObject({
      daysInPeriod: 31,
      daysElapsed: 31,
      daysRemaining: 0,
    });
  });

  it('treats a past period as closed: today after the end clamps to the end', () => {
    const r = progress({ today: '2026-11-15' });
    expect(r.daysElapsed).toBe(30);
    expect(r.daysRemaining).toBe(0);
  });

  it('treats a future period as not started: day 0, nothing elapsed', () => {
    // A budget set up for next month (M5-B06 allows one month ahead).
    const r = progress({ today: '2026-08-31', spentToDateMinor: 0 });
    expect(r).toMatchObject({
      daysElapsed: 0,
      daysRemaining: 30,
      daysInPeriod: 30,
      spentMinor: 0,
      remainingMinor: 1_000_000,
      status: 'on_track',
    });
  });

  it('throws InvalidPeriodError on an inverted period', () => {
    expect(() =>
      progress({ periodStart: '2026-09-30', periodEnd: '2026-09-01' }),
    ).toThrow(InvalidPeriodError);
  });

  it('makes InvalidPeriodError a RangeError, like a malformed date', () => {
    expect(() =>
      progress({ periodStart: '2026-09-30', periodEnd: '2026-09-01' }),
    ).toThrow(RangeError);
  });

  it.each([
    ['today', '2026-09-31'],
    ['periodStart', '2026-9-01'],
    ['periodEnd', '2026-09-30T00:00:00Z'],
  ] as const)('refuses a malformed %s', (field, value) => {
    expect(() => progress({ [field]: value })).toThrow(RangeError);
  });
});

describe('invalid budgets and amounts', () => {
  it.each([0, -1, -1_000_000])(
    'throws InvalidBudgetError for a budget of %i',
    (budgetMinor) => {
      expect(() => progress({ budgetMinor })).toThrow(InvalidBudgetError);
    },
  );

  it('throws on a budget that is not an integer of minor units', () => {
    expect(() => progress({ budgetMinor: 100.5 })).toThrow(InvalidBudgetError);
  });

  it.each([12.5, Number.NaN, -1])(
    'throws MoneyError on a spend of %s',
    (spentToDateMinor) => {
      expect(() => progress({ spentToDateMinor })).toThrow(MoneyError);
    },
  );

  it('is deterministic and integral', () => {
    const input = { ...base, spentToDateMinor: 123_457 };
    const a = computeBudgetProgress(input);
    expect(computeBudgetProgress(input)).toEqual(a);
    for (const key of [
      'budgetMinor',
      'spentMinor',
      'remainingMinor',
    ] as const) {
      expect(Number.isSafeInteger(a[key])).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------

const FOOD = 'cat-food';
const TRANSPORT = 'cat-transport';
let nextId = 0;

function expense(
  amountMinor: number,
  occurredOn: string,
  categoryId: string | null = FOOD,
  overrides: Partial<IncomeOrExpense> = {},
): IncomeOrExpense {
  nextId += 1;
  return {
    id: `tx-${String(nextId)}`,
    accountId: 'acct-1',
    type: 'expense',
    amountMinor,
    currency: 'PHP',
    description: null,
    occurredOn,
    categoryId,
    transferGroupId: null,
    transferDirection: null,
    createdAt: '2026-09-01T00:00:00Z',
    updatedAt: '2026-09-01T00:00:00Z',
    ...overrides,
  };
}

function transferLeg(amountMinor: number, occurredOn: string): TransferLeg {
  return {
    id: 'leg-out',
    accountId: 'acct-1',
    type: 'transfer',
    amountMinor,
    currency: 'PHP',
    description: null,
    occurredOn,
    categoryId: null,
    transferGroupId: 'group-1',
    transferDirection: 'out',
    createdAt: '2026-09-01T00:00:00Z',
    updatedAt: '2026-09-01T00:00:00Z',
  };
}

const september: BudgetSpendPeriod = {
  periodStart: '2026-09-01',
  periodEnd: '2026-09-30',
  today: '2026-09-20',
  currency: 'PHP',
};

describe('budgetSpentByCategory', () => {
  it('sums actual expenses per category in the period', () => {
    const spent = budgetSpentByCategory(
      [
        expense(500_000, '2026-09-03'),
        expense(220_000, '2026-09-20'),
        expense(480_000, '2026-09-10', TRANSPORT),
      ],
      september,
    );
    expect(spent.get(FOOD)).toBe(720_000);
    expect(spent.get(TRANSPORT)).toBe(480_000);
  });

  it('excludes transfers, even one carrying a category', () => {
    // A transfer never has a category; a mapper bug that gave it one must
    // still not turn moving money into spending it.
    const leg = {
      ...transferLeg(300_000, '2026-09-05'),
      categoryId: FOOD,
    } as unknown as Transaction;
    const spent = budgetSpentByCategory(
      [expense(100, '2026-09-05'), leg],
      september,
    );
    expect(spent.get(FOOD)).toBe(100);
  });

  it('excludes a future-dated (scheduled) expense', () => {
    const spent = budgetSpentByCategory(
      [expense(100, '2026-09-20'), expense(9_999, '2026-09-21')],
      september,
    );
    expect(spent.get(FOOD)).toBe(100);
  });

  it('excludes income, uncategorised spend, and rows outside the period', () => {
    const spent = budgetSpentByCategory(
      [
        expense(1, '2026-09-02', FOOD, { type: 'income' }),
        expense(2, '2026-09-02', null),
        expense(4, '2026-08-31'),
        expense(8, '2026-10-01'),
      ],
      { ...september, today: '2026-10-15' },
    );
    expect(spent.get(FOOD)).toBeUndefined();
    expect(spent.size).toBe(0);
  });

  it('counts the period bounds inclusively', () => {
    const spent = budgetSpentByCategory(
      [expense(1, '2026-09-01'), expense(2, '2026-09-30')],
      { ...september, today: '2026-09-30' },
    );
    expect(spent.get(FOOD)).toBe(3);
  });

  it('throws on an inverted period rather than answering with no spend', () => {
    expect(() =>
      budgetSpentByCategory([expense(100, '2026-09-05')], {
        ...september,
        periodStart: '2026-09-30',
        periodEnd: '2026-09-01',
      }),
    ).toThrow(InvalidPeriodError);
  });

  it('refuses a malformed date', () => {
    expect(() =>
      budgetSpentByCategory([], { ...september, today: '2026-02-30' }),
    ).toThrow(RangeError);
  });

  it('throws on a counted row in another currency', () => {
    expect(() =>
      budgetSpentByCategory(
        [expense(100, '2026-09-02', FOOD, { currency: 'USD' })],
        september,
      ),
    ).toThrow(MixedCurrencyError);
  });

  it('feeds computeBudgetProgress end to end', () => {
    const spent = budgetSpentByCategory(
      [expense(900_000, '2026-09-02'), expense(50_000, '2026-09-25')],
      september,
    );
    const r = computeBudgetProgress({
      ...base,
      spentToDateMinor: spent.get(FOOD) ?? 0,
    });
    expect(r.spentMinor).toBe(900_000);
    expect(r.status).toBe('at_risk');
  });
});
