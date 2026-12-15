import { randomUUID } from 'node:crypto';

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { endOfMonth } from '@/lib/core/dates/calendar-date';
import type { ActionResult } from '@/lib/server/result';
import { todayIn } from '@/lib/utils/today';

/**
 * M7-B05: Safe to Spend moves when the user changes something, by exactly
 * what they changed, and whatever moves it invalidates its tag. A mutation
 * that moved the figure and left the tag alone would serve a stale headline
 * as soon as reads are cached across requests (M9-B08).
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
const accounts = await import('@/lib/server/actions/accounts');
const budgets = await import('@/lib/server/actions/budgets');
const goals = await import('@/lib/server/actions/goals');
const transactions = await import('@/lib/server/actions/transactions');
const { getSafeToSpend } = await import('@/lib/server/queries/safe-to-spend');
const { tags } = await import('@/lib/server/cache/tags');

const admin = createAdminClient();
const password = `pw-${randomUUID()}`;
const users: string[] = [];
const today = todayIn('Asia/Manila');

let userId: string;
let wallet: string;
let fund: string;

function value<T>(result: ActionResult<T>): T {
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.data;
}

async function figure(): Promise<number> {
  const view = await getSafeToSpend();
  if (!view) throw new Error('no view');
  return view.result.totalMinor;
}

/** What `mutate` did to the figure, and whether it invalidated its tag. */
async function effect(mutate: () => Promise<unknown>) {
  const before = await figure();
  updateTag.mockClear();
  await mutate();
  return {
    change: (await figure()) - before,
    invalidated: updateTag.mock.calls.some(([tag]) => tag === tags.sts(userId)),
  };
}

const walletFields = {
  name: 'Wallet',
  type: 'cash',
  openingBalance: '10,000',
  excludeFromSafeToSpend: false,
};
const money = (amount: string) => ({
  amount,
  currency: 'PHP',
  occurredOn: today,
  description: null,
});
const expense = (amount: string) =>
  transactions.createTransaction({
    ...money(amount),
    type: 'expense',
    accountId: wallet,
    categoryId: null,
  });
/** Due at the end of this month, so this month reserves the whole target. */
const goalDueThisMonth = () =>
  goals.createGoal({
    name: 'Trip',
    targetAmount: '1,200',
    targetDate: endOfMonth(today),
  });

beforeEach(async () => {
  const email = `m7-b05-${randomUUID()}@example.test`;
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

  wallet = value(await accounts.createAccount(walletFields)).id;
  fund = value(
    await accounts.createAccount({
      name: 'Fund',
      type: 'savings',
      openingBalance: '50,000',
    }),
  ).id;
});

afterAll(async () => {
  for (const id of users) {
    const { error } = await admin.auth.admin.deleteUser(id);
    if (error) throw error;
  }
});

describe('getSafeToSpend', () => {
  it('is null without a session', async () => {
    jar.clear();
    expect(await getSafeToSpend()).toBeNull();
  });

  it('answers with the figure, its breakdown and its band', async () => {
    const view = await getSafeToSpend();
    expect(view?.result).toMatchObject({
      totalMinor: 1_000_000,
      status: 'amber', // no income known
      currency: 'PHP',
    });
    expect(view?.result.terms).toHaveLength(5);
    expect(view?.convertedAt).toBeNull();
  });
});

describe('a mutation moves the figure and invalidates it', () => {
  it('adding an expense lowers it by exactly the amount', async () => {
    expect(await effect(async () => value(await expense('250.75')))).toEqual({
      change: -25_075,
      invalidated: true,
    });
  });

  it('editing the expense moves it by the difference, deleting it gives it back', async () => {
    const { id } = value(await expense('250'));
    expect(
      await effect(async () =>
        value(
          await transactions.updateTransaction({
            ...money('400'),
            id,
            type: 'expense',
            accountId: wallet,
            categoryId: null,
          }),
        ),
      ),
    ).toEqual({ change: -15_000, invalidated: true });
    expect(
      await effect(async () =>
        value(await transactions.deleteTransaction({ id })),
      ),
    ).toEqual({ change: 40_000, invalidated: true });
  });

  it('a transfer into an excluded account lowers it', async () => {
    expect(
      await effect(async () =>
        value(
          await transactions.createTransfer({
            ...money('3,000'),
            fromAccountId: wallet,
            toAccountId: fund,
          }),
        ),
      ),
    ).toEqual({ change: -300_000, invalidated: true });
  });

  it('leaving an account out, and bringing it back, moves it by the balance', async () => {
    const toggle = (excludeFromSafeToSpend: boolean) =>
      effect(async () =>
        value(
          await accounts.updateAccount({
            ...walletFields,
            id: wallet,
            excludeFromSafeToSpend,
          }),
        ),
      );
    expect(await toggle(true)).toEqual({
      change: -1_000_000,
      invalidated: true,
    });
    expect(await toggle(false)).toEqual({
      change: 1_000_000,
      invalidated: true,
    });
  });

  it('archiving an account removes its balance', async () => {
    expect(
      await effect(async () =>
        value(await accounts.archiveAccount({ id: wallet })),
      ),
    ).toEqual({ change: -1_000_000, invalidated: true });
  });

  it('a goal reserves its month, and deleting it releases it', async () => {
    let id = '';
    expect(
      await effect(async () => {
        ({ id } = value(await goalDueThisMonth()));
      }),
    ).toEqual({ change: -120_000, invalidated: true });
    expect(
      await effect(async () => value(await goals.deleteGoal({ id }))),
    ).toEqual({ change: 120_000, invalidated: true });
  });

  it('saving toward a goal from an account changes nothing: the money was reserved', async () => {
    const { id } = value(await goalDueThisMonth());
    expect(
      await effect(async () =>
        value(
          await goals.addContribution({
            goalId: id,
            amount: '500',
            occurredOn: today,
            accountId: wallet,
            toAccountId: fund,
          }),
        ),
      ),
    ).toEqual({ change: 0, invalidated: true });
  });
});

// PlannedSavings comes from goals, not budgets (the invalidation matrix).
it('a budget neither moves the figure nor invalidates it', async () => {
  const { data, error } = await admin
    .from('categories')
    .select('id')
    .eq('user_id', userId)
    .eq('name', 'Food')
    .eq('type', 'expense')
    .single();
  if (error) throw error;
  expect(
    await effect(async () =>
      value(
        await budgets.createBudget({
          categoryId: data.id,
          amount: '5,000',
          periodStart: `${today.slice(0, 7)}-01`,
        }),
      ),
    ),
  ).toEqual({ change: 0, invalidated: false });
});
