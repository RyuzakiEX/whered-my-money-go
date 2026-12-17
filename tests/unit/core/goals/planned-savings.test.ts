import { describe, expect, it } from 'vitest';

import {
  computePlannedSavings,
  type PlannedSavingsInput,
  type ProjectionContribution,
} from '@/lib/core/goals';
import { MixedCurrencyError } from '@/lib/core/money/arithmetic';

import { contribution, goal } from './fixtures';

/**
 * M6-B05: the PlannedSavings term Safe to Spend subtracts
 * (docs/domain/goal-projection.md#plannedsavings--the-term-safe-to-spend-consumes).
 */

function input(
  overrides: Partial<PlannedSavingsInput> = {},
): PlannedSavingsInput {
  return {
    today: '2026-09-09',
    goals: [],
    contributionsByGoalId: {},
    currency: 'PHP',
    ...overrides,
  };
}

/** spec §9's ₱10,000 savings target, shared with safe-to-spend.md's fixture. */
const GOAL_FIXTURE_PLANNED_SAVINGS_STS = input({
  goals: [
    goal({
      id: 'goal-emergency',
      name: 'Emergency Fund',
      targetAmountMinor: 10_000_000,
      currentAmountMinor: 3_500_000,
      monthlyTargetMinor: 600_000,
    }),
    goal({
      id: 'goal-japan',
      name: 'Japan Trip',
      targetAmountMinor: 12_000_000,
      currentAmountMinor: 4_200_000,
      monthlyTargetMinor: 400_000,
    }),
    goal({
      id: 'goal-laptop',
      name: 'New Laptop',
      status: 'paused',
      targetAmountMinor: 7_000_000,
      currentAmountMinor: 2_500_000,
      monthlyTargetMinor: 300_000,
    }),
  ],
});

