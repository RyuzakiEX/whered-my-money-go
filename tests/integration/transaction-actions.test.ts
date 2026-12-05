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
 * M3-B07: the transaction Server Actions against the local stack. The user
 * comes from the session; another user's account, category, or transaction
 * answers `not_found`, exactly like an id that never existed.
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
const actions = await import('@/lib/server/actions/transactions');
const { tags } = await import('@/lib/server/cache/tags');
const { TRANSACTION_MESSAGES } = await import('@/lib/validation/transactions');

const admin = createAdminClient();
const password = `pw-${randomUUID()}`;
const users: string[] = [];

async function createUser() {
  const email = `m3-b07-${randomUUID()}@example.test`;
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

async function account(
  userId: string,
  name: string,
  extra: { currency?: string; archived_at?: string } = {},
) {
  const { data, error } = await admin
    .from('accounts')
    .insert({
      user_id: userId,
      name,
      type: 'cash',
      currency: 'PHP',
      archived_at: null,
      ...extra,
    })
    .select('id')
    .single();
  if (error) throw error;
  return data.id;
}

async function category(
  userId: string,
  name: string,
  type: 'income' | 'expense',
) {
  const { data, error } = await admin
    .from('categories')
    .select('id')
    .eq('user_id', userId)
    .eq('name', name)
    .eq('type', type)
    .single();
  if (error) throw error;
  return data.id;
}

async function row(id: string) {
  const { data, error } = await admin
    .from('transactions')
    .select(
      'user_id, account_id, category_id, type, amount_minor, currency, occurred_on, description',
    )
    .eq('id', id)
    .maybeSingle();
  if (error) throw error;
  return data;
}

async function balance(accountId: string) {
  const { data, error } = await admin
    .from('account_balances')
    .select('current_balance_minor')
    .eq('account_id', accountId)
    .single();
  if (error) throw error;
  if (data.current_balance_minor === null) throw new Error('no balance');
  return data.current_balance_minor;
}

async function countFor(userId: string) {
  const { count, error } = await admin
    .from('transactions')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId);
  if (error) throw error;
  return count;
}

let owner: { id: string; email: string };
let other: { id: string; email: string };
let wallet: string;
let bank: string;
let usdAccount: string;
let archivedAccount: string;
let otherWallet: string;
let food: string;
let transport: string;
let salary: string;
let otherFood: string;

const expense = () => ({
  accountId: wallet,
  type: 'expense' as const,
  categoryId: food,
  amount: '250.50',
  currency: 'PHP',
  occurredOn: '2026-11-20',
  description: 'Lunch',
});

beforeAll(async () => {
  owner = await createUser();
  other = await createUser();
  wallet = await account(owner.id, 'Wallet');
  bank = await account(owner.id, 'Bank');
  usdAccount = await account(owner.id, 'Dollars', { currency: 'USD' });
  archivedAccount = await account(owner.id, 'Old', {
    archived_at: '2026-10-01T00:00:00+00:00',
  });
  otherWallet = await account(other.id, 'Not yours');
  food = await category(owner.id, 'Food', 'expense');
  transport = await category(owner.id, 'Transportation', 'expense');
  salary = await category(owner.id, 'Salary', 'income');
  otherFood = await category(other.id, 'Food', 'expense');
});

beforeEach(async () => {
  updateTag.mockClear();
  await signInAs(owner.email);
});

afterAll(async () => {
  for (const id of users) {
    const { error } = await admin.auth.admin.deleteUser(id);
    if (error) throw error;
  }
});

const TRANSACTION_CHANGE_TAGS = [
  'accounts',
  'transactions',
  'budgets',
  'dashboard',
  'sts',
  'timeline',
] as const;

function expectInvalidated(userId: string) {
  expect(updateTag.mock.calls.map(([tag]) => tag as string).sort()).toEqual(
    TRANSACTION_CHANGE_TAGS.map((name) => tags[name](userId)).sort(),
  );
}

