import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  categoryBreakdown,
  type BreakdownCategory,
} from '@/lib/core/aggregates/breakdown';
import { MixedCurrencyError } from '@/lib/core/money/arithmetic';
import type { IncomeOrExpense, TransferLeg } from '@/lib/core/types';

/**
 * The spending breakdown (M4-B02): spec §31 Q4, "Where did my money go?".
 * Shares are basis points allocated by largest remainder, so they sum to
 * exactly 10,000 — 100.00% (docs/domain/money-and-rounding.md).
 */

let nextId = 0;

function expense(
  amountMinor: number,
  categoryId: string | null,
  occurredOn = '2026-09-05',
  type: 'income' | 'expense' = 'expense',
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
    categoryId,
    transferGroupId: null,
    transferDirection: null,
    createdAt: '2026-09-01T00:00:00Z',
    updatedAt: '2026-09-01T00:00:00Z',
  };
}

const cat = (id: string, name: string): BreakdownCategory => ({
  id,
  name,
  color: '#123456',
  icon: 'tag',
});

const period = {
  periodStart: '2026-09-01',
  periodEnd: '2026-09-30',
  today: '2026-09-15',
  currency: 'PHP',
};

const food = cat('c-food', 'Food');
const transport = cat('c-transport', 'Transportation');
const fun = cat('c-fun', 'Entertainment');
const shopping = cat('c-shop', 'Shopping');
const categories = [food, transport, fun, shopping];