describe('computePlannedSavings', () => {
  it('is zero with an empty breakdown when there are no goals', () => {
    expect(computePlannedSavings(input())).toEqual({
      totalMinor: 0,
      perGoal: [],
    });
  });

  it("reproduces spec §9's ₱10,000: ₱6,000 + ₱4,000, the paused laptop 0", () => {
    const r = computePlannedSavings(GOAL_FIXTURE_PLANNED_SAVINGS_STS);
    expect(r.totalMinor).toBe(1_000_000);
    expect(r.perGoal.map((e) => [e.goalId, e.plannedMinor])).toEqual([
      ['goal-emergency', 600_000],
      ['goal-japan', 400_000],
      ['goal-laptop', 0],
    ]);
  });

  it('attributes each line to its goal by id and name, in input order', () => {
    const r = computePlannedSavings(GOAL_FIXTURE_PLANNED_SAVINGS_STS);
    expect(r.perGoal[1]).toEqual({
      goalId: 'goal-japan',
      goalName: 'Japan Trip',
      effectiveMonthlyTargetMinor: 400_000,
      contributedThisPeriodMinor: 0,
      plannedMinor: 400_000,
    });
  });

  it('a single dated goal reserves its required monthly contribution', () => {
    // ₱10,000 over Sep–Nov: ₱3,333.34 a month, rounded up.
    const r = computePlannedSavings(
      input({
        goals: [
          goal({ targetAmountMinor: 1_000_000, targetDate: '2026-11-30' }),
        ],
      }),
    );
    expect(r.totalMinor).toBe(333_334);
  });

  it('floors per goal, not on the sum: over-funding one goal frees nothing for another', () => {
    // GOAL_FIXTURE_PER_GOAL_FLOOR. A: ₱5,000 committed, ₱8,000 in.
    // B: ₱5,000 committed, ₱1,000 in. ₱4,000 still owed — not ₱1,000.
    const a = goal({
      id: 'a',
      monthlyTargetMinor: 500_000,
      currentAmountMinor: 800_000,
    });
    const b = goal({
      id: 'b',
      monthlyTargetMinor: 500_000,
      currentAmountMinor: 100_000,
    });
    const r = computePlannedSavings(
      input({
        goals: [a, b],
        contributionsByGoalId: {
          a: [contribution('2026-09-02', 800_000)],
          b: [contribution('2026-09-03', 100_000)],
        },
      }),
    );
    expect(r.totalMinor).toBe(400_000);
    expect(r.perGoal.map((e) => e.plannedMinor)).toEqual([0, 400_000]);
  });

  it.each([
    ['paused', 'paused'],
    ['achieved', 'achieved'],
    ['archived', 'archived'],
  ] as const)('a %s goal contributes exactly 0', (_label, status) => {
    const r = computePlannedSavings(
      input({ goals: [goal({ status, monthlyTargetMinor: 500_000 })] }),
    );
    expect(r.totalMinor).toBe(0);
    expect(r.perGoal[0]?.plannedMinor).toBe(0);
  });

  it('mixes statuses: only the active goals count', () => {
    const r = computePlannedSavings(
      input({
        goals: [
          goal({ id: '1', monthlyTargetMinor: 100 }),
          goal({ id: '2', status: 'paused', monthlyTargetMinor: 200 }),
          goal({ id: '3', monthlyTargetMinor: 400 }),
          goal({ id: '4', status: 'archived', monthlyTargetMinor: 800 }),
        ],
      }),
    );
    expect(r.totalMinor).toBe(500);
  });

  it('a goal already met contributes 0, even with a monthly commitment', () => {
    const r = computePlannedSavings(
      input({
        goals: [
          goal({
            targetAmountMinor: 500_000,
            currentAmountMinor: 500_000,
            monthlyTargetMinor: 100_000,
          }),
        ],
      }),
    );
    expect(r.totalMinor).toBe(0);
  });

  it('a goal past its target date contributes 0, not the whole remainder at once', () => {
    const r = computePlannedSavings(
      input({
        goals: [
          goal({ targetAmountMinor: 7_800_000, targetDate: '2026-08-31' }),
        ],
      }),
    );
    expect(r.totalMinor).toBe(0);
    expect(r.perGoal[0]?.effectiveMonthlyTargetMinor).toBe(0);
  });

  it('a past-due goal with an explicit monthly commitment still reserves the commitment', () => {
    const r = computePlannedSavings(
      input({
        goals: [
          goal({ targetDate: '2026-08-31', monthlyTargetMinor: 500_000 }),
        ],
      }),
    );
    expect(r.totalMinor).toBe(500_000);
  });

  it('caps a commitment at what the goal still needs, so the last contribution releases nothing', () => {
    // ₱5,000 a month toward a goal ₱100 short reserves ₱100, not ₱5,000.
    const g = goal({
      id: 'g',
      targetAmountMinor: 1_000_000,
      currentAmountMinor: 990_000,
      monthlyTargetMinor: 500_000,
    });
    const before = computePlannedSavings(input({ goals: [g] }));
    const after = computePlannedSavings(
      input({
        goals: [{ ...g, currentAmountMinor: 1_000_000 }],
        contributionsByGoalId: { g: [contribution('2026-09-05', 10_000)] },
      }),
    );
    expect(before.totalMinor).toBe(10_000);
    expect(after.totalMinor).toBe(0);
  });

  it('caps a commitment at the remainder as of the 1st, not as of today', () => {
    // ₱3,000 short on the 1st, ₱1,000 contributed since: ₱2,000 still owed.
    const r = computePlannedSavings(
      input({
        goals: [
          goal({
            id: 'g',
            targetAmountMinor: 1_000_000,
            currentAmountMinor: 998_000,
            monthlyTargetMinor: 500_000,
          }),
        ],
        contributionsByGoalId: { g: [contribution('2026-09-02', 1_000)] },
      }),
    );
    expect(r.perGoal[0]?.effectiveMonthlyTargetMinor).toBe(3_000);
    expect(r.totalMinor).toBe(2_000);
  });

  it('a goal with no target date and no commitment contributes 0: nothing is invented', () => {
    const r = computePlannedSavings(
      input({ goals: [goal({ targetDate: null })] }),
    );
    expect(r.totalMinor).toBe(0);
  });

  it('an explicit commitment of 0 wins over the derived requirement', () => {
    const r = computePlannedSavings(
      input({
        goals: [
          goal({
            targetAmountMinor: 1_000_000,
            targetDate: '2026-11-30',
            monthlyTargetMinor: 0,
          }),
        ],
      }),
    );
    expect(r.totalMinor).toBe(0);
  });

  it('subtracts only this month’s contributions up to today', () => {
    const r = computePlannedSavings(
      input({
        goals: [
          goal({
            id: 'g',
            monthlyTargetMinor: 500_000,
            currentAmountMinor: 600_000,
          }),
        ],
        contributionsByGoalId: {
          g: [
            contribution('2026-08-31', 100_000), // last month
            contribution('2026-09-01', 200_000), // counts
            contribution('2026-09-09', 100_000), // today: counts
            contribution('2026-09-10', 200_000), // after today
          ],
        },
      }),
    );
    expect(r.perGoal[0]?.contributedThisPeriodMinor).toBe(300_000);
    expect(r.totalMinor).toBe(200_000);
  });

  it('measures a dated requirement from the month’s start, so contributing is neutral', () => {
    // ₱20,000 left at the start of September over Sep–Oct: ₱10,000 a month.
    // A ₱5,000 contribution leaves ₱5,000 owed this month. Re-deriving the
    // requirement from today's remainder (₱15,000 / 2 = ₱7,500) would leave
    // only ₱2,500 — releasing ₱2,500 of Safe to Spend for saving.
    const target = goal({
      id: 'g',
      targetAmountMinor: 2_000_000,
      targetDate: '2026-10-31',
    });
    const before = computePlannedSavings(input({ goals: [target] }));
    const after = computePlannedSavings(
      input({
        goals: [{ ...target, currentAmountMinor: 500_000 }],
        contributionsByGoalId: { g: [contribution('2026-09-05', 500_000)] },
      }),
    );
    expect(before.totalMinor).toBe(1_000_000);
    expect(after.perGoal[0]?.effectiveMonthlyTargetMinor).toBe(1_000_000);
    expect(after.totalMinor).toBe(500_000);
  });

  it('ignores contributions keyed to a goal not in the list', () => {
    const r = computePlannedSavings(
      input({
        goals: [goal({ id: 'g', monthlyTargetMinor: 100 })],
        contributionsByGoalId: { other: [contribution('2026-09-01', 100)] },
      }),
    );
    expect(r.totalMinor).toBe(100);
  });

  it('refuses an active goal in another currency', () => {
    expect(() =>
      computePlannedSavings(
        input({ goals: [goal({ currency: 'USD', monthlyTargetMinor: 100 })] }),
      ),
    ).toThrow(MixedCurrencyError);
  });

  it('leaves an inactive goal in another currency alone: it reserves nothing', () => {
    const r = computePlannedSavings(
      input({ goals: [goal({ currency: 'USD', status: 'archived' })] }),
    );
    expect(r.totalMinor).toBe(0);
  });

  it('refuses a contribution in another currency', () => {
    expect(() =>
      computePlannedSavings(
        input({
          goals: [goal({ id: 'g', monthlyTargetMinor: 100 })],
          contributionsByGoalId: {
            g: [contribution('2026-09-01', 100, { currency: 'USD' })],
          },
        }),
      ),
    ).toThrow(MixedCurrencyError);
  });

  it('refuses a malformed today', () => {
    expect(() => computePlannedSavings(input({ today: '2026-9-9' }))).toThrow(
      RangeError,
    );
  });
});

