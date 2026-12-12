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

/** What the dashboard's budget-health widget shows (M5-F03). */
export type BudgetHealth =
  /** No budget this month. */
  | { readonly kind: 'none' }
  /** Budgets this month, but only in a currency other than the profile's. */
  | { readonly kind: 'other_currency' }
  /** Spend in another currency: no figures rather than wrong ones. */
  | { readonly kind: 'unavailable' }
  /** The budgets could not be read: the rest of the dashboard still renders. */
  | { readonly kind: 'error' }
  | { readonly kind: 'budgets'; readonly alerts: readonly BudgetAlert[] };

const SEVERITY: Readonly<Record<BudgetAlertStatus, number>> = {
  exceeded: 0,
  over: 1,
  at_risk: 2,
};

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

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
    // Case-insensitively, then exactly, then by id: never left to input order.
    return (
      compare(
        a.alert.categoryName.toLowerCase(),
        b.alert.categoryName.toLowerCase(),
      ) ||
      compare(a.alert.categoryName, b.alert.categoryName) ||
      compare(a.alert.budgetId, b.alert.budgetId)
    );
  });

  return raised.map(({ alert }) => alert);
}
