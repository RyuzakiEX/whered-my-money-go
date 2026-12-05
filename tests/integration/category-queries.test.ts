import { randomUUID } from 'node:crypto';

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

/**
 * M3-B08: listCategories against the local stack — the user's own categories,
 * each with the number of their transactions filed under it.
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
const { listCategories } = await import('@/lib/server/queries/categories');

const admin = createAdminClient();
const password = `pw-${randomUUID()}`;
const users: string[] = [];

async function createUser() {
  const email = `m3-b08q-${randomUUID()}@example.test`;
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

async function seeded(userId: string, name: string) {
  const { data, error } = await admin
    .from('categories')
    .select('id')
    .eq('user_id', userId)
    .eq('name', name)
    .single();
  if (error) throw error;
  return data.id;
}

async function walletFor(userId: string) {
  const { data, error } = await admin
    .from('accounts')
    .insert({ user_id: userId, name: 'Wallet', type: 'cash', currency: 'PHP' })
    .select('id')
    .single();
  if (error) throw error;
  return data.id;
}

async function expenses(
  userId: string,
  accountId: string,
  categoryId: string,
  n: number,
) {
  const { error } = await admin.from('transactions').insert(
    Array.from({ length: n }, () => ({
      user_id: userId,
      account_id: accountId,
      category_id: categoryId,
      amount_minor: 100,
      currency: 'PHP',
      type: 'expense' as const,
      occurred_on: '2026-11-20',
    })),
  );
  if (error) throw error;
}

let owner: { id: string; email: string };
let other: { id: string; email: string };
let seededCount: number;
let archivedId: string;

beforeAll(async () => {
  owner = await createUser();
  other = await createUser();
  const { count } = await admin
    .from('categories')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', owner.id);
  seededCount = count ?? 0;

  const ownerWallet = await walletFor(owner.id);
  const otherWallet = await walletFor(other.id);
  await expenses(owner.id, ownerWallet, await seeded(owner.id, 'Food'), 3);
  await expenses(owner.id, ownerWallet, await seeded(owner.id, 'Bills'), 1);
  // The other user's spending under their own Food: never in the owner's count.
  await expenses(other.id, otherWallet, await seeded(other.id, 'Food'), 5);

  const { data, error } = await admin
    .from('categories')
    .insert({
      user_id: owner.id,
      name: 'Retired',
      type: 'expense',
      icon: 'tag',
      archived_at: '2026-10-01T00:00:00+00:00',
    })
    .select('id')
    .single();
  if (error) throw error;
  archivedId = data.id;
});

beforeEach(async () => {
  await signInAs(owner.email);
});

afterAll(async () => {
  for (const id of users) {
    const { error } = await admin.auth.admin.deleteUser(id);
    if (error) throw error;
  }
});

describe('listCategories', () => {
  it("lists only the user's own active categories, each with its own transaction count", async () => {
    const list = await listCategories();
    expect(seededCount).toBeGreaterThan(0);
    expect(list).toHaveLength(seededCount);
    const counts = Object.fromEntries(
      list.map((c) => [c.name, c.transactionCount]),
    );
    expect(counts['Food']).toBe(3);
    expect(counts['Bills']).toBe(1);
    expect(counts['Salary']).toBe(0);
    expect(list.every((c) => c.isDefault)).toBe(true);
    expect(list.map((c) => c.id)).not.toContain(archivedId);
  });

  it('orders income before expense, then by name', async () => {
    const list = await listCategories();
    const types = list.map((c) => c.type);
    expect(types.indexOf('expense')).toBeGreaterThan(
      types.lastIndexOf('income'),
    );
    for (const type of ['income', 'expense'] as const) {
      const names = list.filter((c) => c.type === type).map((c) => c.name);
      expect(names).toEqual([...names].sort());
    }
  });

  it('includes archived categories when asked', async () => {
    const list = await listCategories({ includeArchived: true });
    const retired = list.find((c) => c.id === archivedId);
    expect(retired).toMatchObject({
      name: 'Retired',
      transactionCount: 0,
      archivedAt: expect.any(String),
    });
  });

  it('returns nothing when signed out', async () => {
    jar.clear();
    expect(await listCategories()).toEqual([]);
  });
});
