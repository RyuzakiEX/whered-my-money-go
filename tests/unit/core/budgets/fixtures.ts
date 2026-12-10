import type { BudgetProgressInput } from '@/lib/core/budgets/progress';
import type { BudgetStatus } from '@/lib/core/types';

/**
 * Canonical budget fixtures (docs/domain/budget-forecasting.md#canonical-unit-test-fixtures).
 * The forecast fixtures arrive with V2; these are the MVP's.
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
