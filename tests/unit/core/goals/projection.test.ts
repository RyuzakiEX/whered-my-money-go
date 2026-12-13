import { describe, expect, it } from 'vitest';

import {
  InvalidGoalError,
  MAX_PROJECTION_MONTHS,
  monthsUntil,
  projectGoal,
  sumContributions,
  TRAILING_PERIODS,
  type GoalProjectionInput,
} from '@/lib/core/goals';
import { MixedCurrencyError } from '@/lib/core/money/arithmetic';

import {
  contribution,
  goal,
  GOAL_FIXTURE_IMPACT_JAPAN_TRIP,
  GOAL_FIXTURE_WHATIF_EMERGENCY_FUND,
} from './fixtures';

/** docs/domain/goal-projection.md, M6-B04. */

function input(
  overrides: Partial<GoalProjectionInput> = {},
): GoalProjectionInput {
  return {
    today: '2026-09-09',
    goal: goal(),
    contributions: [],
    ...overrides,
  };
}

describe('the canonical fixtures', () => {
  it("spec §18's Emergency Fund: monthsNeeded === 8, completing 2027-05-31", () => {
    const r = projectGoal(GOAL_FIXTURE_WHATIF_EMERGENCY_FUND);
    expect(r.remainingMinor).toBe(5_000_000);
    expect(r.progressBps).toBe(5_000);
    expect(r.observedMonthlyRateMinor).toBe(625_000);
    expect(r.projectedCompletion).toEqual({
      kind: 'projected',
      monthsNeeded: 8,
      date: '2027-05-31',
    });
  });

  it("spec §14's Japan Trip baseline: monthsNeeded === 13, completing 2027-10-31", () => {
    const r = projectGoal(GOAL_FIXTURE_IMPACT_JAPAN_TRIP);
    expect(r.remainingMinor).toBe(7_800_000);
    expect(r.progressBps).toBe(3_500);
    expect(r.observedMonthlyRateMinor).toBe(600_000);
    expect(r.trailingWindow).toEqual({
      periods: ['2026-06', '2026-07', '2026-08'],
      contributedMinor: 1_800_000,
      periodsCounted: 3,
      contributionsConsidered: ['j1', 'j2', 'j3'],
    });
    expect(r.projectedCompletion).toEqual({
      kind: 'projected',
      monthsNeeded: 13,
      date: '2027-10-31',
    });
    expect(r.confidence).toBe('high');
  });
});

describe('monthsUntil', () => {
  // goal-projection.md#term-definitions, the worked table.
  it.each([
    ['2026-09-09', '2026-12-31', 4],
    ['2026-09-09', '2026-09-30', 1],
    ['2026-09-09', '2026-09-05', 0],
    ['2026-09-09', '2027-09-09', 13],
    ['2026-09-09', '2026-08-31', 0],
    ['2026-09-09', '2026-09-09', 1],
    ['2026-01-31', '2026-02-28', 1],
    ['2026-09-09', '2020-01-01', 0],
  ])('from %s to %s is %d', (today, target, months) => {
    expect(monthsUntil(today, target)).toBe(months);
  });
});

describe('position', () => {
  it('reports the remainder and progress in basis points', () => {
    const r = projectGoal(
      input({ goal: goal({ targetAmountMinor: 3, currentAmountMinor: 1 }) }),
    );
    expect(r.remainingMinor).toBe(2);
    // 3,333.33… bps floors: progress never rounds up to "done".
    expect(r.progressBps).toBe(3_333);
  });

  it('never shows 100% one centavo short of the target', () => {
    const r = projectGoal(
      input({
        goal: goal({
          targetAmountMinor: 10_000_000,
          currentAmountMinor: 9_999_999,
        }),
      }),
    );
    expect(r.progressBps).toBe(9_999);
    expect(r.remainingMinor).toBe(1);
  });

  it('a goal exactly at its target is reached', () => {
    const r = projectGoal(
      input({
        goal: goal({
          targetAmountMinor: 500_000,
          currentAmountMinor: 500_000,
          targetDate: '2026-12-31',
        }),
      }),
    );
    expect(r.remainingMinor).toBe(0);
    expect(r.progressBps).toBe(10_000);
    expect(r.requiredMonthlyContributionMinor).toBe(0);
    expect(r.projectedCompletion).toEqual({
      kind: 'already_reached',
      date: '2026-09-09',
      monthsNeeded: 0,
    });
    expect(r.behindTarget).toBe(false);
  });

  it('a goal past its target caps progress at 100% and owes nothing', () => {
    const r = projectGoal(
      input({
        goal: goal({
          targetAmountMinor: 700_000,
          currentAmountMinor: 1_000_000,
        }),
      }),
    );
    expect(r.remainingMinor).toBe(0);
    expect(r.progressBps).toBe(10_000);
    expect(r.projectedCompletion.kind).toBe('already_reached');
  });

  it('is exact for amounts whose product with 10,000 is beyond float precision', () => {
    const r = projectGoal(
      input({
        goal: goal({
          targetAmountMinor: 9_000_000_000_000,
          currentAmountMinor: 4_500_000_000_000,
        }),
      }),
    );
    expect(r.progressBps).toBe(5_000);
  });
});

