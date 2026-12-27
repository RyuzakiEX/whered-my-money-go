import './next-runtime';

import { randomUUID } from 'node:crypto';

import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

/**
 * M9-B13: "Try the demo" against the local stack. One action signs the
 * visitor in as their own temporary user and fills it, or leaves nothing.
 */

const jar = new Map<string, string>();
vi.mock('next/headers', () => ({
  cookies: () =>
    Promise.resolve({
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      set: (name: string, value: string) => {
        if (value === '') jar.delete(name);
        else jar.set(name, value);
      },
    }),
}));
class Redirected extends Error {
  constructor(readonly to: string) {
    super(`redirect ${to}`);
  }
}
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Redirected(to);
  },
}));

const { createAdminClient } = await import('@/lib/server/supabase/admin');
const { createServerSupabaseClient } =
  await import('@/lib/server/supabase/server');
const { endDemo, startDemo } = await import('@/lib/server/actions/demo');
const { updatePassword } = await import('@/lib/server/actions/auth');
const { getProfile } = await import('@/lib/server/queries/profile');
const { getDashboardSafeToSpend } =
  await import('@/lib/server/queries/safe-to-spend-overview');

const admin = createAdminClient();
const users = new Set<string>();

async function redirectOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (e) {
    if (e instanceof Redirected) return e.to;
    throw e;
  }
  throw new Error('expected a redirect');
}

async function sessionUser() {
  const client = await createServerSupabaseClient();
  const { data } = await client.auth.getUser();
  if (data.user) users.add(data.user.id);
  return data.user;
}

const logged: string[] = [];
beforeEach(() => {
  jar.clear();
  logged.length = 0;
  for (const method of ['log', 'warn', 'error'] as const) {
    vi.spyOn(console, method).mockImplementation((line: string) => {
      logged.push(line);
    });
  }
});
afterEach(() => {
  vi.restoreAllMocks();
});
afterAll(async () => {
  for (const id of users) await admin.auth.admin.deleteUser(id);
});

describe('startDemo', () => {
  it('signs the visitor in to a filled demo of their own', async () => {
    expect(await redirectOf(() => startDemo())).toBe('/dashboard');
    const user = await sessionUser();
    expect(user?.is_anonymous).toBe(true);
    expect(await getProfile()).toMatchObject({ isDemo: true, email: '' });

    const client = await createServerSupabaseClient();
    const { count } = await client
      .from('transactions')
      .select('id', { count: 'exact', head: true });
    expect(count).toBeGreaterThan(250);

    const sts = await getDashboardSafeToSpend();
    if (sts.kind !== 'ready') throw new Error(`no figure: ${sts.kind}`);
    expect(sts.result.status).toBe('green');
    expect(logged.join('\n')).toContain('auth.demo_started');
  });

  it('gives a second visitor a different one', async () => {
    await redirectOf(() => startDemo());
    const first = await sessionUser();
    jar.clear();
    await redirectOf(() => startDemo());
    const second = await sessionUser();
    expect(second?.id).not.toBe(first?.id);
  });

  it('never replaces or fills an existing session', async () => {
    const email = `m9-b13-${randomUUID()}@example.test`;
    const password = `pw-${randomUUID()}`;
    const { data, error } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    });
    if (error) throw error;
    users.add(data.user.id);
    const client = await createServerSupabaseClient();
    await client.auth.signInWithPassword({ email, password });

    expect(await redirectOf(() => startDemo())).toBe('/dashboard');
    expect((await sessionUser())?.id).toBe(data.user.id);
    expect(await getProfile()).toMatchObject({ isDemo: false });
    const { count } = await admin
      .from('accounts')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', data.user.id);
    expect(count).toBe(0);
  });
});

describe('a demo session', () => {
  it('cannot set a password', async () => {
    await redirectOf(() => startDemo());
    await sessionUser();
    const password = `Pw-${randomUUID()}`;
    expect(
      await updatePassword({ password, confirmPassword: password }),
    ).toMatchObject({
      ok: false,
      // Ours, not Auth's own refusal.
      error: { kind: 'unauthenticated' },
    });
  });

  it('cannot be made permanent by calling Auth directly', async () => {
    await redirectOf(() => startDemo());
    const demo = await sessionUser();
    const client = await createServerSupabaseClient();
    const { error } = await client.auth.updateUser({
      email: `kept-${randomUUID()}@example.test`,
    });
    expect(error).not.toBeNull();
    const after = await admin.auth.admin.getUserById(demo!.id);
    expect(after.data.user).toMatchObject({ is_anonymous: true, email: '' });
  });

  it('ends at sign-up, signed out', async () => {
    await redirectOf(() => startDemo());
    await sessionUser();
    expect(await redirectOf(() => endDemo())).toBe('/signup');
    expect(await sessionUser()).toBeNull();
  });
});