async function create(input: Record<string, unknown> = {}) {
  const result = await actions.createTransaction({ ...expense(), ...input });
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.data.id;
}

describe('createTransaction', () => {
  it('records the row for the session user, amount in integer minor units', async () => {
    const before = await balance(wallet);
    const result = await actions.createTransaction(expense());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(await row(result.data.id)).toEqual({
      user_id: owner.id,
      account_id: wallet,
      category_id: food,
      type: 'expense',
      amount_minor: 25_050,
      currency: 'PHP',
      occurred_on: '2026-11-20',
      description: 'Lunch',
    });
    expect(await balance(wallet)).toBe(before - 25_050);
    expectInvalidated(owner.id);
  });

  it('records income, and a transaction with no category', async () => {
    const id = await create({ type: 'income', categoryId: salary });
    expect((await row(id))?.type).toBe('income');
    const bare = await create({ categoryId: null, description: '' });
    expect(await row(bare)).toMatchObject({
      category_id: null,
      description: null,
    });
  });

  // The strict schema refuses the key outright, so a forged owner never
  // reaches the database at all.
  it('refuses a client-supplied user_id instead of trusting it', async () => {
    const before = await countFor(other.id);
    const result = await actions.createTransaction({
      ...expense(),
      user_id: other.id,
    });
    expect(result).toMatchObject({ ok: false, error: { kind: 'validation' } });
    expect(await countFor(other.id)).toBe(before);
  });

  it.each([
    ['amount', { amount: '-5' }],
    ['amount', { amount: 'abc' }],
    // Not '1.234': one separator before three digits is grouping (₱1,234),
    // per money-and-rounding.md. Four digits after the point is too precise.
    ['amount', { amount: '1234.567' }],
    ['occurredOn', { occurredOn: '2026-02-30' }],
    ['accountId', { accountId: 'not-a-uuid' }],
    ['type', { type: 'transfer' }],
    ['currency', { currency: 'XYZ' }],
    ['description', { description: 'x'.repeat(201) }],
  ])(
    'rejects a bad %s as a field error, writing nothing',
    async (field, bad) => {
      const before = await countFor(owner.id);
      const result = await actions.createTransaction({ ...expense(), ...bad });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.kind).toBe('validation');
      if (result.error.kind !== 'validation') return;
      expect(Object.keys(result.error.fields)).toContain(field);
      expect(await countFor(owner.id)).toBe(before);
      expect(updateTag).not.toHaveBeenCalled();
    },
  );

  // The AC's example, word for word: an expense under Salary.
  it('refuses an expense filed under an income category', async () => {
    const result = await actions.createTransaction({
      ...expense(),
      categoryId: salary,
    });
    expect(result).toEqual({
      ok: false,
      error: {
        kind: 'validation',
        fields: {
          categoryId: [TRANSACTION_MESSAGES.categoryWrongType('expense')],
        },
      },
    });
  });

  it('refuses income filed under a spending category', async () => {
    const result = await actions.createTransaction({
      ...expense(),
      type: 'income',
      categoryId: food,
    });
    expect(result).toMatchObject({
      ok: false,
      error: { kind: 'validation', fields: { categoryId: expect.any(Array) } },
    });
  });

  it("refuses an amount in a currency that is not the account's", async () => {
    const result = await actions.createTransaction({
      ...expense(),
      accountId: usdAccount,
    });
    expect(result).toEqual({
      ok: false,
      error: {
        kind: 'validation',
        fields: { currency: [TRANSACTION_MESSAGES.currencyMismatch('USD')] },
      },
    });
  });

  it("answers another user's account as not_found, never forbidden", async () => {
    const before = await countFor(other.id);
    expect(
      await actions.createTransaction({ ...expense(), accountId: otherWallet }),
    ).toEqual({ ok: false, error: { kind: 'not_found', entity: 'account' } });
    expect(
      await actions.createTransaction({
        ...expense(),
        accountId: randomUUID(),
      }),
    ).toEqual({ ok: false, error: { kind: 'not_found', entity: 'account' } });
    expect(await countFor(other.id)).toBe(before);
  });

  it("answers another user's category as not_found", async () => {
    expect(
      await actions.createTransaction({ ...expense(), categoryId: otherFood }),
    ).toEqual({ ok: false, error: { kind: 'not_found', entity: 'category' } });
  });

  it('refuses an archived account: it is read-only until restored', async () => {
    expect(
      await actions.createTransaction({
        ...expense(),
        accountId: archivedAccount,
      }),
    ).toEqual({
      ok: false,
      error: {
        kind: 'conflict',
        reason: 'account_archived',
        message: TRANSACTION_MESSAGES.accountArchived,
      },
    });
  });

  it('signed out, answers unauthenticated and writes nothing', async () => {
    jar.clear();
    expect(await actions.createTransaction(expense())).toEqual({
      ok: false,
      error: { kind: 'unauthenticated' },
    });
  });
});

