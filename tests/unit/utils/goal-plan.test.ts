import { describe, expect, it } from 'vitest';

import { goalPlan } from '@/lib/utils/goal-copy';

/**
 * M6-F02: the dialog's live commitment line, from lib/core's projectGoal —
 * the same figure the card shows once the goal is saved.
 */

const today = '2026-12-14';

describe('goalPlan', () => {
  it('a dated goal: the required monthly contribution, rounded up', () => {
    // 2027-05-31 from 2026-12-14 is 6 months (May counted); 120,000 / 6.
    expect(
      goalPlan({
        today,
        currency: 'PHP',
        targetAmountMinor: 12_000_000,
        savedMinor: 0,
        targetDate: '2027-05-31',
      }),
    ).toEqual({
      required: '₱20,000.00 a month to reach it by Mon, May 31, 2027',
      pastDue: false,
    });
  });

  it('rounds up, so the months add up to the target', () => {
    // 7 months: 100,000 / 7 = 14,285.714… → 14,285.72.
    expect(
      goalPlan({
        today,
        currency: 'PHP',
        targetAmountMinor: 10_000_000,
        savedMinor: 0,
        targetDate: '2027-06-14',
      }).required,
    ).toBe('₱14,285.72 a month to reach it by Mon, Jun 14, 2027');
  });

  it('an edit counts what is already saved', () => {
    expect(
      goalPlan({
        today,
        currency: 'PHP',
        targetAmountMinor: 12_000_000,
        savedMinor: 4_200_000,
        targetDate: '2027-05-31',
      }).required,
    ).toBe('₱13,000.00 a month to reach it by Mon, May 31, 2027');
  });

  it('no date: no required figure, and not past due', () => {
    expect(
      goalPlan({
        today,
        currency: 'PHP',
        targetAmountMinor: 12_000_000,
        savedMinor: 0,
        targetDate: null,
      }),
    ).toEqual({ required: null, pastDue: false });
  });

  it('a past date is accepted and flagged, with the whole remainder', () => {
    expect(
      goalPlan({
        today,
        currency: 'PHP',
        targetAmountMinor: 12_000_000,
        savedMinor: 2_000_000,
        targetDate: '2026-12-01',
      }),
    ).toEqual({
      required: 'Past its target date, with ₱100,000.00 to go',
      pastDue: true,
    });
  });

  it('today itself still gives the month', () => {
    expect(
      goalPlan({
        today,
        currency: 'PHP',
        targetAmountMinor: 500_000,
        savedMinor: 0,
        targetDate: today,
      }),
    ).toEqual({
      required: '₱5,000.00 a month to reach it by Mon, Dec 14, 2026',
      pastDue: false,
    });
  });

  it('a target already met needs nothing more', () => {
    expect(
      goalPlan({
        today,
        currency: 'PHP',
        targetAmountMinor: 500_000,
        savedMinor: 600_000,
        targetDate: '2027-05-31',
      }),
    ).toEqual({ required: null, pastDue: false });
  });
});
