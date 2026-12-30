import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * M3-F04: recreateInput, the snapshot taken before a delete so the undo
 * toast can put the transaction back — both legs, for a transfer.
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
vi.mock('next/cache', () => ({ updateTag: vi.fn() }));

const { createAdminClient } = await import('@/lib/server/supabase/admin');
const { createServerSupabaseClient } =
  await import('@/lib/server/supabase/server');
const { recreateInput } = await import('@/lib/server/queries/transactions');
const actions = await import('@/lib/server/actions/transactions');

const admin = createAdminClient();
const password = `pw-${randomUUID()}`;
const users: string[] = [];

async function createUser() {
  const email = `m3-f04-${randomUUID()}@example.test`;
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

async function account(userId: string, name: string) {
  const { data, error } = await admin
    .from('accounts')
    .insert({ user_id: userId, name, type: 'cash', currency: 'PHP' })
    .select('id')
    .single();
  if (error) throw error;
  return data.id;
}

let owner: { id: string; email: string };
let other: { id: string; email: string };
let wallet: string;
let bank: string;
let food: string;

beforeAll(async () => {
  owner = await createUser();
  other = await createUser();
  wallet = await account(owner.id, 'Wallet');
  bank = await account(owner.id, 'Bank');
  const { data, error } = await admin
    .from('categories')
    .select('id')
    .eq('user_id', owner.id)
    .eq('name', 'Food')
    .single();
  if (error) throw error;
  food = data.id;
});

afterAll(async () => {
  for (const id of users) await admin.auth.admin.deleteUser(id);
});

describe('recreateInput', () => {
  it('snapshots an expense as the create action input that rebuilds it', async () => {
    await signInAs(owner.email);
    const created = await actions.createTransaction({
      accountId: wallet,
      type: 'expense',
      categoryId: food,
      amount: '1,234.50',
      currency: 'PHP',
      occurredOn: '2026-11-18',
      description: 'Groceries',
    });
    if (!created.ok) throw new Error('create failed');
    const snapshot = await recreateInput(created.data.id);
    expect(snapshot).toEqual({
      kind: 'single',
      input: {
        accountId: wallet,
        type: 'expense',
        categoryId: food,
        amount: '1234.50',
        currency: 'PHP',
        occurredOn: '2026-11-18',
        description: 'Groceries',
      },
    });

    // Delete, then rebuild from the snapshot: the same row, new id.
    expect((await actions.deleteTransaction({ id: created.data.id })).ok).toBe(
      true,
    );
    if (snapshot?.kind !== 'single') throw new Error('unreachable');
    const rebuilt = await actions.createTransaction(snapshot.input);
    expect(rebuilt.ok).toBe(true);
    if (!rebuilt.ok) return;
    const { data } = await admin
      .from('transactions')
      .select('account_id, category_id, amount_minor, occurred_on, description')
      .eq('id', rebuilt.data.id)
      .single();
    expect(data).toEqual({
      account_id: wallet,
      category_id: food,
      amount_minor: 123_450,
      occurred_on: '2026-11-18',
      description: 'Groceries',
    });
  });

  it('snapshots a transfer from either leg as one transfer, from → to', async () => {
    await signInAs(owner.email);
    const created = await actions.createTransfer({
      fromAccountId: bank,
      toAccountId: wallet,
      amount: '500',
      currency: 'PHP',
      occurredOn: '2026-11-19',
      description: null,
    });
    if (!created.ok) throw new Error('transfer failed');
    const expected = {
      kind: 'transfer',
      input: {
        fromAccountId: bank,
        toAccountId: wallet,
        amount: '500.00',
        currency: 'PHP',
        occurredOn: '2026-11-19',
        description: null,
      },
    };
    expect(await recreateInput(created.data.outId)).toEqual(expected);
    expect(await recreateInput(created.data.inId)).toEqual(expected);
  });

  it("answers null for another user's row, a missing one, and a malformed id", async () => {
    await signInAs(owner.email);
    const created = await actions.createTransaction({
      accountId: wallet,
      type: 'income',
      categoryId: null,
      amount: '10',
      currency: 'PHP',
      occurredOn: '2026-11-18',
      description: null,
    });
    if (!created.ok) throw new Error('create failed');
    await signInAs(other.email);
    expect(await recreateInput(created.data.id)).toBeNull();
    expect(await recreateInput(randomUUID())).toBeNull();
    expect(await recreateInput('nope')).toBeNull();
  });
});

describe('restoreTransaction', () => {
  const day = new Date().toLocaleDateString('en-CA', {
    timeZone: 'Asia/Manila',
  });

  /** A ₱10,000/month goal funded today by a transfer to set-aside savings. */
  async function fundedGoal(user: { id: string; email: string }) {
    await signInAs(user.email);
    const from = await account(user.id, `Pay ${randomUUID().slice(0, 8)}`);
    const { data: savings } = await admin
      .from('accounts')
      .insert({
        user_id: user.id,
        name: `Set aside ${randomUUID().slice(0, 8)}`,
        type: 'savings',
        currency: 'PHP',
        exclude_from_safe_to_spend: true,
      })
      .select('id')
      .single()
      .throwOnError();
    const { data: goal } = await admin
      .from('goals')
      .insert({
        user_id: user.id,
        name: `Goal ${randomUUID().slice(0, 8)}`,
        target_amount_minor: 5_000_000,
        monthly_target_minor: 1_000_000,
        currency: 'PHP',
      })
      .select('id')
      .single()
      .throwOnError();
    const client = await createServerSupabaseClient();
    const { data } = await client
      .rpc('add_goal_contribution_with_transfer', {
        p_goal_id: goal.id,
        p_from_account_id: from,
        p_to_account_id: savings.id,
        p_amount_minor: 1_000_000,
        p_occurred_on: day,
      })
      .throwOnError();
    return data as { contribution_id: string; out_id: string; in_id: string };
  }

  const movedNow = async (contributionId: string) => {
    const client = await createServerSupabaseClient();
    const { data } = await client
      .rpc('safe_to_spend_schedule', {
        p_today: day,
        p_period_start: `${day.slice(0, 8)}01`,
        p_period_end: day,
      })
      .throwOnError();
    const { contributions } = data as {
      contributions: { id: string; moved_minor: number }[];
    };
    return contributions.find((c) => c.id === contributionId)?.moved_minor;
  };

  it.each(['out_id', 'in_id'] as const)(
    'undoing the delete of a goal’s transfer (from its %s) keeps Safe to Spend right',
    async (leg) => {
      const written = await fundedGoal(owner);
      expect(await movedNow(written.contribution_id)).toBe(1_000_000);

      const snapshot = await recreateInput(written[leg]);
      expect(snapshot?.goalLinks).toEqual([
        { contributionId: written.contribution_id, leg: 'out' },
      ]);
      expect((await actions.deleteTransaction({ id: written[leg] })).ok).toBe(
        true,
      );
      expect(await movedNow(written.contribution_id)).toBe(0);

      expect(await actions.restoreTransaction(snapshot)).toEqual({
        ok: true,
        data: { goalLinked: true, recurringLinked: true },
      });
      expect(await movedNow(written.contribution_id)).toBe(1_000_000);
    },
  );

  it('cannot touch another user’s contribution, nor one linked elsewhere', async () => {
    const theirs = await fundedGoal(other);
    await admin
      .from('goal_contributions')
      .update({ transaction_id: null })
      .eq('id', theirs.contribution_id)
      .throwOnError();
    const mine = await fundedGoal(owner);
    const result = await actions.restoreTransaction({
      kind: 'transfer',
      input: {
        fromAccountId: bank,
        toAccountId: wallet,
        amount: '1',
        currency: 'PHP',
        occurredOn: day,
        description: null,
      },
      goalLinks: [
        { contributionId: theirs.contribution_id, leg: 'out' },
        { contributionId: mine.contribution_id, leg: 'in' },
      ],
    });
    expect(result.ok).toBe(true);
    const { data } = await admin
      .from('goal_contributions')
      .select('id, transaction_id')
      .in('id', [theirs.contribution_id, mine.contribution_id])
      .throwOnError();
    expect(
      Object.fromEntries(data.map((r) => [r.id, r.transaction_id])),
    ).toEqual({
      [theirs.contribution_id]: null,
      [mine.contribution_id]: mine.out_id,
    });
  });
});
