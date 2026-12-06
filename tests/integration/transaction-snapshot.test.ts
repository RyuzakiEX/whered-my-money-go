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
