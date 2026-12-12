// Which budgets the dashboard raises, and in what order (M5-F03).
//
// Pure. The widget lists only budgets that need attention: at_risk and
// exceeded (and V2's projected `over`). exceeded comes first, as the only
// status based on fact rather than projection
// (docs/domain/budget-forecasting.md#progress-mvp); within a band the
// furthest gone first, then by name so the order never shuffles.

import type { Minor } from '../money/parse';
import type { BudgetListItem, BudgetStatus } from '../types';

export type BudgetAlertStatus = Exclude<BudgetStatus, 'on_track'>;

export interface BudgetAlert {
  readonly budgetId: string;
  readonly categoryId: string;
  readonly categoryName: string;
  readonly status: BudgetAlertStatus;
  readonly spentMinor: Minor;
  readonly budgetMinor: Minor;
  /** spent − budget when over, else 0: never negative. */
  readonly overMinor: Minor;
}

const SEVERITY: Readonly<Record<BudgetAlertStatus, number>> = {
  exceeded: 0,
  over: 1,
  at_risk: 2,
};

const isAlert = (status: BudgetStatus): status is BudgetAlertStatus =>
  status !== 'on_track';

export function budgetAlerts(items: readonly BudgetListItem[]): BudgetAlert[] {
  const raised = items.flatMap((item) => {
    const { status, spentMinor, budgetMinor, remainingMinor } = item.progress;
    if (!isAlert(status)) return [];
    return [
      {
        alert: {
          budgetId: item.budget.id,
          categoryId: item.category.id,
          categoryName: item.category.name,
          status,
          spentMinor,
          budgetMinor,
          overMinor: remainingMinor < 0 ? -remainingMinor : 0,
        },
        // Compared, never shown: the share of the limit used. Cross-multiplied
        // so the order is decided on integers.
        spent: spentMinor,
        budget: budgetMinor,
      },
    ];
  });

  raised.sort((a, b) => {
    const band = SEVERITY[a.alert.status] - SEVERITY[b.alert.status];
    if (band !== 0) return band;
    // a.spent / a.budget vs b.spent / b.budget, as BigInt cross-products.
    const left = BigInt(a.spent) * BigInt(b.budget);
    const right = BigInt(b.spent) * BigInt(a.budget);
    if (left !== right) return left > right ? -1 : 1;
    const x = a.alert.categoryName.toLowerCase();
    const y = b.alert.categoryName.toLowerCase();
    return x < y ? -1 : x > y ? 1 : 0;
  });

  return raised.map(({ alert }) => alert);
}