describe('categoryBreakdown', () => {
  it('is empty with a zero total for an empty range', () => {
    expect(categoryBreakdown([], categories, period)).toEqual({
      totalMinor: 0,
      slices: [],
    });
  });

  it('gives a single category 100%', () => {
    const result = categoryBreakdown(
      [expense(5_00, food.id)],
      categories,
      period,
    );
    expect(result.slices).toEqual([
      { kind: 'category', category: food, amountMinor: 5_00, shareBps: 10_000 },
    ]);
  });

  it('three categories at ₱33.33 each share 33.34 / 33.33 / 33.33 = 100.00', () => {
    const result = categoryBreakdown(
      [
        expense(33_33, food.id),
        expense(33_33, transport.id),
        expense(33_33, fun.id),
      ],
      categories,
      period,
    );
    const shares = result.slices.map((s) => s.shareBps);
    expect(shares).toEqual([3334, 3333, 3333]);
    expect(shares.reduce((a, b) => a + b, 0)).toBe(10_000);
    // Equal amounts order by name: Entertainment, Food, Transportation.
    expect(
      result.slices.map((s) =>
        s.kind === 'category' ? s.category.name : null,
      ),
    ).toEqual(['Entertainment', 'Food', 'Transportation']);
  });

  it('reproduces MONEY_FIXTURE_CATEGORY_SHARES, ordered by amount', () => {
    const result = categoryBreakdown(
      [
        expense(720_000, food.id),
        expense(480_000, transport.id),
        expense(210_000, fun.id),
        expense(540_000, shopping.id),
      ],
      categories,
      period,
    );
    expect(result.totalMinor).toBe(1_950_000);
    expect(
      result.slices.map((s) => [
        s.kind === 'category' ? s.category.name : null,
        s.shareBps,
      ]),
    ).toEqual([
      ['Food', 3692],
      ['Shopping', 2769],
      ['Transportation', 2462],
      ['Entertainment', 1077],
    ]);
  });

  it('sums several rows per category', () => {
    const result = categoryBreakdown(
      [expense(1_00, food.id), expense(2_00, food.id), expense(1_00, fun.id)],
      categories,
      period,
    );
    expect(result.slices.map((s) => s.amountMinor)).toEqual([3_00, 1_00]);
    expect(result.totalMinor).toBe(4_00);
  });

  it('groups uncategorised spending into one explicit slice instead of dropping it', () => {
    const result = categoryBreakdown(
      [expense(4_00, null), expense(1_00, null), expense(5_00, food.id)],
      categories,
      period,
    );
    expect(result.totalMinor).toBe(10_00);
    expect(result.slices).toEqual([
      { kind: 'category', category: food, amountMinor: 5_00, shareBps: 5_000 },
      { kind: 'uncategorised', amountMinor: 5_00, shareBps: 5_000 },
    ]);
  });

  it('orders by amount, then name, then id — deterministic for equal names', () => {
    const a = cat('c-b', 'Same');
    const b = cat('c-a', 'Same');
    const rows = [
      expense(1_00, a.id),
      expense(1_00, b.id),
      expense(2_00, food.id),
    ];
    const forward = categoryBreakdown(rows, [a, b, food], period);
    const reversed = categoryBreakdown(
      [...rows].reverse(),
      [food, b, a],
      period,
    );
    expect(forward).toEqual(reversed);
    expect(
      forward.slices.map((s) => (s.kind === 'category' ? s.category.id : null)),
    ).toEqual(['c-food', 'c-a', 'c-b']);
  });

  it('puts uncategorised after categories of equal amount, whatever the input order', () => {
    const rows = [
      expense(2_00, null),
      expense(2_00, transport.id),
      expense(2_00, food.id),
    ];
    const forward = categoryBreakdown(rows, categories, period);
    const reversed = categoryBreakdown([...rows].reverse(), categories, period);
    expect(forward).toEqual(reversed);
    expect(
      forward.slices.map((s) =>
        s.kind === 'category' ? s.category.name : s.kind,
      ),
    ).toEqual(['Food', 'Transportation', 'uncategorised']);
    expect(forward.slices.map((s) => s.shareBps)).toEqual([3334, 3333, 3333]);
  });

  it('excludes income, transfers and future-dated rows', () => {
    const leg: TransferLeg = {
      ...expense(9_00, null),
      type: 'transfer',
      categoryId: null,
      transferGroupId: 'g',
      transferDirection: 'out',
    };
    const result = categoryBreakdown(
      [
        expense(3_00, food.id),
        expense(50_00, null, '2026-09-05', 'income'),
        leg,
        expense(7_00, food.id, '2026-09-16'),
        expense(8_00, food.id, '2026-08-31'),
      ],
      categories,
      period,
    );
    expect(result).toEqual({
      totalMinor: 3_00,
      slices: [
        {
          kind: 'category',
          category: food,
          amountMinor: 3_00,
          shareBps: 10_000,
        },
      ],
    });
  });

  it('crosses a month boundary when the range does', () => {
    const result = categoryBreakdown(
      [
        expense(1_00, food.id, '2026-08-31'),
        expense(1_00, food.id, '2026-09-01'),
      ],
      categories,
      {
        periodStart: '2026-08-15',
        periodEnd: '2026-09-14',
        today: '2026-09-15',
        currency: 'PHP',
      },
    );
    expect(result.totalMinor).toBe(2_00);
  });

  it('throws on a category it was not given, rather than mislabel spending', () => {
    expect(() =>
      categoryBreakdown([expense(1_00, 'c-missing')], categories, period),
    ).toThrow(/c-missing/);
  });

  it('throws MixedCurrencyError on a counted row in another currency', () => {
    expect(() =>
      categoryBreakdown(
        [{ ...expense(1_00, food.id), currency: 'USD' }],
        categories,
        period,
      ),
    ).toThrow(MixedCurrencyError);
  });

  it('property: shares sum to exactly 10,000 bps and amounts to the total', async () => {
    const pool = Array.from({ length: 8 }, (_, i) =>
      cat(`c-${String(i)}`, `Cat ${String(i)}`),
    );
    const rows = fc.array(
      fc.record({
        amount: fc.integer({ min: 1, max: 100_000_000 }),
        category: fc.option(fc.integer({ min: 0, max: 7 }), { nil: null }),
      }),
      { minLength: 1, maxLength: 40 },
    );
    await fc.assert(
      fc.property(rows, (generated) => {
        const txs = generated.map((g) =>
          expense(
            g.amount,
            g.category === null ? null : `c-${String(g.category)}`,
          ),
        );
        const result = categoryBreakdown(txs, pool, period);
        expect(result.slices.reduce((a, s) => a + s.shareBps, 0)).toBe(10_000);
        expect(result.slices.reduce((a, s) => a + s.amountMinor, 0)).toBe(
          result.totalMinor,
        );
        expect(result.totalMinor).toBe(
          generated.reduce((a, g) => a + g.amount, 0),
        );
      }),
    );
  });
});
