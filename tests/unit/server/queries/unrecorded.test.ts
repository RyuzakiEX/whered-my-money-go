import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * M8-F06: bills not recorded yet are a list beside the forecast, so failing to
 * read them is told apart from there being none, and never takes it down.
 */

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/lib/server/supabase/server', () => ({
  createServerSupabaseClient: () => Promise.resolve({ rpc }),
}));
vi.mock('@/lib/server/queries/profile', () => ({
  getProfile: () =>
    Promise.resolve({ currency: 'PHP', timezone: 'Asia/Manila' }),
}));

const { getUnrecorded } = await import('@/lib/server/queries/timeline');

afterEach(() => {
  vi.restoreAllMocks();
  rpc.mockReset();
});

describe('getUnrecorded', () => {
  it('is empty when nothing is due', async () => {
    rpc.mockResolvedValue({
      data: { scheduled: [], complete_through: null, rules: [], payments: [] },
      error: null,
    });
    expect(await getUnrecorded()).toEqual([]);
  });

  it.each([
    ['an error', () => Promise.resolve({ data: null, error: { code: '57' } })],
    ['a lost connection', () => Promise.reject(new Error('₱42,000'))],
    ['a shape it does not know', () => Promise.resolve({ data: {} })],
  ])('is null, not empty, after %s, logging only the event', async (_, run) => {
    const stderr = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    rpc.mockImplementation(run);
    expect(await getUnrecorded()).toBeNull();
    const logged = stderr.mock.calls.map((c) => String(c[0])).join('\n');
    expect(logged).toContain('timeline.unrecorded_failed');
    expect(logged).not.toContain('42,000');
  });
});
