import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * M9-B13: when the demo cannot start, the visitor is told so and is left
 * signed out, never inside an empty demo.
 */

const auth = vi.hoisted(() => ({
  getClaims: vi.fn(),
  signInAnonymously: vi.fn(),
  signOut: vi.fn(),
}));
const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/lib/server/supabase/server', () => ({
  createServerSupabaseClient: () => Promise.resolve({ auth, rpc }),
}));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));

const { startDemo } = await import('@/lib/server/actions/demo');

beforeEach(() => {
  for (const method of ['log', 'warn', 'error'] as const) {
    vi.spyOn(console, method).mockImplementation(() => undefined);
  }
  auth.getClaims.mockResolvedValue({ data: null });
  auth.signInAnonymously.mockResolvedValue({
    data: { user: { id: 'u' } },
    error: null,
  });
  auth.signOut.mockResolvedValue({ error: null });
  rpc.mockResolvedValue({ error: null });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('startDemo', () => {
  it('goes to the dashboard once the demo is filled', async () => {
    await expect(startDemo()).rejects.toThrow('redirect /dashboard');
    expect(auth.signOut).not.toHaveBeenCalled();
  });

  it('signs out of a demo that could not be filled', async () => {
    rpc.mockResolvedValue({ error: { code: '57014' } });
    expect(await startDemo()).toMatchObject({
      ok: false,
      error: { kind: 'unexpected' },
    });
    // `local`: the default scope keeps the session when Auth is failing.
    expect(auth.signOut).toHaveBeenCalledExactlyOnceWith({ scope: 'local' });
  });

  // Full (the database's cap, a 500 from Auth), switched off, or rate limited.
  it.each([
    { status: 500, code: 'unexpected_failure' },
    { status: 422, code: 'anonymous_provider_disabled' },
    { status: 429, code: 'over_request_rate_limit' },
  ])('offers an account instead when Auth answers $code', async (error) => {
    auth.signInAnonymously.mockResolvedValue({ data: { user: null }, error });
    expect(await startDemo()).toMatchObject({
      ok: false,
      error: {
        kind: 'auth_failed',
        message: expect.stringContaining('create an account') as string,
      },
    });
    expect(rpc).not.toHaveBeenCalled();
  });
});
