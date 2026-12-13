import { describe, expect, it } from 'vitest';

import {
  assertSameCurrency,
  divideRoundHalfUp,
  divideRoundUp,
  MixedCurrencyError,
  MoneyError,
  sumMinor,
} from '@/lib/core/money/arithmetic';

/**
 * The slice of docs/domain/money-and-rounding.md#function-contract that the
 * first total (M2-F01's accounts list) needs. The rest of the contract lands
 * with the first task that uses it.
 */
describe('sumMinor', () => {
  it('is 0 for an empty list, not an error', () => {
    expect(sumMinor([])).toBe(0);
  });

  it('adds exactly, with negatives (a card in debt)', () => {
    expect(sumMinor([150_000, 2_000_050, -1_200_000])).toBe(950_050);
  });

  it('never drifts the way float addition of the major amounts would', () => {
    // 0.1 + 0.2 !== 0.3 in floats; 10 + 20 === 30 in centavos.
    expect(sumMinor([10, 20])).toBe(30);
  });

  it('refuses a value that is not an integer — a float leaked in', () => {
    expect(() => sumMinor([100, 0.5])).toThrow(MoneyError);
  });

  it('refuses a total past the safe-integer ceiling', () => {
    expect(() => sumMinor([Number.MAX_SAFE_INTEGER, 1])).toThrow(MoneyError);
  });
});

describe('assertSameCurrency', () => {
  it('passes for an empty list and for one currency throughout', () => {
    expect(() => {
      assertSameCurrency('PHP', [], 'test');
    }).not.toThrow();
    expect(() => {
      assertSameCurrency(
        'PHP',
        [{ currency: 'PHP' }, { currency: 'PHP' }],
        't',
      );
    }).not.toThrow();
  });

  it('throws on the first mismatch, naming both currencies and the site', () => {
    let caught: unknown;
    try {
      assertSameCurrency(
        'PHP',
        [{ currency: 'PHP' }, { currency: 'USD' }, { currency: 'JPY' }],
        'accounts total',
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(MixedCurrencyError);
    expect(caught).toBeInstanceOf(MoneyError);
    expect(caught).toMatchObject({
      expected: 'PHP',
      found: 'USD',
      context: 'accounts total',
    });
  });
});

/**
 * money-and-rounding.md#division-and-rounding: half-up away from zero by
 * default, ceiling for the required monthly contribution. Both refuse a zero
 * divisor — "what does an empty period mean" is the caller's domain question.
 */
describe('divideRoundHalfUp', () => {
  it.each([
    [7, 2, 4],
    [-7, 2, -4],
    [1, 3, 0],
    [2, 3, 1],
    [5, 2, 3],
    [1_800_000, 3, 600_000],
    [0, 5, 0],
  ])('%d / %d = %d', (n, d, q) => {
    expect(divideRoundHalfUp(n, d)).toBe(q);
  });

  it('is exact past the float-precision edge', () => {
    // 2 * n would exceed MAX_SAFE_INTEGER in a naive (2q + d) / 2d.
    expect(divideRoundHalfUp(Number.MAX_SAFE_INTEGER, 2)).toBe(
      4_503_599_627_370_496,
    );
  });

  it('refuses a zero divisor', () => {
    expect(() => divideRoundHalfUp(5, 0)).toThrow(MoneyError);
  });

  it('refuses a non-integer operand', () => {
    expect(() => divideRoundHalfUp(5.5, 2)).toThrow(MoneyError);
    expect(() => divideRoundHalfUp(5, 1.5)).toThrow(MoneyError);
  });
});

describe('divideRoundUp', () => {
  it.each([
    [1_000_000, 3, 333_334],
    [7_800_000, 600_000, 13],
    [5_000_000, 1_125_000, 5],
    [6, 3, 2],
    [0, 4, 0],
    [1, 4, 1],
    [-7, 2, -3],
  ])('ceil(%d / %d) = %d', (n, d, q) => {
    expect(divideRoundUp(n, d)).toBe(q);
  });

  it('never undershoots: ₱10,000 over 3 months is ₱3,333.34, not ₱3,333.33', () => {
    expect(divideRoundUp(1_000_000, 3) * 3).toBeGreaterThanOrEqual(1_000_000);
  });

  it('refuses a zero divisor', () => {
    expect(() => divideRoundUp(5, 0)).toThrow(MoneyError);
  });

  it('refuses a non-integer operand', () => {
    expect(() => divideRoundUp(0.1, 1)).toThrow(MoneyError);
  });
});