describe('required monthly contribution', () => {
  it('rounds UP: ₱10,000 over 3 months is ₱3,333.34', () => {
    const r = projectGoal(
      input({
        today: '2026-09-09',
        goal: goal({ targetAmountMinor: 1_000_000, targetDate: '2026-11-30' }),
      }),
    );
    expect(r.monthsUntilTarget).toBe(3);
    expect(r.requiredMonthlyContributionMinor).toBe(333_334);
  });

  it('is null for a goal with no target date, and the projection still works', () => {
    const r = projectGoal(GOAL_FIXTURE_WHATIF_EMERGENCY_FUND);
    expect(r.monthsUntilTarget).toBeNull();
    expect(r.requiredMonthlyContributionMinor).toBeNull();
    expect(r.projectedCompletion.kind).toBe('projected');
    expect(r.behindTarget).toBe(false);
  });

  it('a target date in the past asks for the whole remainder now, without dividing by zero', () => {
    const r = projectGoal(
      input({
        goal: goal({
          targetAmountMinor: 1_000_000,
          currentAmountMinor: 400_000,
          targetDate: '2026-08-31',
        }),
      }),
    );
    expect(r.monthsUntilTarget).toBe(0);
    expect(r.requiredMonthlyContributionMinor).toBe(600_000);
    expect(r.behindTarget).toBe(true);
  });

  it('a target date earlier this month is past due: monthsUntil is 0, not -1', () => {
    const r = projectGoal(
      input({
        today: '2026-09-09',
        goal: goal({ targetAmountMinor: 900, targetDate: '2026-09-05' }),
      }),
    );
    expect(r.monthsUntilTarget).toBe(0);
    expect(r.requiredMonthlyContributionMinor).toBe(900);
  });

  it('a target date later this month still has this month: monthsUntil is 1', () => {
    const r = projectGoal(
      input({
        today: '2026-09-09',
        goal: goal({ targetAmountMinor: 900, targetDate: '2026-09-30' }),
      }),
    );
    expect(r.monthsUntilTarget).toBe(1);
    expect(r.requiredMonthlyContributionMinor).toBe(900);
  });

  it('spec §13 Japan Trip: ₱120,000 due in six months needs ₱20,000 a month', () => {
    // M6-B07's figure: created on 2026-09-09, due 2027-02-09 → 6 months.
    const r = projectGoal(
      input({
        goal: goal({ targetAmountMinor: 12_000_000, targetDate: '2027-02-09' }),
      }),
    );
    expect(r.monthsUntilTarget).toBe(6);
    expect(r.requiredMonthlyContributionMinor).toBe(2_000_000);
  });
});

describe('effective monthly target', () => {
  it.each([
    ['dated, no explicit target: the requirement', '2026-11-30', null, 333_334],
    [
      'dated, explicit target: the explicit one wins',
      '2026-11-30',
      500_000,
      500_000,
    ],
    ['undated, explicit target', null, 500_000, 500_000],
    ['undated, no explicit target: nothing', null, null, 0],
    ['an explicit 0 wins over the requirement', '2026-11-30', 0, 0],
  ] as const)('%s', (_label, targetDate, monthlyTargetMinor, expected) => {
    const r = projectGoal(
      input({
        goal: goal({
          targetAmountMinor: 1_000_000,
          targetDate,
          monthlyTargetMinor,
        }),
      }),
    );
    expect(r.effectiveMonthlyTargetMinor).toBe(expected);
  });
});

