import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Log out must end this browser's session even when Auth cannot be reached. */

const jar = new Map<string, string>();
vi.mock('next/headers', () => ({
  cookies: () =>
    Promise.resolve({
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      delete: (name: string) => jar.delete(name),
    }),
}));

const { endSession, sessionCookieOptions } =
  await import('@/lib/server/supabase/session-cookies');

type Client = Parameters<typeof endSession>[0];
const clientWhose = (signOut: () => Promise<unknown>) =>
  ({ auth: { signOut } }) as unknown as Client;

beforeEach(() => {
  jar.clear();
  jar.set('sb-abc-auth-token.0', 'x');
  jar.set('sb-abc-auth-token.1', 'y');
  jar.set('sb-abc-auth-token-code-verifier', 'z');
  jar.set('theme', 'dark');
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe('endSession', () => {
  it.each([
    [
      'Auth is down',
      () => Promise.resolve({ error: { code: 'unexpected_failure' } }),
      'unexpected_failure',
    ],
    ['the call throws', () => Promise.reject(new Error('offline')), 'thrown'],
    ['it succeeds', () => Promise.resolve({ error: null }), null],
  ])('removes the session cookies when %s', async (_, signOut, errorCode) => {
    expect(await endSession(clientWhose(signOut))).toEqual({ errorCode });
    expect([...jar.keys()]).toEqual(['theme']);
  });
});

describe('sessionCookieOptions', () => {
  it('hides the session from scripts, and needs HTTPS on Vercel', () => {
    vi.stubEnv('VERCEL', '');
    expect(sessionCookieOptions()).toMatchObject({
      httpOnly: true,
      secure: false,
    });
    vi.stubEnv('VERCEL', '1');
    expect(sessionCookieOptions().secure).toBe(true);
  });
});
