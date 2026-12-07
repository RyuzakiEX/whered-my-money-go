import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { allocate, MoneyError } from '@/lib/core/money/arithmetic';

/**
 * Largest-remainder allocation (docs/domain/money-and-rounding.md
 * #largest-remainder-allocation): parts that sum to the whole exactly, with
 * ties broken by original index.
 */

describe('allocate', () => {
  it('MONEY_FIXTURE_ALLOCATE_100_THREE_WAYS: ₱100.00 three ways', () => {
    expect(allocate(10_000, [1, 1, 1])).toEqual([3334, 3333, 3333]);
  });

  it('MONEY_FIXTURE_CATEGORY_SHARES: spec §11 shares sum to 100%', () => {
    const bps = allocate(10_000, [720_000, 480_000, 210_000, 540_000]);
    expect(bps).toEqual([3692, 2462, 1077, 2769]);
    expect(bps.reduce((a, b) => a + b, 0)).toBe(10_000);
  });

  it.each([
    [0, [1, 1, 1], [0, 0, 0]],
    [-10_000, [1, 1, 1], [-3334, -3333, -3333]],
    [2, [1, 1, 1], [1, 1, 0]],
    [10_000, [3, 0, 1], [7500, 0, 2500]],
  ])('allocate(%d, %j) is %j', (total, weights, expected) => {
    expect(allocate(total, weights)).toEqual(expected);
  });

  it('throws with no weights or a zero weight sum', () => {
    expect(() => allocate(100, [])).toThrow(MoneyError);
    expect(() => allocate(100, [0, 0])).toThrow(MoneyError);
  });

  it('throws on a negative or non-integer weight, or a non-integer total', () => {
    expect(() => allocate(100, [1, -1, 1])).toThrow(MoneyError);
    expect(() => allocate(100, [0.5, 1])).toThrow(MoneyError);
    expect(() => allocate(1.5, [1, 1])).toThrow(MoneyError);
  });

  it('throws rather than lose precision when total × weight is unsafe', () => {
    expect(() => allocate(Number.MAX_SAFE_INTEGER, [3, 1])).toThrow(MoneyError);
  });

  describe('invariants (M1, M2, M3, M4, M5, M6)', () => {
    const total = fc.integer({ min: -1_000_000_000, max: 1_000_000_000 });
    const weights = fc
      .array(fc.integer({ min: 0, max: 1_000_000 }), {
        minLength: 1,
        maxLength: 12,
      })
      .filter((w) => w.some((x) => x > 0));

    it('M1 sums to the total and M2 keeps the length', () => {
      fc.assert(
        fc.property(total, weights, (t, w) => {
          const parts = allocate(t, w);
          expect(parts).toHaveLength(w.length);
          expect(parts.reduce((a, b) => a + b, 0)).toBe(t);
        }),
      );
    });

    it('M3 is deterministic across calls and copies', () => {
      fc.assert(
        fc.property(total, weights, (t, w) => {
          expect(allocate(t, [...w])).toEqual(allocate(t, w));
        }),
      );
    });

    it('M4 each part is within one minor unit of its exact share', () => {
      fc.assert(
        fc.property(total, weights, (t, w) => {
          const W = w.reduce((a, b) => a + b, 0);
          allocate(t, w).forEach((part, i) => {
            // |part − t·w_i/W| < 1  ⇔  |part·W − t·w_i| < W, in integers.
            expect(Math.abs(part * W - t * (w[i] ?? 0))).toBeLessThan(W);
          });
        }),
      );
    });

    it('M5 a zero weight gets zero, and M6 no part flips sign', () => {
      fc.assert(
        fc.property(total, weights, (t, w) => {
          allocate(t, w).forEach((part, i) => {
            if (w[i] === 0) expect(part).toBe(0);
            expect(
              Math.sign(part) === 0 || Math.sign(part) === Math.sign(t),
            ).toBe(true);
          });
        }),
      );
    });
  });
});