describe('observed rate and the trailing window', () => {
  it('defaults to three completed months', () => {
    expect(TRAILING_PERIODS).toBe(3);
  });

  it('no contributions at all: rate 0, "at this rate, never", low confidence', () => {
    const r = projectGoal(input());
    expect(r.observedMonthlyRateMinor).toBe(0);
    expect(r.projectedCompletion).toEqual({
      kind: 'never_at_this_rate',
      date: null,
    });
    expect(r.confidence).toBe('low');
    expect(r.trailingWindow.periodsCounted).toBe(0);
  });

  it('"at this rate, never" is behind a dated target', () => {
    const r = projectGoal(input({ goal: goal({ targetDate: '2027-01-31' }) }));
    expect(r.projectedCompletion.kind).toBe('never_at_this_rate');
    expect(r.behindTarget).toBe(true);
  });

  it('contributions only in the current month are not yet a rate', () => {
    const r = projectGoal(
      input({
        goal: goal({ currentAmountMinor: 500_000 }),
        contributions: [contribution('2026-09-02', 500_000)],
      }),
    );
    expect(r.observedMonthlyRateMinor).toBe(0);
    expect(r.trailingWindow.contributionsConsidered).toEqual([]);
    expect(r.projectedCompletion.kind).toBe('never_at_this_rate');
  });

  it('a single contribution last month is that month’s rate, with low confidence', () => {
    const c = contribution('2026-08-20', 500_000);
    const r = projectGoal(
      input({
        goal: goal({
          targetAmountMinor: 1_000_000,
          currentAmountMinor: 500_000,
        }),
        contributions: [c],
      }),
    );
    expect(r.trailingWindow.periodsCounted).toBe(1);
    expect(r.observedMonthlyRateMinor).toBe(500_000);
    expect(r.projectedCompletion).toEqual({
      kind: 'projected',
      monthsNeeded: 1,
      date: '2026-10-31',
    });
    expect(r.confidence).toBe('low');
  });

  it('counts periods from the first contribution, not blindly as three', () => {
    // A goal first funded in August has one period of history, not three.
    const r = projectGoal(
      input({
        goal: goal({ currentAmountMinor: 600_000 }),
        contributions: [contribution('2026-08-01', 600_000)],
      }),
    );
    expect(r.observedMonthlyRateMinor).toBe(600_000);
  });

  it('counts an empty month inside the window: a lapsed goal does not read as fast', () => {
    const r = projectGoal(
      input({
        goal: goal({ currentAmountMinor: 1_500_000 }),
        contributions: [contribution('2026-07-05', 1_500_000)],
      }),
    );
    expect(r.trailingWindow.periodsCounted).toBe(2);
    expect(r.observedMonthlyRateMinor).toBe(750_000);
  });

  it('excludes contributions before the window from the rate', () => {
    const old = contribution('2026-05-31', 9_000_000);
    const recent = contribution('2026-08-01', 300_000);
    const r = projectGoal(
      input({
        goal: goal({
          targetAmountMinor: 20_000_000,
          currentAmountMinor: 9_300_000,
        }),
        contributions: [old, recent],
      }),
    );
    expect(r.trailingWindow.contributedMinor).toBe(300_000);
    expect(r.trailingWindow.periodsCounted).toBe(3);
    expect(r.trailingWindow.contributionsConsidered).toEqual([recent.id]);
    expect(r.observedMonthlyRateMinor).toBe(100_000);
  });

  it('takes the first contribution date from the caller when only the window is passed', () => {
    // The query loads the window's rows and the first date separately.
    const r = projectGoal(
      input({
        goal: goal({ currentAmountMinor: 2_000_000 }),
        contributions: [contribution('2026-08-01', 300_000)],
        firstContributionOn: '2025-01-15',
      }),
    );
    expect(r.trailingWindow.periodsCounted).toBe(3);
    expect(r.observedMonthlyRateMinor).toBe(100_000);
  });

  it('never lets a late firstContributionOn shrink the divisor below the rows passed', () => {
    const r = projectGoal(
      input({
        goal: goal({ currentAmountMinor: 600 }),
        contributions: [
          contribution('2026-06-01', 300),
          contribution('2026-08-01', 300),
        ],
        firstContributionOn: '2026-09-01',
      }),
    );
    expect(r.trailingWindow.periodsCounted).toBe(3);
    expect(r.observedMonthlyRateMinor).toBe(200);
  });

  it('ignores a contribution dated after today', () => {
    const r = projectGoal(
      input({
        goal: goal({ currentAmountMinor: 500_000 }),
        contributions: [contribution('2026-10-01', 500_000)],
      }),
    );
    expect(r.trailingWindow.periodsCounted).toBe(0);
    expect(r.observedMonthlyRateMinor).toBe(0);
  });

  it('rounds the rate half-up', () => {
    const r = projectGoal(
      input({
        goal: goal({ currentAmountMinor: 200 }),
        contributions: [
          contribution('2026-06-01', 100),
          contribution('2026-08-01', 100),
        ],
      }),
    );
    // 200 / 3 = 66.67 → 67
    expect(r.observedMonthlyRateMinor).toBe(67);
  });

  it('crosses a year boundary', () => {
    const r = projectGoal(
      input({
        today: '2027-01-15',
        goal: goal({ currentAmountMinor: 300 }),
        contributions: [
          contribution('2026-10-31', 100),
          contribution('2026-11-01', 100),
          contribution('2026-12-31', 100),
        ],
      }),
    );
    expect(r.trailingWindow.periods).toEqual(['2026-10', '2026-11', '2026-12']);
    expect(r.trailingWindow.contributedMinor).toBe(300);
  });

  it('a one-month window sees only last month', () => {
    const r = projectGoal(
      input({
        trailingPeriods: 1,
        goal: goal({ currentAmountMinor: 800 }),
        contributions: [
          contribution('2026-07-01', 500),
          contribution('2026-08-01', 300),
        ],
      }),
    );
    expect(r.trailingWindow.periods).toEqual(['2026-08']);
    expect(r.observedMonthlyRateMinor).toBe(300);
  });
});

