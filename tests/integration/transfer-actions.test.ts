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
 * M3-B09: createTransfer against the local stack, and the database's own
 * guard on transfer groups (transactions_transfer_group_balanced).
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
const { listAccounts } = await import('@/lib/server/queries/accounts');
const { spendableBalanceMinor } =
  await import('@/lib/core/accounts/spendable-balance');
const { tags } = await import('@/lib/server/cache/tags');
const { TRANSACTION_MESSAGES } = await import('@/lib/validation/transactions');

const admin = createAdminClient();
const password = `pw-${randomUUID()}`;
const users: string[] = [];

async function createUser() {
  const email = `m3-b09-${randomUUID()}@example.test`;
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
  extra: {
    currency?: string;
    archived_at?: string;
    exclude_from_safe_to_spend?: boolean;
    opening_balance_minor?: number;
  } = {},
) {
  const { data, error } = await admin
    .from('accounts')
    .insert({
      user_id: userId,
      name,
      type: 'cash',
      currency: 'PHP',
      opening_balance_minor: 1_000_000,
      ...extra,
    })
    .select('id')
    .single();
  if (error) throw error;
  return data.id;
}

/** Every one of the user's account balances, by account id. */
async function balances(userId: string) {
  const { data: owned, error: ownedError } = await admin
    .from('accounts')
    .select('id')
    .eq('user_id', userId);
  if (ownedError) throw ownedError;
  const { data, error } = await admin
    .from('account_balances')
    .select('account_id, current_balance_minor')
    .in(
      'account_id',
      owned.map((row) => row.id),
    );
  if (error) throw error;
  return new Map(
    data.map((row) => {
      if (row.current_balance_minor === null) throw new Error('no balance');
      return [row.account_id, row.current_balance_minor];
    }),
  );
}

const total = (map: Map<string, number>) =>
  [...map.values()].reduce((sum, value) => sum + value, 0);

async function countFor(userId: string) {
  const { count, error } = await admin
    .from('transactions')
    .select('id', { count: 'exact', head: true })
    .eq('user_id', userId);
  if (error) throw error;
  return count;
}

async function exists(id: string) {
  const { data, error } = await admin
    .from('transactions')
    .select('id')
    .eq('id', id)
    .maybeSingle();
  if (error) throw error;
  return data !== null;
}

let owner: { id: string; email: string };
let other: { id: string; email: string };
let wallet: string;
let bank: string;
let savings: string;
let dollars: string;
let archived: string;
let otherWallet: string;

// Today or earlier, so account_balances (actual transactions only) counts it.
const PAST = '2026-11-20';

const transfer = (input: Record<string, unknown> = {}) => ({
  fromAccountId: wallet,
  toAccountId: bank,
  amount: '2,500.00',
  currency: 'PHP',
  occurredOn: PAST,
  description: 'Top up',
  ...input,
});

async function create(input: Record<string, unknown> = {}) {
  const result = await actions.createTransfer(transfer(input));
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.data;
}

