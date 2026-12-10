import { describe, expect, it } from 'vitest';

import {
  budgetPeriodAccess,
  budgetPeriodOf,
  isWritablePeriod,
  shiftPeriod,
} from '@/lib/core/budgets/period';

/**
 * M5-B06: which calendar month a budget period is, and whether it can take
 * new budgets. Pure: `today` is the user's local date, injected.
 */

describe('budgetPeriodOf', () => {
  it.each([
    ['2026-09-20', '2026-09-01', '2026-09-30'],
    ['2026-09-01', '2026-09-01', '2026-09-30'],
    ['2026-02-28', '2026-02-01', '2026-02-28'],
    ['2028-02-29', '2028-02-01', '2028-02-29'],
    ['2026-12-31', '2026-12-01', '2026-12-31'],
  ])('%s is in the period %s → %s', (today, start, end) => {
    expect(budgetPeriodOf(today)).toEqual({
      periodStart: start,
      periodEnd: end,
    });
  });

  it('refuses a malformed date', () => {
    expect(() => budgetPeriodOf('2026-02-30')).toThrow(RangeError);
  });
});

describe('shiftPeriod', () => {
  it.each([
    ['2026-09-01', 1, '2026-10-01'],
    ['2026-09-01', -1, '2026-08-01'],
    ['2026-12-01', 1, '2027-01-01'],
    ['2026-01-01', -1, '2025-12-01'],
    ['2026-01-01', 14, '2027-03-01'],
    ['2026-03-01', -15, '2024-12-01'],
    ['2026-05-01', 0, '2026-05-01'],
  ])('%s shifted by %i is %s', (start, months, expected) => {
    expect(shiftPeriod(start, months)).toBe(expected);
  });

  it('refuses a period start that is not the 1st', () => {
    expect(() => shiftPeriod('2026-09-15', 1)).toThrow(RangeError);
  });
});

describe('budgetPeriodAccess', () => {
  const today = '2026-09-20';

  it.each([
    ['2026-08-01', 'past'],
    ['2025-09-01', 'past'],
    ['2026-09-01', 'current'],
    ['2026-10-01', 'next'],
    ['2026-11-01', 'beyond'],
    ['2027-09-01', 'beyond'],
  ] as const)('%s is %s', (periodStart, access) => {
    expect(budgetPeriodAccess(periodStart, today)).toBe(access);
  });

  it('turns over at the 1st: on the last day, next month is next', () => {
    expect(budgetPeriodAccess('2026-10-01', '2026-09-30')).toBe('next');
    expect(budgetPeriodAccess('2026-10-01', '2026-10-01')).toBe('current');
    expect(budgetPeriodAccess('2026-09-01', '2026-10-01')).toBe('past');
  });

  it('crosses a year boundary', () => {
    expect(budgetPeriodAccess('2027-01-01', '2026-12-31')).toBe('next');
    expect(budgetPeriodAccess('2027-02-01', '2026-12-31')).toBe('beyond');
  });

  it('refuses a period start that is not the 1st', () => {
    expect(() => budgetPeriodAccess('2026-09-02', today)).toThrow(RangeError);
  });
});

describe('isWritablePeriod', () => {
  it('allows this month and next, and nothing else', () => {
    const today = '2026-09-20';
    expect(isWritablePeriod('2026-08-01', today)).toBe(false);
    expect(isWritablePeriod('2026-09-01', today)).toBe(true);
    expect(isWritablePeriod('2026-10-01', today)).toBe(true);
    expect(isWritablePeriod('2026-11-01', today)).toBe(false);
  });
});