/**
 * M7-B04. A contribution scheduled for later this month whose transfer leaves
 * the spendable accounts is already an upcoming expense in Safe to Spend.
 * Reserving it here as well would charge the same money twice.
 */
describe('a contribution already charged as a scheduled outflow', () => {
  const later = (amount: number, occurredOn = '2026-09-25') => ({
    ...contribution(occurredOn, amount),
    chargedAsScheduled: true,
  });
  const planned = (
    g: Parameters<typeof goal>[0],
    contributions: readonly ProjectionContribution[],
    today = '2026-09-09',
  ) =>
    computePlannedSavings(
      input({
        today,
        goals: [goal({ id: 'g', ...g })],
        contributionsByGoalId: { g: contributions },
      }),
    ).totalMinor;

  it('is not reserved again', () => {
    const g = { monthlyTargetMinor: 1_000_000, currentAmountMinor: 1_000_000 };
    expect(planned(g, [later(1_000_000)])).toBe(0);
  });

  it('leaves the rest of the commitment reserved', () => {
    const g = { monthlyTargetMinor: 1_000_000, currentAmountMinor: 400_000 };
    expect(planned(g, [later(400_000)])).toBe(600_000);
  });

  // ₱20,000 over September and October: ₱10,000 a month, ₱5,000 scheduled.
  it('reserves the same on the day it is scheduled and the day it happens', () => {
    const g = {
      targetAmountMinor: 2_000_000,
      currentAmountMinor: 500_000,
      targetDate: '2026-10-31',
    };
    expect(planned(g, [later(500_000)])).toBe(500_000);
    expect(
      planned(g, [contribution('2026-09-25', 500_000)], '2026-09-25'),
    ).toBe(500_000);
  });

  it('still reserves a future contribution that no transfer charges', () => {
    const g = { monthlyTargetMinor: 1_000_000, currentAmountMinor: 1_000_000 };
    expect(planned(g, [contribution('2026-09-25', 1_000_000)])).toBe(1_000_000);
  });

  /**
   * A goal's saved amount is the sum of ALL its contributions, later ones
   * included, and reaching the target marks it achieved. Neither may release
   * money today for something that has not happened. ₱10,000 due this month.
   */
  describe('a later contribution that no transfer charges', () => {
    const due = { targetAmountMinor: 1_000_000, targetDate: '2026-09-30' };

    it('does not shrink a dated goal’s requirement', () => {
      expect(
        planned({ ...due, currentAmountMinor: 400_000 }, [
          contribution('2026-09-25', 400_000),
        ]),
      ).toBe(1_000_000);
    });

    it.each(['2026-09-25', '2026-10-05'])(
      'does not settle a goal it would complete (%s)',
      (on) => {
        expect(
          planned(
            { ...due, currentAmountMinor: 1_000_000, status: 'achieved' },
            [contribution(on, 1_000_000)],
          ),
        ).toBe(1_000_000);
      },
    );

    it('leaves a goal already met without it at 0', () => {
      expect(
        planned({ ...due, currentAmountMinor: 1_200_000, status: 'achieved' }, [
          contribution('2026-08-01', 1_000_000),
          contribution('2026-09-25', 200_000),
        ]),
      ).toBe(0);
    });

    it('never wakes a paused goal', () => {
      expect(
        planned({ ...due, currentAmountMinor: 400_000, status: 'paused' }, [
          contribution('2026-09-25', 400_000),
        ]),
      ).toBe(0);
    });
  });

  it('counts the last day of the month, and nothing after it', () => {
    const g = { monthlyTargetMinor: 1_000_000, currentAmountMinor: 1_000_000 };
    expect(planned(g, [later(1_000_000, '2026-09-30')])).toBe(0);
    expect(planned(g, [later(1_000_000, '2026-10-01')])).toBe(1_000_000);
  });
});

