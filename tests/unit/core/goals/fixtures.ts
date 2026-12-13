/**
 * The canonical goal fixtures of docs/domain/goal-projection.md#canonical-unit-test-fixture.
 * The spec's own worked examples: none may be adjusted to fit an
 * implementation. Dates are `YYYY-MM-DD` strings, the form lib/core uses.
 */

import type { ProjectionContribution, ProjectionGoal } from '@/lib/core/goals';

export function goal(overrides: Partial<ProjectionGoal> = {}): ProjectionGoal {
  return {
    id: 'goal-1',
    name: 'Goal',
    targetAmountMinor: 10_000_000,
    currentAmountMinor: 0,
    currency: 'PHP',
    targetDate: null,
    monthlyTargetMinor: null,
    status: 'active',
    ...overrides,
  };
}

let nextId = 0;

export function contribution(
  occurredOn: string,
  amountMinor: number,
  overrides: Partial<ProjectionContribution> = {},
): ProjectionContribution {
  nextId += 1;
  return {
    id: `c${String(nextId)}`,
    amountMinor,
    currency: 'PHP',
    occurredOn,
    ...overrides,
  };
}

/** Spec §18: ₱50,000 of ₱100,000 at ₱6,250/month — "8 months". */
export const GOAL_FIXTURE_WHATIF_EMERGENCY_FUND = {
  today: '2026-09-09',
  goal: goal({
    id: 'goal-emergency',
    name: 'Emergency Fund',
    targetAmountMinor: 10_000_000,
    currentAmountMinor: 5_000_000,
  }),
  contributions: [
    {
      id: 'c1',
      amountMinor: 625_000,
      currency: 'PHP',
      occurredOn: '2026-06-15',
    },
    {
      id: 'c2',
      amountMinor: 625_000,
      currency: 'PHP',
      occurredOn: '2026-07-15',
    },
    {
      id: 'c3',
      amountMinor: 625_000,
      currency: 'PHP',
      occurredOn: '2026-08-15',
    },
  ],
} as const satisfies {
  today: string;
  goal: ProjectionGoal;
  contributions: readonly ProjectionContribution[];
};

/** Spec §13/§14: Japan Trip, ₱42,000 of ₱120,000 at ₱6,000/month. */
export const GOAL_FIXTURE_IMPACT_JAPAN_TRIP = {
  today: '2026-09-09',
  goal: goal({
    id: 'goal-japan',
    name: 'Japan Trip',
    targetAmountMinor: 12_000_000,
    currentAmountMinor: 4_200_000,
  }),
  contributions: [
    {
      id: 'j1',
      amountMinor: 600_000,
      currency: 'PHP',
      occurredOn: '2026-06-10',
    },
    {
      id: 'j2',
      amountMinor: 600_000,
      currency: 'PHP',
      occurredOn: '2026-07-10',
    },
    {
      id: 'j3',
      amountMinor: 600_000,
      currency: 'PHP',
      occurredOn: '2026-08-10',
    },
  ],
} as const satisfies {
  today: string;
  goal: ProjectionGoal;
  contributions: readonly ProjectionContribution[];
};