describe('updateTransaction', () => {
  it('changes every field, moving the amount between account balances', async () => {
    const id = await create();
    const walletBefore = await balance(wallet);
    const bankBefore = await balance(bank);
    updateTag.mockClear();
    const result = await actions.updateTransaction({
      id,
      accountId: bank,
      type: 'expense',
      categoryId: transport,
      amount: '99',
      currency: 'PHP',
      occurredOn: '2026-11-21',
      description: 'Taxi',
    });
    expect(result).toEqual({ ok: true, data: { id } });
    expect(await row(id)).toMatchObject({
      account_id: bank,
      category_id: transport,
      amount_minor: 9_900,
      occurred_on: '2026-11-21',
      description: 'Taxi',
    });
    expect(await balance(wallet)).toBe(walletBefore + 25_050);
    expect(await balance(bank)).toBe(bankBefore - 9_900);
    expectInvalidated(owner.id);
  });

  it('applies the same category-type and currency checks', async () => {
    const id = await create();
    expect(
      await actions.updateTransaction({ id, ...expense(), categoryId: salary }),
    ).toMatchObject({ ok: false, error: { kind: 'validation' } });
    expect(
      await actions.updateTransaction({
        id,
        ...expense(),
        accountId: usdAccount,
      }),
    ).toMatchObject({ ok: false, error: { kind: 'validation' } });
    expect((await row(id))?.category_id).toBe(food);
  });

  it("answers another user's transaction as not_found, and leaves it alone", async () => {
    await signInAs(other.email);
    const theirs = await create({
      accountId: otherWallet,
      categoryId: otherFood,
    });
    await signInAs(owner.email);
    expect(
      await actions.updateTransaction({
        id: theirs,
        ...expense(),
        description: 'hijacked',
      }),
    ).toEqual({
      ok: false,
      error: { kind: 'not_found', entity: 'transaction' },
    });
    expect((await row(theirs))?.description).toBe('Lunch');
  });

  it("refuses moving a transaction into another user's account", async () => {
    const id = await create();
    expect(
      await actions.updateTransaction({
        id,
        ...expense(),
        accountId: otherWallet,
      }),
    ).toEqual({ ok: false, error: { kind: 'not_found', entity: 'account' } });
    expect((await row(id))?.account_id).toBe(wallet);
  });

  it('keeps an archived category already on the row, but will not newly choose one', async () => {
    const id = await create({ categoryId: transport });
    const archivedAt = '2026-11-01T00:00:00+00:00';
    await admin
      .from('categories')
      .update({ archived_at: archivedAt })
      .eq('id', transport);
    try {
      expect(
        await actions.updateTransaction({
          id,
          ...expense(),
          // Uppercase: z.uuid() accepts it, Postgres stores lowercase, and
          // it is still the category the row already has.
          categoryId: transport.toUpperCase(),
          description: 'still fine',
        }),
      ).toEqual({ ok: true, data: { id } });
      const fresh = await create();
      expect(
        await actions.updateTransaction({
          id: fresh,
          ...expense(),
          categoryId: transport,
        }),
      ).toEqual({
        ok: false,
        error: {
          kind: 'validation',
          fields: { categoryId: [TRANSACTION_MESSAGES.categoryArchived] },
        },
      });
    } finally {
      await admin
        .from('categories')
        .update({ archived_at: null })
        .eq('id', transport);
    }
  });

  it('refuses a transaction on an archived account', async () => {
    const id = await create();
    await admin
      .from('accounts')
      .update({ archived_at: '2026-11-01T00:00:00+00:00' })
      .eq('id', wallet);
    try {
      expect(
        await actions.updateTransaction({ id, ...expense(), accountId: bank }),
      ).toMatchObject({
        ok: false,
        error: { kind: 'conflict', reason: 'account_archived' },
      });
    } finally {
      await admin
        .from('accounts')
        .update({ archived_at: null })
        .eq('id', wallet);
    }
  });
});

