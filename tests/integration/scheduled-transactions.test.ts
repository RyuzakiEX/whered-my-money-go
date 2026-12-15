import { randomUUID } from 'node:crypto';

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { addDays } from '@/lib/core/dates/calendar-date';
import { todayIn } from '@/lib/utils/today';

/**
 * M7-B03: a future-dated transaction is SCHEDULED. It is on exactly one side
 * of Safe to Spend — upcoming until its day, in the balance from then on —
 * and in no figure about what has happened. And a change to an account's
 * exclusion flag, which moves the headline with no transaction to explain
 * it, leaves a record.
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

const updateTag = vi.fn();
vi.mock('next/cache', () => ({ updateTag }));

const { createAdminClient } = await import('@/lib/server/supabase/admin');
const { createServerSupabaseClient } =
  await import('@/lib/server/supabase/server');
const { createAccount, updateAccount } =
  await import('@/lib/server/actions/accounts');
const { createTransaction } = await import('@/lib/server/actions/transactions');
const { getAccount } = await import('@/lib/server/queries/accounts');
const { getDashboardSummary } = await import('@/lib/server/queries/dashboard');
const { tags } = await import('@/lib/server/cache/tags');

const admin = createAdminClient();
const password = `pw-${randomUUID()}`;
const users: string[] = [];
let userId: string;

const today = todayIn('Asia/Manila');
const tomorrow = addDays(today, 1);

beforeEach(async () => {
  const email = `m7-b03-${randomUUID()}@example.test`;
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (error) throw error;
  userId = data.user.id;
  users.push(userId);
  jar.clear();
  const client = await createServerSupabaseClient();
  const signedIn = await client.auth.signInWithPassword({ email, password });
  if (signedIn.error) throw signedIn.error;
  updateTag.mockClear();
});

afterAll(async () => {
  for (const id of users) {
    const { error } = await admin.auth.admin.deleteUser(id);
    if (error) throw error;
  }
});

async function account(
  fields: { type?: string; excludeFromSafeToSpend?: boolean } = {},
): Promise<string> {
  const result = await createAccount({
    name: 'Wallet',
    type: 'cash',
    openingBalance: '1,000',
    ...fields,
  });
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.data.id;
}

async function expense(accountId: string, occurredOn: string) {
  const result = await createTransaction({
    type: 'expense',
    accountId,
    categoryId: null,
    amount: '250',
    currency: 'PHP',
    occurredOn,
    description: 'Internet',
  });
  if (!result.ok) throw new Error(JSON.stringify(result.error));
}

/**
 * What is upcoming from `asOf` through tomorrow. The period end is passed in:
 * on the last day of a month, tomorrow is past the real horizon.
 */
async function upcoming(asOf: string) {
  const client = await createServerSupabaseClient();
  const { data, error } = await client.rpc('safe_to_spend_schedule', {
    p_today: asOf,
    p_period_start: `${asOf.slice(0, 7)}-01`,
    p_period_end: tomorrow,
  });
  if (error) throw error;
  return (data as { scheduled: { description: string }[] }).scheduled.map(
    (s) => s.description,
  );
}

async function figures(accountId: string) {
  return {
    balance: (await getAccount(accountId))?.balanceMinor,
    spent: (await getDashboardSummary())?.current.expensesMinor,
    upcoming: await upcoming(today),
  };
}

describe('a future-dated transaction', () => {
  it('dated tomorrow: not in the balance or this month’s expenses, but upcoming', async () => {
    const id = await account();
    await expense(id, tomorrow);
    expect(await figures(id)).toEqual({
      balance: 100_000,
      spent: 0,
      upcoming: ['Internet'],
    });
  });

  it('dated today: in both, and no longer upcoming', async () => {
    const id = await account();
    await expense(id, today);
    expect(await figures(id)).toEqual({
      balance: 75_000,
      spent: 25_000,
      upcoming: [],
    });
  });
});

describe('leaving an account out of Safe to Spend', () => {
  it.each([
    ['savings', true],
    ['cash', false],
    ['bank', false],
    ['ewallet', false],
    ['credit_card', false],
    ['other', false],
  ])('a new %s account defaults to %s', async (type, excluded) => {
    const id = await account({ type });
    expect((await getAccount(id))?.excludeFromSafeToSpend).toBe(excluded);
  });

  it('is a suggestion: a savings account can be opted in', async () => {
    const id = await account({
      type: 'savings',
      excludeFromSafeToSpend: false,
    });
    expect((await getAccount(id))?.excludeFromSafeToSpend).toBe(false);
  });

  it('toggling it records the change and refreshes what it moves', async () => {
    const id = await account();
    updateTag.mockClear();
    const edit = {
      id,
      name: 'Wallet',
      type: 'cash',
      openingBalance: '1,000',
      excludeFromSafeToSpend: true,
    };
    expect((await updateAccount(edit)).ok).toBe(true);
    expect(updateTag.mock.calls.map(([tag]) => tag as string).sort()).toEqual(
      [
        tags.accounts(userId),
        tags.dashboard(userId),
        tags.sts(userId),
        tags.timeline(userId),
      ].sort(),
    );

    // A rename afterwards is not a change of the flag.
    expect((await updateAccount({ ...edit, name: 'Purse' })).ok).toBe(true);
    const client = await createServerSupabaseClient();
    const { data, error } = await client
      .from('audit_log')
      .select('user_id, actor_id, action, entity_id, metadata');
    expect(error).toBeNull();
    expect(data).toEqual([
      {
        user_id: userId,
        actor_id: userId,
        action: 'account.exclusion_changed',
        entity_id: id,
        metadata: { excluded_from_safe_to_spend: true },
      },
    ]);
  });
});
