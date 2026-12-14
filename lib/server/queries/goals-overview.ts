// The dashboard's goals (M6-F03).
//
// MAY BE IMPORTED BY: app/ Server Components.
//
// An optional widget must not take the landing page down, as budget health
// does not (budget-health.ts): listGoals throws on an infrastructure failure
// or a goal it cannot project, so every failure becomes a state the widget
// can show, and only the event is logged, never an amount.

import type { DashboardGoals } from '@/lib/core/types';
import { logger, newRequestId } from '@/lib/server/logger';

import { listGoals } from './goals';

export type { DashboardGoals };

export async function getDashboardGoals(): Promise<DashboardGoals> {
  try {
    const view = await listGoals();
    return { kind: 'goals', items: view?.items ?? [] };
  } catch {
    logger.error('dashboard.goals_failed', {
      requestId: newRequestId(),
      route: '/dashboard',
      errorMessage: 'goals read failed',
    });
    return { kind: 'error' };
  }
}
