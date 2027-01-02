// The dashboard's upcoming expenses (M8-F05).
//
// MAY BE IMPORTED BY: app/ Server Components.
//
// The timeline at its default horizon, so the widget and the page it links to
// show the same bills and the same shortfall. One widget must not take the
// landing page down, as for the card above it (safe-to-spend-overview.ts):
// every failure becomes a state, and only the event is logged.

import { MixedCurrencyError } from '@/lib/core/money/arithmetic';
import type { DashboardUpcoming } from '@/lib/core/timeline';
import { logger, newRequestId } from '@/lib/server/logger';
import { DEFAULT_HORIZON } from '@/lib/validation/timeline-params';

import { getTimeline } from './timeline';

export async function getDashboardUpcoming(): Promise<DashboardUpcoming> {
  try {
    const view = await getTimeline(DEFAULT_HORIZON);
    switch (view?.accounts) {
      case 'counted':
        return {
          kind: 'ready',
          result: view.result,
          recordable: view.recordable,
          convertedAt: view.convertedAt,
        };
      case 'all_excluded':
        return { kind: 'all_excluded' };
      case 'none':
        return { kind: 'no_accounts' };
      case undefined:
        // The page already found a profile, so its loss here is a failure.
        throw new Error('no session or profile');
    }
  } catch (error) {
    if (error instanceof MixedCurrencyError) return { kind: 'unavailable' };
    logger.error('dashboard.upcoming_failed', {
      requestId: newRequestId(),
      route: '/dashboard',
      errorMessage: 'upcoming expenses read failed',
    });
    return { kind: 'error' };
  }
}
