import { afterEach, describe, expect, it, vi } from 'vitest';

import { MixedCurrencyError } from '@/lib/core/money/arithmetic';

/**
 * M8-F05: the widget never takes the dashboard down, and never calls a state
 * with no forecast "nothing to pay".
 */

const getTimeline = vi.hoisted(() => vi.fn());
vi.mock('@/lib/server/queries/timeline', () => ({ getTimeline }));

const { getDashboardUpcoming } =
  await import('@/lib/server/queries/upcoming-overview');

afterEach(() => {
  vi.restoreAllMocks();
  getTimeline.mockReset();
});

describe('getDashboardUpcoming', () => {
  it('passes the 30-day forecast through', async () => {
    const result = { days: [] };
    getTimeline.mockResolvedValue({
      result,
      recordable: {},
      convertedAt: '2026-09-08',
      accounts: 'counted',
    });
    expect(await getDashboardUpcoming()).toEqual({
      kind: 'ready',
      result,
      recordable: {},
      convertedAt: '2026-09-08',
    });
    // The timeline page's default: the two must show the same bills.
    expect(getTimeline).toHaveBeenCalledExactlyOnceWith(30);
  });

  it.each([
    ['none', 'no_accounts'],
    ['all_excluded', 'all_excluded'],
  ])('gives no figure when the accounts are %s', async (accounts, kind) => {
    getTimeline.mockResolvedValue({
      result: { days: [] },
      convertedAt: null,
      accounts,
    });
    expect(await getDashboardUpcoming()).toEqual({ kind });
  });

  it('says a missing rate is the reason, without logging an error', async () => {
    const stderr = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    getTimeline.mockRejectedValue(new MixedCurrencyError('PHP', 'USD', 'x'));
    expect(await getDashboardUpcoming()).toEqual({ kind: 'unavailable' });
    expect(stderr).not.toHaveBeenCalled();
  });

  it.each([['a failed read'], ['no profile']])(
    'turns %s into the error state, logging only the event',
    async (why) => {
      const stderr = vi
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      if (why === 'no profile') getTimeline.mockResolvedValue(null);
      else getTimeline.mockRejectedValue(new Error('failed: 500 ₱42,000'));
      expect(await getDashboardUpcoming()).toEqual({ kind: 'error' });
      const logged = stderr.mock.calls
        .map((call) => String(call[0]))
        .join('\n');
      expect(logged).toContain('dashboard.upcoming_failed');
      expect(logged).not.toContain('42,000');
    },
  );
});
