import { describe, expect, it } from 'vitest';

import type { GoalProjectionResult } from '@/lib/core/goals';
import {
  formatGoalPercent,
  goalBarValue,
  projectedLabel,
  projectionCopy,
  requiredCopy,
} from '@/lib/utils/goal-copy';

/** M6-F01: the goal card's words, from a computed projection. */

function projection(
  overrides: Partial<GoalProjectionResult> = {},
): GoalProjectionResult {
  return {
    goalId: 'g',
    currency: 'PHP',
    targetAmountMinor: 12_000_000,
    currentAmountMinor: 4_200_000,
    remainingMinor: 7_800_000,
    progressBps: 3_500,
    monthsUntilTarget: 6,
    requiredMonthlyContributionMinor: 1_300_000,
    effectiveMonthlyTargetMinor: 1_300_000,
    observedMonthlyRateMinor: 600_000,
    trailingWindow: {
      periods: ['2026-06', '2026-07', '2026-08'],
      contributedMinor: 1_800_000,
      periodsCounted: 3,
      contributionsConsidered: [],
    },
    projectedCompletion: {
      kind: 'projected',
      date: '2027-10-31',
      monthsNeeded: 13,
    },
    behindTarget: false,
    confidence: 'high',
    ...overrides,
  };
}

describe('formatGoalPercent', () => {
  it.each([
    [3_500, '35%'],
    [0, '0%'],
    [9_999, '99%'],
    [10_000, '100%'],
    [3_333, '33%'],
  ])('%d bps is %s, floored', (bps, text) => {
    expect(formatGoalPercent(bps)).toBe(text);
  });

  it('refuses a fraction', () => {
    expect(() => formatGoalPercent(1.5)).toThrow(RangeError);
  });
});

describe('goalBarValue', () => {
  it('is whole percent, floored, so the bar is full only when reached', () => {
    expect(goalBarValue(9_999)).toBe(99);
    expect(goalBarValue(10_000)).toBe(100);
    expect(goalBarValue(3_550)).toBe(35);
  });
});

describe('projectionCopy', () => {
  it('on track: the month and the rate', () => {
    expect(projectionCopy(projection(), 0)).toBe(
      'On track for October 2027 at ₱6,000.00/month.',
    );
  });

  it('behind: says the projection is after the target date', () => {
    expect(projectionCopy(projection({ behindTarget: true }), 2)).toBe(
      'Projected October 2027 at ₱6,000.00/month, later than your target date.',
    );
  });

  it('hedges a low-confidence date', () => {
    expect(projectionCopy(projection({ confidence: 'low' }), 1)).toBe(
      'Early days, but roughly October 2027 at ₱6,000.00/month.',
    );
  });

  it('reached', () => {
    expect(
      projectionCopy(
        projection({
          remainingMinor: 0,
          projectedCompletion: {
            kind: 'already_reached',
            date: '2026-09-09',
            monthsNeeded: 0,
          },
        }),
        3,
      ),
    ).toBe('Done! You hit ₱120,000.00. 🎉');
  });

  it('stalled after contributions: not moving right now, a nudge, no date', () => {
    const text = projectionCopy(
      projection({
        projectedCompletion: { kind: 'never_at_this_rate', date: null },
      }),
      4,
    );
    expect(text).toBe(
      'Not moving right now. You haven’t added to this in a while. Even a little each month gets it going.',
    );
  });

  it('never contributed: not moving right now, and an invitation', () => {
    expect(
      projectionCopy(
        projection({
          projectedCompletion: { kind: 'never_at_this_rate', date: null },
        }),
        0,
      ),
    ).toBe(
      'Not moving right now. Add your first contribution and we’ll project a date.',
    );
  });

  it('beyond the horizon: years, not a date', () => {
    expect(
      projectionCopy(
        projection({
          observedMonthlyRateMinor: 20_000,
          projectedCompletion: {
            kind: 'beyond_horizon',
            date: null,
            monthsNeeded: 505,
          },
        }),
        5,
      ),
    ).toBe(
      'That’s a long way off. At ₱200.00 a month this takes about 42 years. Want to bump it up?',
    );
  });
});

describe('projectedLabel', () => {
  it.each([
    [projection(), 'October 2027'],
    [
      projection({
        projectedCompletion: { kind: 'never_at_this_rate', date: null },
      }),
      'Not yet',
    ],
    [
      projection({
        projectedCompletion: {
          kind: 'already_reached',
          date: '2026-09-09',
          monthsNeeded: 0,
        },
      }),
      'Reached',
    ],
    [
      projection({
        projectedCompletion: {
          kind: 'beyond_horizon',
          date: null,
          monthsNeeded: 700,
        },
      }),
      'Over 50 years',
    ],
  ])('%#: %s', (p, label) => {
    expect(projectedLabel(p)).toBe(label);
  });
});

describe('requiredCopy', () => {
  it('a dated goal: the monthly amount and the date', () => {
    expect(requiredCopy(projection(), '2027-03-31')).toBe(
      '₱13,000.00 a month to reach it by Wed, Mar 31, 2027',
    );
  });

  it('nothing for an undated goal', () => {
    expect(
      requiredCopy(
        projection({
          monthsUntilTarget: null,
          requiredMonthlyContributionMinor: null,
        }),
        null,
      ),
    ).toBeNull();
  });

  it('nothing once reached', () => {
    expect(
      requiredCopy(
        projection({ remainingMinor: 0, requiredMonthlyContributionMinor: 0 }),
        '2027-03-31',
      ),
    ).toBeNull();
  });

  it('past due: what is left, without a deadline it can no longer meet', () => {
    expect(
      requiredCopy(
        projection({
          monthsUntilTarget: 0,
          requiredMonthlyContributionMinor: 7_800_000,
        }),
        '2026-08-31',
      ),
    ).toBe('Past its target date, with ₱78,000.00 to go');
  });
});
