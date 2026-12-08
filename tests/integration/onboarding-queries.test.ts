import { randomUUID } from 'node:crypto';

import { afterAll, describe, expect, it, vi } from 'vitest';

/**
 * M4-F05: first-run progress against the real stack — each step flips when
 * its record exists, archived accounts still count, and a second user's
 * records never complete anyone else's steps.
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
const { getOnboardingProgress } =
  await import('@/lib/server/queries/onboarding');

const admin = createAdminClient();
const password = `pw-${randomUUID()}`;
const users: string[] = [];

async function createUser() {
  const email = `m4-f05-${randomUUID()}@example.test`;
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (error) throw error;
  users.push(data.user.id);
  return { id: data.user.id, email };
}

async function signInAs(email: string) {
  jar.clear();
  const client = await createServerSupabaseClient();
  const { error } = await client.auth.signInWithPassword({ email, password });
  if (error) throw error;
}

async function account(userId: string, archived = false) {
  const { data, error } = await admin
    .from('accounts')
    .insert({
      user_id: userId,
      name: `Acct ${randomUUID().slice(0, 8)}`,
      type: 'cash',
      currency: 'PHP',
      archived_at: archived ? new Date().toISOString() : null,
    })
    .select('id')
    .single();
  if (error) throw error;
  return data.id;
}

async function transaction(
  userId: string,
  accountId: string,
  type: 'income' | 'expense',
) {
  const { error } = await admin.from('transactions').insert({
    user_id: userId,
    account_id: accountId,
    type,
    amount_minor: 1_00,
    currency: 'PHP',
    occurred_on: '2026-01-15',
  });
  if (error) throw error;
}

afterAll(async () => {
  for (const id of users) await admin.auth.admin.deleteUser(id);
});

describe('getOnboardingProgress', () => {
  it('is null without a session', async () => {
    jar.clear();
    expect(await getOnboardingProgress()).toBeNull();
  });

  it('flips each step as its record appears', async () => {
    const user = await createUser();
    await signInAs(user.email);
    expect(await getOnboardingProgress()).toEqual({
      hasAccount: false,
      hasIncome: false,
      hasExpense: false,
    });

    const acct = await account(user.id);
    await transaction(user.id, acct, 'income');
    expect(await getOnboardingProgress()).toEqual({
      hasAccount: true,
      hasIncome: true,
      hasExpense: false,
    });

    await transaction(user.id, acct, 'expense');
    expect(await getOnboardingProgress()).toEqual({
      hasAccount: true,
      hasIncome: true,
      hasExpense: true,
    });
  });

  it('counts an archived account as the step done', async () => {
    const user = await createUser();
    await account(user.id, true);
    await signInAs(user.email);
    expect((await getOnboardingProgress())?.hasAccount).toBe(true);
  });

  it("never counts another user's records", async () => {
    const other = await createUser();
    const theirs = await account(other.id);
    await transaction(other.id, theirs, 'income');
    await transaction(other.id, theirs, 'expense');
    const me = await createUser();
    await signInAs(me.email);
    expect(await getOnboardingProgress()).toEqual({
      hasAccount: false,
      hasIncome: false,
      hasExpense: false,
    });
  });
});
