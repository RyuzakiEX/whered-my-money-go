import { afterEach, describe, expect, it, vi } from 'vitest';

import { MixedCurrencyError } from '@/lib/core/money/arithmetic';

/**
 * M7-F01: the hero card never takes the dashboard down, and never shows a
 * figure for a state that has none.
 */

const getSafeToSpend = vi.hoisted(() => vi.fn());
vi.mock('@/lib/server/queries/safe-to-spend', () => ({ getSafeToSpend }));

const { getDashboardSafeToSpend } =
  await import('@/lib/server/queries/safe-to-spend-overview');

afterEach(() => {
  vi.restoreAllMocks();
  getSafeToSpend.mockReset();
});

describe('getDashboardSafeToSpend', () => {
  it('passes the figure through', async () => {
    const result = { totalMinor: 2_350_000 };
    getSafeToSpend.mockResolvedValue({
      result,
      convertedAt: '2026-09-08',
      accounts: 'counted',
    });
    expect(await getDashboardSafeToSpend()).toEqual({
      kind: 'ready',
      result,
      convertedAt: '2026-09-08',
    });
  });

  // A ₱0 for either would read as "you have nothing".
  it.each([
    ['none', 'no_accounts'],
    ['all_excluded', 'all_excluded'],
  ])('gives no figure when the accounts are %s', async (accounts, kind) => {
    getSafeToSpend.mockResolvedValue({
      result: { totalMinor: 0 },
      convertedAt: null,
      accounts,
    });
    expect(await getDashboardSafeToSpend()).toEqual({ kind });
  });

  it('says a missing rate is the reason, without logging an error', async () => {
    const stderr = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    getSafeToSpend.mockRejectedValue(new MixedCurrencyError('PHP', 'USD', 'x'));
    expect(await getDashboardSafeToSpend()).toEqual({ kind: 'unavailable' });
    expect(stderr).not.toHaveBeenCalled();
  });

  it.each([['a failed read'], ['no profile']])(
    'turns %s into the error state, logging only the event',
    async (why) => {
      const stderr = vi
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      if (why === 'no profile') getSafeToSpend.mockResolvedValue(null);
      else getSafeToSpend.mockRejectedValue(new Error('failed: 500 ₱42,000'));
      expect(await getDashboardSafeToSpend()).toEqual({ kind: 'error' });
      const logged = stderr.mock.calls
        .map((call) => String(call[0]))
        .join('\n');
      expect(logged).toContain('dashboard.safe_to_spend_failed');
      expect(logged).not.toContain('42,000');
    },
  );
});
