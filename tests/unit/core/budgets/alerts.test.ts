import { describe, expect, it } from 'vitest';

import { budgetAlerts } from '@/lib/core/budgets/alerts';
import { computeBudgetProgress } from '@/lib/core/budgets/progress';
import type { BudgetListItem } from '@/lib/core/types';

import { BUDGET_FIXTURE_SPEC_S11 } from './fixtures';

/**
 * M5-F03: which budgets the dashboard widget raises, and in what order.
 * Only at_risk and exceeded (and V2's over); exceeded first, as the one
 * status based on fact rather than projection; within a band, the furthest
 * gone first.
 */

function item(name: string, budgetMinor: number, spentMinor: number) {
  const progress = computeBudgetProgress({
    budgetMinor,
    spentToDateMinor: spentMinor,
    today: '2026-09-20',
    periodStart: '2026-09-01',
    periodEnd: '2026-09-30',
  });
  return {
    budget: {
      id: `b-${name}`,
      categoryId: `c-${name}`,
      amountMinor: budgetMinor,
      currency: 'PHP',
      period: 'monthly',
      periodStart: '2026-09-01',
      createdAt: '',
      updatedAt: '',
    },
    category: {
      id: `c-${name}`,
      name,
      color: '#000000',
      icon: 'tag',
      archivedAt: null,
    },
    progress,
  } satisfies BudgetListItem;
}

describe('budgetAlerts', () => {
  it("raises spec §11's two over-budget rows and leaves the on-track ones", () => {
    const items = BUDGET_FIXTURE_SPEC_S11.map((row) =>
      item(row.category, row.input.budgetMinor, row.input.spentToDateMinor),
    );
    const alerts = budgetAlerts(items);
    // Transportation is 120% used, Shopping 108%: the furthest gone first.
    expect(alerts.map((a) => a.categoryName)).toEqual([
      'Transportation',
      'Shopping',
    ]);
    expect(alerts.every((a) => a.status === 'exceeded')).toBe(true);
  });

  it('puts exceeded before at-risk, however close the at-risk one is', () => {
    const alerts = budgetAlerts([
      item('Food', 1_000_000, 990_000), // 99%: at_risk
      item('Fun', 100_000, 100_100), // just over: exceeded
      item('Rent', 1_000_000, 900_000), // exactly 90%: at_risk
    ]);
    expect(alerts.map((a) => [a.categoryName, a.status])).toEqual([
      ['Fun', 'exceeded'],
      ['Food', 'at_risk'],
      ['Rent', 'at_risk'],
    ]);
  });

  it('carries the overspend as integer minor units, zero when not over', () => {
    const [shopping, food] = budgetAlerts([
      item('Shopping', 500_000, 540_000),
      item('Food', 1_000_000, 950_000),
    ]);
    expect(shopping).toMatchObject({
      categoryId: 'c-Shopping',
      spentMinor: 540_000,
      budgetMinor: 500_000,
      overMinor: 40_000,
    });
    expect(food?.overMinor).toBe(0);
  });

  it('orders a tie by name, so the list never shuffles between renders', () => {
    const alerts = budgetAlerts([
      item('Zoo', 100_000, 120_000),
      item('apples', 100_000, 120_000),
    ]);
    expect(alerts.map((a) => a.categoryName)).toEqual(['apples', 'Zoo']);
  });

  it('breaks a case-only tie exactly, whatever order they arrive in', () => {
    const forward = budgetAlerts([
      item('food', 100_000, 120_000),
      item('Food', 100_000, 120_000),
    ]);
    const backward = budgetAlerts([
      item('Food', 100_000, 120_000),
      item('food', 100_000, 120_000),
    ]);
    expect(forward.map((a) => a.categoryName)).toEqual(['Food', 'food']);
    expect(backward.map((a) => a.categoryName)).toEqual(['Food', 'food']);
  });

  it('is empty when everything is on track, and for no budgets', () => {
    expect(budgetAlerts([item('Food', 1_000_000, 100_000)])).toEqual([]);
    expect(budgetAlerts([])).toEqual([]);
  });
});
