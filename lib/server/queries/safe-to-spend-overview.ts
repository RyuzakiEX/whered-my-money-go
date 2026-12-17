// The dashboard's Safe to Spend card (M7-F01).
//
// MAY BE IMPORTED BY: app/ Server Components.
//
// One card must not take the landing page down, as for budget health and the
// goals: every failure becomes a state the card can show, and only the event
// is logged, never an amount. A missing exchange rate is its own state, since
// the user can act on it.

import { MixedCurrencyError } from '@/lib/core/money/arithmetic';
import type { DashboardSafeToSpend } from '@/lib/core/safe-to-spend';
import { logger, newRequestId } from '@/lib/server/logger';

import { getSafeToSpend } from './safe-to-spend';

export async function getDashboardSafeToSpend(): Promise<DashboardSafeToSpend> {
  try {
    const view = await getSafeToSpend();
    switch (view?.accounts) {
      case 'counted':
        return {
          kind: 'ready',
          result: view.result,
          convertedAt: view.convertedAt,
        };
      case 'all_excluded':
        return { kind: 'all_excluded' };
      case 'none':
        return { kind: 'no_accounts' };
      case undefined: // no session or profile: logged below
    }
  } catch (error) {
    if (error instanceof MixedCurrencyError) return { kind: 'unavailable' };
  }
  logger.error('dashboard.safe_to_spend_failed', {
    requestId: newRequestId(),
    route: '/dashboard',
    errorMessage: 'safe to spend read failed',
  });
  return { kind: 'error' };
}