describe('projected completion', () => {
  it('lands on a month end, clamped: from January it reaches the end of February', () => {
    const r = projectGoal(
      input({
        today: '2027-01-31',
        goal: goal({ targetAmountMinor: 600, currentAmountMinor: 300 }),
        contributions: [contribution('2026-12-01', 300)],
      }),
    );
    expect(r.projectedCompletion).toEqual({
      kind: 'projected',
      monthsNeeded: 1,
      date: '2027-02-28',
    });
  });

  it('is behind a target date it will miss, and ahead of one it will make', () => {
    const base = {
      goal: goal({ targetAmountMinor: 1_200, currentAmountMinor: 300 }),
      contributions: [contribution('2026-08-01', 300)],
    };
    // 900 left at 300/month: 3 months → 2026-12-31. October leaves 2 months
    // (behind); December leaves 4.
    const late = projectGoal(
      input({ ...base, goal: { ...base.goal, targetDate: '2026-10-31' } }),
    );
    const onTime = projectGoal(
      input({ ...base, goal: { ...base.goal, targetDate: '2026-12-31' } }),
    );
    expect(late.projectedCompletion.date).toBe('2026-12-31');
    expect(late.behindTarget).toBe(true);
    expect(onTime.behindTarget).toBe(false);
  });

  it('saving exactly the required amount is on track, not behind', () => {
    // 1,200 left over Sep–Dec needs 300 a month; the user saves 300 a month.
    const r = projectGoal(
      input({
        goal: goal({
          targetAmountMinor: 2_100,
          currentAmountMinor: 900,
          targetDate: '2026-12-31',
        }),
        contributions: [
          contribution('2026-06-01', 300),
          contribution('2026-07-01', 300),
          contribution('2026-08-01', 300),
        ],
      }),
    );
    expect(r.requiredMonthlyContributionMinor).toBe(300);
    expect(r.observedMonthlyRateMinor).toBe(300);
    expect(r.behindTarget).toBe(false);
  });

  it('saving one unit under the requirement is behind', () => {
    const r = projectGoal(
      input({
        goal: goal({
          targetAmountMinor: 2_101,
          currentAmountMinor: 900,
          targetDate: '2026-12-31',
        }),
        contributions: [
          contribution('2026-06-01', 300),
          contribution('2026-07-01', 300),
          contribution('2026-08-01', 300),
        ],
      }),
    );
    expect(r.requiredMonthlyContributionMinor).toBe(301);
    expect(r.behindTarget).toBe(true);
  });

  it(`is beyond the horizon past ${String(MAX_PROJECTION_MONTHS)} months, with no date`, () => {
    const r = projectGoal(
      input({
        goal: goal({ targetAmountMinor: 10_000_000, currentAmountMinor: 3 }),
        contributions: [contribution('2026-08-01', 3)],
      }),
    );
    expect(r.projectedCompletion.kind).toBe('beyond_horizon');
    expect(r.projectedCompletion.date).toBeNull();
    expect(r.behindTarget).toBe(false);
  });

  it('exactly 600 months is still a date', () => {
    const r = projectGoal(
      input({
        goal: goal({ targetAmountMinor: 600 + 1, currentAmountMinor: 1 }),
        contributions: [contribution('2026-08-01', 1)],
      }),
    );
    expect(r.projectedCompletion).toEqual({
      kind: 'projected',
      monthsNeeded: 600,
      date: '2076-09-30',
    });
  });
});

