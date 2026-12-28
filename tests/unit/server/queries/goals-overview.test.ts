import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * M6-F03: the dashboard's goals never take the page down. A failing read
 * becomes `{ kind: 'error' }`, and the log names the event, never an amount.
 */

const listGoals = vi.hoisted(() => vi.fn());
vi.mock('@/lib/server/queries/goals', () => ({ listGoals }));

const { getDashboardGoals } =
  await import('@/lib/server/queries/goals-overview');

afterEach(() => {
  vi.restoreAllMocks();
  listGoals.mockReset();
});

describe('getDashboardGoals', () => {
  it('passes the goals through', async () => {
    const items = [{ goal: { id: 'g' } }];
    listGoals.mockResolvedValue({
      today: '2026-12-14',
      currency: 'PHP',
      items,
    });
    expect(await getDashboardGoals()).toEqual({ kind: 'goals', items });
  });

  it('reads no view (no profile) as no goals', async () => {
    listGoals.mockResolvedValue(null);
    expect(await getDashboardGoals()).toEqual({ kind: 'goals', items: [] });
  });

  it('turns a failure into the error state, logging only the event', async () => {
    const stderr = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    listGoals.mockRejectedValue(new Error('goals read failed: 500 ₱42,000'));
    expect(await getDashboardGoals()).toEqual({ kind: 'error' });
    const logged = stderr.mock.calls.map((call) => String(call[0])).join('\n');
    expect(logged).toContain('dashboard.goals_failed');
    expect(logged).not.toContain('42,000');
    // Not a bare '500': the log's random request id can contain one.
    expect(logged).not.toContain('failed: 500');
  });
});