beforeAll(async () => {
  owner = await createUser();
  other = await createUser();
  wallet = await account(owner.id, 'Wallet');
  bank = await account(owner.id, 'Bank');
  savings = await account(owner.id, 'Savings', {
    exclude_from_safe_to_spend: true,
  });
  dollars = await account(owner.id, 'Dollars', { currency: 'USD' });
  archived = await account(owner.id, 'Old', {
    archived_at: '2026-10-01T00:00:00+00:00',
  });
  otherWallet = await account(other.id, 'Not yours');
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

const TRANSFER_CREATION_TAGS = [
  'accounts',
  'transactions',
  'dashboard',
  'sts',
  'timeline',
] as const;

describe('createTransfer', () => {
  it('writes an out leg and an in leg sharing one group, and invalidates the transfer row', async () => {
    const ref = await create();
    const { data, error } = await admin
      .from('transactions')
      .select(
        'id, user_id, account_id, category_id, type, amount_minor, currency, occurred_on, description, transfer_group_id, transfer_direction',
      )
      .eq('transfer_group_id', ref.transferGroupId)
      .order('transfer_direction');
    if (error) throw error;
    const common = {
      user_id: owner.id,
      category_id: null,
      type: 'transfer',
      amount_minor: 250_000,
      currency: 'PHP',
      occurred_on: PAST,
      description: 'Top up',
      transfer_group_id: ref.transferGroupId,
    };
    // Enum order: 'out' sorts before 'in'.
    expect(data).toEqual([
      {
        ...common,
        id: ref.outId,
        account_id: wallet,
        transfer_direction: 'out',
      },
      { ...common, id: ref.inId, account_id: bank, transfer_direction: 'in' },
    ]);
    expect(updateTag.mock.calls.map(([tag]) => tag as string).sort()).toEqual(
      TRANSFER_CREATION_TAGS.map((name) => tags[name](owner.id)).sort(),
    );
  });

  // The invariant that stops a transfer counting as income or spending.
  it('is balance-neutral: the sum of all the user’s balances is unchanged', async () => {
    const before = await balances(owner.id);
    await create({ amount: '1234.56' });
    const after = await balances(owner.id);
    expect(total(after)).toBe(total(before));
    expect(after.get(wallet)).toBe((before.get(wallet) ?? 0) - 123_456);
    expect(after.get(bank)).toBe((before.get(bank) ?? 0) + 123_456);
  });

  it('refuses the same account as source and destination, in any letter case, and writes nothing', async () => {
    const before = await countFor(owner.id);
    for (const toAccountId of [wallet, wallet.toUpperCase()]) {
      expect(await actions.createTransfer(transfer({ toAccountId }))).toEqual({
        ok: false,
        error: {
          kind: 'validation',
          fields: { toAccountId: [TRANSACTION_MESSAGES.transferSameAccount] },
        },
      });
    }
    expect(await countFor(owner.id)).toBe(before);
  });

  it('refuses a transfer from a PHP account to a USD account, and writes nothing', async () => {
    const before = await countFor(owner.id);
    expect(
      await actions.createTransfer(transfer({ toAccountId: dollars })),
    ).toEqual({
      ok: false,
      error: {
        kind: 'validation',
        fields: {
          toAccountId: [
            TRANSACTION_MESSAGES.transferCurrencyMismatch('PHP', 'USD'),
          ],
        },
      },
    });
    expect(await countFor(owner.id)).toBe(before);
    expect(updateTag).not.toHaveBeenCalled();
  });

  it('refuses an amount in a currency the source account does not record', async () => {
    expect(
      await actions.createTransfer(transfer({ currency: 'USD', amount: '25' })),
    ).toEqual({
      ok: false,
      error: {
        kind: 'validation',
        fields: { currency: [TRANSACTION_MESSAGES.currencyMismatch('PHP')] },
      },
    });
  });

  it("answers not_found for another user's account on either side, and writes nothing for anyone", async () => {
    const mine = await countFor(owner.id);
    const theirs = await countFor(other.id);
    for (const input of [
      { fromAccountId: otherWallet },
      { toAccountId: otherWallet },
    ]) {
      expect(await actions.createTransfer(transfer(input))).toEqual({
        ok: false,
        error: { kind: 'not_found', entity: 'account' },
      });
    }
    expect(await countFor(owner.id)).toBe(mine);
    expect(await countFor(other.id)).toBe(theirs);
    expect(updateTag).not.toHaveBeenCalled();
  });

  it('answers not_found for an account that does not exist, the same way', async () => {
    expect(
      await actions.createTransfer(transfer({ toAccountId: randomUUID() })),
    ).toEqual({ ok: false, error: { kind: 'not_found', entity: 'account' } });
  });

  it('refuses an archived account on either side', async () => {
    for (const input of [
      { toAccountId: archived },
      { fromAccountId: archived },
    ]) {
      expect(await actions.createTransfer(transfer(input))).toEqual({
        ok: false,
        error: {
          kind: 'conflict',
          reason: 'account_archived',
          message: TRANSACTION_MESSAGES.accountArchived,
        },
      });
    }
  });

  it('answers unauthenticated when signed out', async () => {
    jar.clear();
    expect(await actions.createTransfer(transfer())).toEqual({
      ok: false,
      error: { kind: 'unauthenticated' },
    });
  });
});

describe('deleting a transfer', () => {
  it.each(['outId', 'inId'] as const)(
    'deleteTransaction on the %s leg deletes both, and the balances return',
    async (leg) => {
      const before = await balances(owner.id);
      const ref = await create({ amount: '99.99' });
      expect(await actions.deleteTransaction({ id: ref[leg] })).toEqual({
        ok: true,
        data: { id: ref[leg] },
      });
      expect(await exists(ref.outId)).toBe(false);
      expect(await exists(ref.inId)).toBe(false);
      expect(await balances(owner.id)).toEqual(before);
    },
  );
});

// docs/domain/safe-to-spend.md#edge-cases: CurrentBalance is the spendable
// balance (accounts not excluded), so a transfer into an excluded account
// leaves it, and an own-account transfer between counted accounts does not.
describe('Safe to Spend’s CurrentBalance (the spendable balance)', () => {
  // The PHP accounts only: the fixture's USD account would make the sum
  // throw MixedCurrencyError, which is M7's concern, not this one.
  async function spendable() {
    const php = (await listAccounts()).filter((a) => a.currency === 'PHP');
    return spendableBalanceMinor(php, 'PHP');
  }

  it('drops by the amount when money moves into an excluded account: a real outflow', async () => {
    const before = await spendable();
    await create({ toAccountId: savings, amount: '10,000' });
    expect(await spendable()).toBe(before - 1_000_000);
  });

  it('does not move when money moves between two counted accounts', async () => {
    const before = await spendable();
    await create({ amount: '10,000' });
    expect(await spendable()).toBe(before);
  });
});

// The 2026-12-05 regression finding: a signed-in user could write half a
// transfer straight through PostgREST. The trigger checks the group at commit.
describe('the database refuses an unbalanced transfer from any writer', () => {
  const leg = (
    direction: 'out' | 'in',
    extra: Record<string, unknown> = {},
  ) => ({
    user_id: owner.id,
    account_id: direction === 'out' ? wallet : bank,
    type: 'transfer' as const,
    amount_minor: 500,
    currency: 'PHP',
    occurred_on: PAST,
    transfer_direction: direction,
    ...extra,
  });

  async function insertAsUser(rows: Record<string, unknown>[]) {
    const client = await createServerSupabaseClient();
    return client.from('transactions').insert(rows as never);
  }

  it.each([
    ['a lone out leg', (g: string) => [leg('out', { transfer_group_id: g })]],
    [
      'two out legs',
      (g: string) => [
        leg('out', { transfer_group_id: g }),
        leg('out', { transfer_group_id: g, account_id: bank }),
      ],
    ],
    [
      'legs of different amounts',
      (g: string) => [
        leg('out', { transfer_group_id: g }),
        leg('in', { transfer_group_id: g, amount_minor: 501 }),
      ],
    ],
    [
      'both legs on one account',
      (g: string) => [
        leg('out', { transfer_group_id: g }),
        leg('in', { transfer_group_id: g, account_id: wallet }),
      ],
    ],
    [
      'legs on different dates',
      (g: string) => [
        leg('out', { transfer_group_id: g }),
        leg('in', { transfer_group_id: g, occurred_on: '2026-11-21' }),
      ],
    ],
  ])('refuses %s, and writes nothing', async (_, rows) => {
    const group = randomUUID();
    const { error } = await insertAsUser(rows(group));
    expect(error?.code).toBe('23514');
    expect(error?.message).toContain(`transfer ${group} must be two legs`);
    const { count } = await admin
      .from('transactions')
      .select('id', { count: 'exact', head: true })
      .eq('transfer_group_id', group);
    expect(count).toBe(0);
  });

  it('accepts a balanced pair written straight through the API', async () => {
    const group = randomUUID();
    const { error } = await insertAsUser([
      leg('out', { transfer_group_id: group }),
      leg('in', { transfer_group_id: group }),
    ]);
    expect(error).toBeNull();
  });

  it('refuses deleting one leg, and changing one leg’s amount', async () => {
    const ref = await create({ amount: '5' });
    const client = await createServerSupabaseClient();
    const deleted = await client
      .from('transactions')
      .delete()
      .eq('id', ref.outId);
    expect(deleted.error?.code).toBe('23514');
    const changed = await client
      .from('transactions')
      .update({ amount_minor: 1 })
      .eq('id', ref.inId);
    expect(changed.error?.code).toBe('23514');
    expect(await exists(ref.outId)).toBe(true);
  });

  // The trigger is deferred to COMMIT. Deleting a user cascades to their
  // transactions as the auth server's role, which cannot read the table: the
  // check must step aside there, or no user with a transfer could be deleted.
  it('still lets a user with a transfer be deleted', async () => {
    const leaver = await createUser();
    const from = await account(leaver.id, 'From');
    const to = await account(leaver.id, 'To');
    const group = randomUUID();
    const { error: insertError } = await admin.from('transactions').insert([
      leg('out', {
        user_id: leaver.id,
        account_id: from,
        transfer_group_id: group,
      }),
      leg('in', {
        user_id: leaver.id,
        account_id: to,
        transfer_group_id: group,
      }),
    ]);
    if (insertError) throw insertError;
    const { error } = await admin.auth.admin.deleteUser(leaver.id);
    expect(error).toBeNull();
    users.splice(users.indexOf(leaver.id), 1);
    expect(await countFor(leaver.id)).toBe(0);
  });
});
