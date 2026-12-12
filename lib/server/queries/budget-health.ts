// The dashboard's budget health (M5-F03).
//
// MAY BE IMPORTED BY: app/ Server Components.
//
// An optional widget must not take the landing page down: listBudgets
// throws on an infrastructure failure, and the dashboard did not depend on
// the budgets table before M5. So every failure becomes a state the widget
// can show, and only the code is logged, never an amount.

import { budgetAlerts, type BudgetHealth } from '@/lib/core/budgets/alerts';
import { MixedCurrencyError } from '@/lib/core/money/arithmetic';
import { logger, newRequestId } from '@/lib/server/logger';

import { listBudgets } from './budgets';

export async function getBudgetHealth(): Promise<BudgetHealth> {
  let view;
  try {
    view = await listBudgets();
  } catch (error) {
    if (error instanceof MixedCurrencyError) return { kind: 'unavailable' };
    logger.error('dashboard.budget_health_failed', {
      requestId: newRequestId(),
      route: '/dashboard',
      errorMessage: 'budget health read failed',
    });
    return { kind: 'error' };
  }
  if (!view || view.items.length === 0) {
    return view && view.otherCurrency.length > 0
      ? { kind: 'other_currency' }
      : { kind: 'none' };
  }
  return { kind: 'budgets', alerts: budgetAlerts(view.items) };
}
