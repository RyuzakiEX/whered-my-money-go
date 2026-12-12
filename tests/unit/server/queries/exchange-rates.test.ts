import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * ratesFor (M9-B12, ADR-0008): reads the rates only when a figure needs
 * converting, and turns a failed read into "no rates" — the caller's
 * "figures unavailable" state — instead of an error page. The happy path runs
 * against the real database in the dashboard and budget integration tests.
 */

const rpc = vi.fn();
vi.mock('@/lib/server/supabase/server', () => ({
  createServerSupabaseClient: () => Promise.resolve({ rpc }),
}));

const { ratesFor } = await import('@/lib/server/queries/exchange-rates');

const php = [{ currency: 'PHP' as const }];
const usd = [{ currency: 'USD' as const }];
const latest = {
  rate_date: '2026-12-11',
  per_eur: { PHP: '69.2920000000', USD: '1.0820000000', JPY: '174.4200000000' },
};

const errorLog = vi.spyOn(console, 'error');
beforeEach(() => {
  rpc.mockReset();
  errorLog.mockReset();
  errorLog.mockImplementation(() => undefined);
});
afterAll(() => {
  errorLog.mockRestore();
});

describe('ratesFor', () => {
  it('makes no round trip when every item is in the target currency', async () => {
    expect(await ratesFor('PHP', php, [])).toBeNull();
    expect(rpc).not.toHaveBeenCalled();
  });

  it('reads the latest rates, as text, when an item needs converting', async () => {
    rpc.mockResolvedValue({ data: latest, error: null });
    expect(await ratesFor('PHP', php, usd)).toEqual({
      rateDate: '2026-12-11',
      perEur: latest.per_eur,
    });
    expect(rpc).toHaveBeenCalledWith('latest_exchange_rates');
  });

  it('is null when no complete set of rates is stored yet', async () => {
    rpc.mockResolvedValue({ data: null, error: null });
    expect(await ratesFor('PHP', usd)).toBeNull();
  });

  it.each([
    ['a database error', { data: null, error: { code: 'PGRST202' } }],
    // A rate as a JSON number already went through a float: refused.
    [
      'a rate that is not text',
      {
        data: { ...latest, per_eur: { ...latest.per_eur, USD: 1.082 } },
        error: null,
      },
    ],
  ])('turns %s into no rates, logged without an amount', async (_, result) => {
    rpc.mockResolvedValue(result);
    expect(await ratesFor('PHP', usd)).toBeNull();
    expect(errorLog).toHaveBeenCalledTimes(1);
    const line = String(errorLog.mock.calls[0]?.[0]);
    expect(JSON.parse(line)).toMatchObject({
      level: 'error',
      event: 'exchange_rates.read_failed',
    });
    expect(line).not.toMatch(/69\.29|1\.082|174\.42/);
  });

  it('turns a rejected request into no rates', async () => {
    rpc.mockRejectedValue(new Error('fetch failed'));
    expect(await ratesFor('PHP', usd)).toBeNull();
  });
});