describe('confidence', () => {
  it('is high at three steady months', () => {
    const r = projectGoal(GOAL_FIXTURE_WHATIF_EMERGENCY_FUND);
    expect(r.confidence).toBe('high');
  });

  it('is medium at three uneven months', () => {
    // 100, 100, 1,000: the coefficient of variation is about 1.1.
    const r = projectGoal(
      input({
        goal: goal({ currentAmountMinor: 1_200 }),
        contributions: [
          contribution('2026-06-01', 100),
          contribution('2026-07-01', 100),
          contribution('2026-08-01', 1_000),
        ],
      }),
    );
    expect(r.confidence).toBe('medium');
  });

  it('is medium at two months of contributions', () => {
    const r = projectGoal(
      input({
        goal: goal({ currentAmountMinor: 200 }),
        contributions: [
          contribution('2026-07-01', 100),
          contribution('2026-08-01', 100),
        ],
      }),
    );
    expect(r.confidence).toBe('medium');
  });

  it('is low with an empty month between two', () => {
    // Two periods counted but only one with money in it.
    const r = projectGoal(
      input({
        goal: goal({ currentAmountMinor: 100 }),
        contributions: [contribution('2026-07-01', 100)],
      }),
    );
    expect(r.confidence).toBe('low');
  });

  it('decides the coefficient of variation on integers, either side of 0.5', () => {
    // Population CV of (1, 1, 4) = sqrt(2)/2 ≈ 0.707: medium. Of (2, 3, 4):
    // sqrt(2/3)/3 ≈ 0.27: high.
    const uneven = projectGoal(
      input({
        goal: goal({ currentAmountMinor: 6 }),
        contributions: [
          contribution('2026-06-01', 1),
          contribution('2026-07-01', 1),
          contribution('2026-08-01', 4),
        ],
      }),
    );
    const steady = projectGoal(
      input({
        goal: goal({ currentAmountMinor: 9 }),
        contributions: [
          contribution('2026-06-01', 2),
          contribution('2026-07-01', 3),
          contribution('2026-08-01', 4),
        ],
      }),
    );
    expect(uneven.confidence).toBe('medium');
    expect(steady.confidence).toBe('high');
  });
});

describe('confidence at exactly CV 0.5', () => {
  it('is not high: the bound is strict (4nQ === 5S²)', () => {
    // (3, 3, 1, 1): mean 2, population SD 1, CV exactly 0.5.
    const r = projectGoal(
      input({
        trailingPeriods: 4,
        goal: goal({ currentAmountMinor: 8 }),
        contributions: [
          contribution('2026-05-01', 3),
          contribution('2026-06-01', 3),
          contribution('2026-07-01', 1),
          contribution('2026-08-01', 1),
        ],
      }),
    );
    expect(r.confidence).toBe('medium');
  });
});