describe('transfer legs', () => {
  async function transfer() {
    const group = randomUUID();
    const { data, error } = await admin
      .from('transactions')
      .insert([
        {
          user_id: owner.id,
          account_id: wallet,
          type: 'transfer',
          amount_minor: 10_000,
          currency: 'PHP',
          occurred_on: '2026-11-05',
          transfer_group_id: group,
          transfer_direction: 'out',
        },
        {
          user_id: owner.id,
          account_id: bank,
          type: 'transfer',
          amount_minor: 10_000,
          currency: 'PHP',
          occurred_on: '2026-11-05',
          transfer_group_id: group,
          transfer_direction: 'in',
        },
      ])
      .select('id, transfer_direction');
    if (error) throw error;
    const out = data.find((r) => r.transfer_direction === 'out')!.id;
    const inLeg = data.find((r) => r.transfer_direction === 'in')!.id;
    return { out, inLeg };
  }

  it('refuses to edit one leg on its own', async () => {
    const { out } = await transfer();
    expect(await actions.updateTransaction({ id: out, ...expense() })).toEqual({
      ok: false,
      error: {
        kind: 'conflict',
        reason: 'transfer_leg',
        message: TRANSACTION_MESSAGES.transferLeg,
      },
    });
    expect((await row(out))?.type).toBe('transfer');
  });

  it('deleting either leg deletes both, and the balances return', async () => {
    const walletBefore = await balance(wallet);
    const bankBefore = await balance(bank);
    const { out, inLeg } = await transfer();
    expect(await actions.deleteTransaction({ id: inLeg })).toEqual({
      ok: true,
      data: { id: inLeg },
    });
    expect(await row(out)).toBeNull();
    expect(await row(inLeg)).toBeNull();
    expect(await balance(wallet)).toBe(walletBefore);
    expect(await balance(bank)).toBe(bankBefore);
  });
});

describe('deleteTransaction', () => {
  it('deletes the row and restores the balance', async () => {
    const before = await balance(wallet);
    const id = await create();
    updateTag.mockClear();
    expect(await actions.deleteTransaction({ id })).toEqual({
      ok: true,
      data: { id },
    });
    expect(await row(id)).toBeNull();
    expect(await balance(wallet)).toBe(before);
    expectInvalidated(owner.id);
  });

  it("answers another user's transaction as not_found, and keeps it", async () => {
    await signInAs(other.email);
    const theirs = await create({
      accountId: otherWallet,
      categoryId: otherFood,
    });
    await signInAs(owner.email);
    expect(await actions.deleteTransaction({ id: theirs })).toEqual({
      ok: false,
      error: { kind: 'not_found', entity: 'transaction' },
    });
    expect(await row(theirs)).not.toBeNull();
  });

  it('answers a malformed id as a field error and a deleted one as not_found', async () => {
    expect(await actions.deleteTransaction({ id: 'nope' })).toMatchObject({
      ok: false,
      error: { kind: 'validation', fields: { id: expect.any(Array) } },
    });
    const id = await create();
    await actions.deleteTransaction({ id });
    expect(await actions.deleteTransaction({ id })).toEqual({
      ok: false,
      error: { kind: 'not_found', entity: 'transaction' },
    });
  });
});