/**
 * "No, just log it": the goal's saved amount rises, but the money is still in
 * an account Safe to Spend counts, so it must stay reserved. The result has to
 * equal what it was before logging. ₱10,000 due this month.
 */
describe('a contribution this month that moved no spendable money', () => {
  const due = { targetAmountMinor: 1_000_000, targetDate: '2026-09-30' };
  const logged = (amount: number, on = '2026-09-09') => ({
    ...contribution(on, amount),
    movedNoMoney: true,
  });
  const line = (
    g: Parameters<typeof goal>[0],
    contributions: PlannedSavingsInput['contributionsByGoalId'][string],
  ) =>
    computePlannedSavings(
      input({
        goals: [goal({ id: 'g', ...g })],
        contributionsByGoalId: { g: contributions },
      }),
    ).perGoal[0];

  it('stays reserved, for a dated goal and for a commitment', () => {
    const saved = { currentAmountMinor: 400_000 };
    const undated = { targetDate: null, monthlyTargetMinor: 300_000 };
    expect(line({ ...due, ...saved }, [logged(400_000)])).toMatchObject({
      contributedThisPeriodMinor: 0,
      plannedMinor: 1_000_000,
    });
    expect(
      line({ ...due, ...undated, ...saved }, [logged(400_000)]),
    ).toMatchObject({ plannedMinor: 300_000 });
  });

  it('does not settle the goal it completes', () => {
    const g = { ...due, currentAmountMinor: 1_000_000 };
    expect(
      line({ ...g, status: 'achieved' }, [logged(1_000_000)])?.plannedMinor,
    ).toBe(1_000_000);
  });

  it('leaves the part that did move counted', () => {
    const g = { ...due, currentAmountMinor: 700_000 };
    expect(
      line(g, [contribution('2026-09-05', 300_000), logged(400_000)]),
    ).toMatchObject({
      contributedThisPeriodMinor: 300_000,
      plannedMinor: 700_000,
    });
  });

  // The reserve is this month's. Last month's log is simply savings.
  it('counts as saved from the next month on', () => {
    const g = { ...due, currentAmountMinor: 400_000 };
    expect(line(g, [logged(400_000, '2026-08-31')])?.plannedMinor).toBe(
      600_000,
    );
    expect(line(g, [logged(400_000, '2026-09-01')])?.plannedMinor).toBe(
      1_000_000,
    );
  });
});

