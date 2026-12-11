import type { BudgetProgressInput } from '@/lib/core/budgets/progress';
import type { BudgetStatus } from '@/lib/core/types';

/**
 * Canonical budget fixtures (docs/domain/budget-forecasting.md#canonical-unit-test-fixtures).
 * These are the ones progress can assert; the forecast-only ones (day-2
 * grocery, history, blend weight, refund) arrive with V2's forecastBudget.
 */

interface SpecRow {
  readonly category: string;
  readonly input: BudgetProgressInput;
  readonly expected: {
    readonly remainingMinor: number;
    readonly percentUsed: number;
    readonly status: BudgetStatus;
  };
}

const september20 = {
  today: '2026-09-20',
  periodStart: '2026-09-01',
  periodEnd: '2026-09-30',
} as const;

/**
 * Spec §11's four rows at 2026-09-20 (daysElapsed 20 of 30). Two of four are
 * over budget: over-budget is the normal case, not an edge case.
 */
export const BUDGET_FIXTURE_SPEC_S11: readonly SpecRow[] = [
  {
    category: 'Food',
    input: {
      ...september20,
      budgetMinor: 1_000_000,
      spentToDateMinor: 720_000,
    },
    expected: { remainingMinor: 280_000, percentUsed: 72, status: 'on_track' },
  },
  {
    category: 'Transportation',
    input: { ...september20, budgetMinor: 400_000, spentToDateMinor: 480_000 },
    expected: { remainingMinor: -80_000, percentUsed: 120, status: 'exceeded' },
  },
  {
    category: 'Entertainment',
    input: { ...september20, budgetMinor: 300_000, spentToDateMinor: 210_000 },
    expected: { remainingMinor: 90_000, percentUsed: 70, status: 'on_track' },
  },
  {
    category: 'Shopping',
    input: { ...september20, budgetMinor: 500_000, spentToDateMinor: 540_000 },
    expected: { remainingMinor: -40_000, percentUsed: 108, status: 'exceeded' },
  },
];

const september = {
  today: '2026-09-20',
  periodStart: '2026-09-01',
  periodEnd: '2026-09-30',
  budgetMinor: 1_000_000,
} as const;

/** A 28-day period: never a hardcoded 30. */
export const BUDGET_FIXTURE_FEBRUARY: BudgetProgressInput = {
  today: '2026-02-14',
  periodStart: '2026-02-01',
  periodEnd: '2026-02-28',
  budgetMinor: 1_000_000,
  spentToDateMinor: 250_000,
};

/** A 29-day period. */
export const BUDGET_FIXTURE_LEAP_FEBRUARY: BudgetProgressInput = {
  today: '2028-02-14',
  periodStart: '2028-02-01',
  periodEnd: '2028-02-29',
  budgetMinor: 1_000_000,
  spentToDateMinor: 250_000,
};

/** Nothing spent yet. */
export const BUDGET_FIXTURE_ZERO_SPEND: BudgetProgressInput = {
  ...september,
  spentToDateMinor: 0,
};

/** Spent exactly 90%: the MVP's at-risk threshold, inclusive. */
export const BUDGET_FIXTURE_AT_RISK_BOUNDARY: BudgetProgressInput = {
  ...september,
  spentToDateMinor: 900_000,
};

/** One centavo past the limit: fact outranks every other band. */
export const BUDGET_FIXTURE_EXCEEDED_DOMINANCE: BudgetProgressInput = {
  ...september,
  spentToDateMinor: 1_000_001,
};

/** A zero budget: percent used is undefined. */
export const BUDGET_FIXTURE_ZERO_BUDGET: BudgetProgressInput = {
  ...september,
  budgetMinor: 0,
  spentToDateMinor: 0,
};