describe('invariants', () => {
  it('G12: shuffling the contributions changes nothing', () => {
    const cs = GOAL_FIXTURE_IMPACT_JAPAN_TRIP.contributions;
    const forward = projectGoal(GOAL_FIXTURE_IMPACT_JAPAN_TRIP);
    const reversed = projectGoal({
      ...GOAL_FIXTURE_IMPACT_JAPAN_TRIP,
      contributions: [...cs].reverse(),
    });
    expect(reversed).toEqual(forward);
  });

  it('G4/G5: the required contribution covers the remainder, by less than a whole unit', () => {
    for (const [remaining, target] of [
      [1_000_000, '2026-11-30'],
      [7, '2027-02-01'],
      [12_345_679, '2029-03-15'],
    ] as const) {
      const r = projectGoal(
        input({
          goal: goal({ targetAmountMinor: remaining, targetDate: target }),
        }),
      );
      const months = r.monthsUntilTarget ?? 0;
      const required = r.requiredMonthlyContributionMinor ?? 0;
      expect(required * months).toBeGreaterThanOrEqual(remaining);
      expect((required - 1) * months).toBeLessThan(remaining);
    }
  });

  it('G6: adding a contribution in the window never lowers the rate', () => {
    const before = projectGoal(GOAL_FIXTURE_IMPACT_JAPAN_TRIP);
    const after = projectGoal({
      ...GOAL_FIXTURE_IMPACT_JAPAN_TRIP,
      contributions: [
        ...GOAL_FIXTURE_IMPACT_JAPAN_TRIP.contributions,
        contribution('2026-07-20', 1),
      ],
    });
    expect(after.observedMonthlyRateMinor).toBeGreaterThanOrEqual(
      before.observedMonthlyRateMinor,
    );
  });

  it('G13: identical input gives an identical result', () => {
    expect(projectGoal(GOAL_FIXTURE_IMPACT_JAPAN_TRIP)).toEqual(
      projectGoal(GOAL_FIXTURE_IMPACT_JAPAN_TRIP),
    );
  });

  it('G1: the saved amount is the sum of the contributions', () => {
    expect(
      sumContributions(GOAL_FIXTURE_WHATIF_EMERGENCY_FUND.contributions),
    ).toBe(1_875_000);
    expect(sumContributions([])).toBe(0);
  });
});

describe('refusals', () => {
  it.each([
    ['a zero target', goal({ targetAmountMinor: 0 })],
    ['a negative target', goal({ targetAmountMinor: -5 })],
    ['a fractional target', goal({ targetAmountMinor: 1.5 })],
    ['a negative saved amount', goal({ currentAmountMinor: -1 })],
    ['a fractional saved amount', goal({ currentAmountMinor: 0.5 })],
    ['a negative monthly target', goal({ monthlyTargetMinor: -1 })],
  ])('%s throws InvalidGoalError', (_label, g) => {
    expect(() => projectGoal(input({ goal: g }))).toThrow(InvalidGoalError);
  });

  it.each([0, -1, 1.5])('a trailing window of %d periods throws', (n) => {
    expect(() => projectGoal(input({ trailingPeriods: n }))).toThrow(
      InvalidGoalError,
    );
  });

  it('a contribution in another currency throws MixedCurrencyError', () => {
    expect(() =>
      projectGoal(
        input({
          contributions: [contribution('2026-08-01', 100, { currency: 'USD' })],
        }),
      ),
    ).toThrow(MixedCurrencyError);
  });

  it('a non-positive contribution throws', () => {
    expect(() =>
      projectGoal(input({ contributions: [contribution('2026-08-01', 0)] })),
    ).toThrow(InvalidGoalError);
  });

  it.each([
    ['today', { today: '2026-02-30' }],
    ['a target date', { goal: goal({ targetDate: '2026-13-01' }) }],
    ['a contribution date', { contributions: [contribution('2026-8-1', 1)] }],
    ['the first contribution date', { firstContributionOn: 'yesterday' }],
  ] as const)('a malformed %s throws RangeError', (_label, overrides) => {
    expect(() => projectGoal(input(overrides))).toThrow(RangeError);
  });
});
