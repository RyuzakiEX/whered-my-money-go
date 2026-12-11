import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { budgetPeriodOf } from '@/lib/core/budgets/period';
import { todayIn } from '@/lib/utils/today';

/**
 * A profile timezone the database accepts but this runtime's ICU does not.
 * profiles_timezone_known admits every name in pg_timezone_names, and that
 * list includes `Factory`, which Node 22's ICU throws on. A signed-in user can
 * write it with a direct PATCH. Every page that works out the user's today
 * used to throw on it, so the whole app, Settings included, showed an error.
 * Now it reads as the column default, the same fallback the
 * profiles_timezone_known migration applied to unusable rows.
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

const { createAdminClient } = await import('@/lib/server/supabase/admin');
const { createServerSupabaseClient } =
  await import('@/lib/server/supabase/server');
const { getProfile } = await import('@/lib/server/queries/profile');
const { listBudgets } = await import('@/lib/server/queries/budgets');
const { getDashboardSummary } = await import('@/lib/server/queries/dashboard');

const admin = createAdminClient();
const password = `pw-${randomUUID()}`;
let userId = '';

beforeAll(async () => {
  const email = `unknown-tz-${randomUUID()}@example.test`;
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (error) throw error;
  userId = data.user.id;

  // The database accepts it, which is the gap this test is about.
  const { error: updateError } = await admin
    .from('profiles')
    .update({ timezone: 'Factory' })
    .eq('id', userId);
  if (updateError) throw updateError;
  expect(() => todayIn('Factory')).toThrow(RangeError);

  jar.clear();
  const client = await createServerSupabaseClient();
  const signIn = await client.auth.signInWithPassword({ email, password });
  if (signIn.error) throw signIn.error;
});

afterAll(async () => {
  if (userId) await admin.auth.admin.deleteUser(userId);
});

describe('a timezone ICU does not know', () => {
  it('reads as the default zone in the profile', async () => {
    expect((await getProfile())?.timezone).toBe('Asia/Manila');
  });

  it('still lists budgets, for the default zone’s month', async () => {
    const view = await listBudgets();
    expect(view?.today).toBe(todayIn('Asia/Manila'));
    expect(view?.periodStart).toBe(
      budgetPeriodOf(todayIn('Asia/Manila')).periodStart,
    );
  });

  it('still builds the dashboard', async () => {
    expect(await getDashboardSummary()).not.toBeNull();
  });
});
