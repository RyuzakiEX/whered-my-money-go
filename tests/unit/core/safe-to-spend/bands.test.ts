import { describe, expect, it } from 'vitest';

import { MoneyError } from '@/lib/core/money/arithmetic';
import {
  computeSafeToSpend,
  GREEN_BUFFER_PERCENT,
  InvalidSafeToSpendInputError,
  safeToSpendStatus,
} from '@/lib/core/safe-to-spend';

import {
  account,
  input,
  scheduled,
  STS_FIXTURE_AMBER_BOUNDARY,
  STS_FIXTURE_EMPTY,
  STS_FIXTURE_NEGATIVE,
  STS_FIXTURE_RED_BOUNDARY,
  STS_FIXTURE_SPEC_S9,
} from './fixtures';

/**
 * M7-B02: the status bands, per docs/domain/safe-to-spend.md#status-bands.
 *
 *   green  total > 0.15 × periodIncome
 *   amber  total > 0, and not green
 *   red    total <= 0
 */

const band = (totalMinor: number, periodIncomeMinor: number) =>
  safeToSpendStatus({ totalMinor, periodIncomeMinor });

describe('safeToSpendStatus', () => {
  it('uses the documented 15% buffer', () => {
    expect(GREEN_BUFFER_PERCENT).toBe(15);
  });

  // ₱10,000 of income: the threshold is ₱1,500.00 exactly.
  it.each([
    [150_001, 'green'],
    [150_000, 'amber'],
    [149_999, 'amber'],
    [1, 'amber'],
    [0, 'red'],
    [-1, 'red'],
  ] as const)('₱10,000 of income: %i is %s', (total, expected) => {
    expect(band(total, 1_000_000)).toBe(expected);
  });

  // 0.15 × 101 = 15.15 minor units: the threshold is not rounded to 15.
  it('compares against the exact threshold when it is not a whole centavo', () => {
    expect(band(15, 101)).toBe('amber');
    expect(band(16, 101)).toBe('green');
  });

  // With no known income, "comfortable" is a claim the data does not support,
  // so green is unreachable however large the total.
  it.each([1, 150_000, Number.MAX_SAFE_INTEGER])(
    'no income: a positive total (%i) is amber, never green',
    (total) => {
      expect(band(total, 0)).toBe('amber');
    },
  );

  it.each([0, -1])('no income: %i is red', (total) => {
    expect(band(total, 0)).toBe('red');
  });

  // total × 100 is past 2^53 here: float arithmetic cannot tell these apart.
  it('is exact at the largest amounts', () => {
    const income = 9_007_199_254_740_980;
    const threshold = 1_351_079_888_211_147; // 0.15 × income, exactly
    expect(band(threshold, income)).toBe('amber');
    expect(band(threshold + 1, income)).toBe('green');
  });

  it('refuses a negative income: an income sum cannot be one', () => {
    expect(() => band(100, -1)).toThrow(InvalidSafeToSpendInputError);
  });

  it('refuses a fractional amount', () => {
    expect(() => band(0.5, 100)).toThrow(MoneyError);
    expect(() => band(100, 0.5)).toThrow(MoneyError);
  });
});

describe('computeSafeToSpend’s status', () => {
  it('STS_FIXTURE_SPEC_S9 is green: ₱23,500 > 0.15 × ₱15,000', () => {
    expect(computeSafeToSpend(STS_FIXTURE_SPEC_S9).status).toBe('green');
  });

  it('STS_FIXTURE_AMBER_BOUNDARY: exactly at the threshold is amber', () => {
    expect(computeSafeToSpend(STS_FIXTURE_AMBER_BOUNDARY).status).toBe('amber');
  });

  it('STS_FIXTURE_RED_BOUNDARY: exactly 0 is red, not amber', () => {
    expect(computeSafeToSpend(STS_FIXTURE_RED_BOUNDARY).status).toBe('red');
  });

  it('STS_FIXTURE_NEGATIVE is red', () => {
    expect(computeSafeToSpend(STS_FIXTURE_NEGATIVE).status).toBe('red');
  });

  // red ⟺ total <= 0 with no exception: a user with no accounts gets an
  // explanation instead of a band, which is the card's job (M7-F03).
  it('STS_FIXTURE_EMPTY: a total of 0 is red here too', () => {
    expect(computeSafeToSpend(STS_FIXTURE_EMPTY).status).toBe('red');
  });

  it('measures against income already received as well as expected', () => {
    // ₱2,000 left; ₱10,000 still expected is a ₱1,500 threshold: green.
    const value = input({
      accounts: [account({ balanceMinor: 200_000 })],
      scheduled: [
        scheduled({ id: 'in', direction: 'in', amountMinor: 1_000_000 }),
        scheduled({ id: 'out', amountMinor: 1_000_000 }),
      ],
    });
    expect(computeSafeToSpend(value).status).toBe('green');
    // Another ₱10,000 already received: the threshold is ₱3,000: amber.
    const received = { ...value, receivedIncomeThisPeriodMinor: 1_000_000 };
    expect(computeSafeToSpend(received).status).toBe('amber');
  });

  it('received income sets the band only, never the total', () => {
    const received = {
      ...STS_FIXTURE_SPEC_S9,
      receivedIncomeThisPeriodMinor: 6_600_000,
    };
    const before = computeSafeToSpend(STS_FIXTURE_SPEC_S9);
    expect(computeSafeToSpend(received)).toEqual({
      ...before,
      status: 'green',
    });
  });

  it('income expected after the horizon does not raise the threshold', () => {
    const value = input({
      accounts: [account({ balanceMinor: 100_000 })],
      receivedIncomeThisPeriodMinor: 100_000,
      scheduled: [
        scheduled({
          direction: 'in',
          date: '2026-10-01',
          amountMinor: 90_000_000,
        }),
      ],
    });
    expect(computeSafeToSpend(value).status).toBe('green');
  });

  it('refuses a negative received income', () => {
    expect(() =>
      computeSafeToSpend(input({ receivedIncomeThisPeriodMinor: -1 })),
    ).toThrow(InvalidSafeToSpendInputError);
  });
});