describe('invariants', () => {
  const goals = [
    goal({ id: 'a', targetAmountMinor: 3_000_000, targetDate: '2026-12-31' }),
    goal({ id: 'b', monthlyTargetMinor: 250_000 }),
    goal({ id: 'c', status: 'paused', monthlyTargetMinor: 900_000 }),
  ];

  it('G8: contributing to any goal never increases PlannedSavings', () => {
    const base = computePlannedSavings(input({ goals }));
    for (const id of ['a', 'b', 'c']) {
      for (const amount of [1, 50_000, 250_000, 5_000_000]) {
        const c: ProjectionContribution = contribution('2026-09-05', amount);
        const after = computePlannedSavings(
          input({
            goals: goals.map((g) =>
              g.id === id
                ? { ...g, currentAmountMinor: g.currentAmountMinor + amount }
                : g,
            ),
            contributionsByGoalId: { [id]: [c] },
          }),
        );
        expect(after.totalMinor).toBeLessThanOrEqual(base.totalMinor);
      }
    }
  });

  it('G9 and G10: each line is within [0, effective], and the total is their sum', () => {
    const r = computePlannedSavings(
      input({
        goals,
        contributionsByGoalId: { b: [contribution('2026-09-01', 900_000)] },
      }),
    );
    for (const e of r.perGoal) {
      expect(e.plannedMinor).toBeGreaterThanOrEqual(0);
      expect(e.plannedMinor).toBeLessThanOrEqual(e.effectiveMonthlyTargetMinor);
    }
    expect(r.totalMinor).toBe(
      r.perGoal.reduce((s, e) => s + e.plannedMinor, 0),
    );
  });

  it('G11: changing an inactive goal’s amounts never changes PlannedSavings', () => {
    const base = computePlannedSavings(input({ goals }));
    const changed = computePlannedSavings(
      input({
        goals: goals.map((g) =>
          g.id === 'c'
            ? { ...g, monthlyTargetMinor: 1, targetAmountMinor: 5 }
            : g,
        ),
        contributionsByGoalId: { c: [contribution('2026-09-01', 7)] },
      }),
    );
    expect(changed.totalMinor).toBe(base.totalMinor);
  });
});
