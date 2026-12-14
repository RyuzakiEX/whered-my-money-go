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
 * M6-B06: the goal Server Actions against the local stack. The user comes
 * from the session; another user's goal or transaction answers `not_found`,
 * exactly like an id that never existed; reaching the target marks a goal
 * achieved, and falling back below it reopens it.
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
const actions = await import('@/lib/server/actions/goals');
const { tags } = await import('@/lib/server/cache/tags');
const { GOAL_MESSAGES } = await import('@/lib/validation/goals');

const admin = createAdminClient();
const password = `pw-${randomUUID()}`;
const users: string[] = [];

async function createUser() {
  const email = `m6-b06-${randomUUID()}@example.test`;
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

async function goalRow(id: string) {
  const { data, error } = await admin
    .from('goals')
    .select(
      'user_id, name, target_amount_minor, currency, target_date, status, achieved_at, display_order',
    )
    .eq('id', id)
    .maybeSingle();
  if (error) throw error;
  return data;
}

/** A goal inserted as the runner, bypassing the action. */
async function goal(
  userId: string,
  targetAmountMinor = 1_000_000,
  currency = 'PHP',
) {
  const { data, error } = await admin
    .from('goals')
    .insert({
      user_id: userId,
      name: `Goal ${randomUUID().slice(0, 8)}`,
      target_amount_minor: targetAmountMinor,
      currency,
    })
    .select('id')
    .single();
  if (error) throw error;
  return data.id;
}

async function transaction(userId: string) {
  const account = await admin
    .from('accounts')
    .insert({
      user_id: userId,
      name: `Savings ${randomUUID().slice(0, 8)}`,
      type: 'savings',
      currency: 'PHP',
    })
    .select('id')
    .single();
  if (account.error) throw account.error;
  const { data, error } = await admin
    .from('transactions')
    .insert({
      user_id: userId,
      account_id: account.data.id,
      type: 'income',
      amount_minor: 500_000,
      currency: 'PHP',
      occurred_on: '2026-12-01',
    })
    .select('id')
    .single();
  if (error) throw error;
  return data.id;
}

const invalidated = () =>
  updateTag.mock.calls.map(([tag]) => tag as string).sort();

let owner: { id: string; email: string };
let other: { id: string; email: string };

beforeAll(async () => {
  owner = await createUser();
  other = await createUser();
});

beforeEach(async () => {
  updateTag.mockClear();
  await signInAs(owner.email);
});

afterAll(async () => {
  // Throws: a user that cannot be deleted is a bug (one hid here once).
  for (const id of users) {
    const { error } = await admin.auth.admin.deleteUser(id);
    if (error) throw error;
  }
});

describe('unauthenticated', () => {
  it.each([
    ['createGoal', () => actions.createGoal({ name: 'x', targetAmount: '1' })],
    ['deleteGoal', () => actions.deleteGoal({ id: randomUUID() })],
    [
      'addContribution',
      () =>
        actions.addContribution({
          goalId: randomUUID(),
          amount: '1',
          occurredOn: '2026-12-01',
        }),
    ],
  ])('%s answers unauthenticated and writes nothing', async (_n, run) => {
    jar.clear();
    expect(await run()).toEqual({
      ok: false,
      error: { kind: 'unauthenticated' },
    });
    expect(updateTag).not.toHaveBeenCalled();
  });
});

describe('createGoal', () => {
  it('creates a goal in the profile currency, for the session user', async () => {
    const result = await actions.createGoal({
      name: '  Japan Trip  ',
      targetAmount: '120,000',
      targetDate: '2027-06-30',
      // A currency or user_id smuggled in is refused, not spread.
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(await goalRow(result.data.id)).toMatchObject({
      user_id: owner.id,
      name: 'Japan Trip',
      target_amount_minor: 12_000_000,
      currency: 'PHP',
      target_date: '2027-06-30',
      status: 'active',
      display_order: 0,
    });
    expect(invalidated()).toEqual(
      [
        tags.goals(owner.id),
        tags.dashboard(owner.id),
        tags.sts(owner.id),
      ].sort(),
    );
  });

  it('refuses a smuggled field', async () => {
    const result = await actions.createGoal({
      name: 'Smuggled',
      targetAmount: '1',
      user_id: other.id,
    });
    expect(result).toMatchObject({ ok: false, error: { kind: 'validation' } });
  });

  it('reports a duplicate name against the name field, case-insensitively', async () => {
    await actions.createGoal({ name: 'New Laptop', targetAmount: '70000' });
    const result = await actions.createGoal({
      name: 'new laptop',
      targetAmount: '1',
    });
    expect(result).toEqual({
      ok: false,
      error: {
        kind: 'validation',
        fields: { name: [GOAL_MESSAGES.duplicate] },
      },
    });
  });

  it('returns validation errors for a bad amount', async () => {
    const result = await actions.createGoal({
      name: 'Zero',
      targetAmount: '0',
    });
    expect(result).toMatchObject({
      ok: false,
      error: {
        kind: 'validation',
        fields: { targetAmount: expect.any(Array) },
      },
    });
  });
});

describe('updateGoal', () => {
  it('edits the user’s goal', async () => {
    const id = await goal(owner.id);
    const result = await actions.updateGoal({
      id,
      name: 'Renamed',
      targetAmount: '5,000',
      targetDate: '',
      displayOrder: 3,
    });
    expect(result).toEqual({ ok: true, data: { id } });
    expect(await goalRow(id)).toMatchObject({
      name: 'Renamed',
      target_amount_minor: 500_000,
      target_date: null,
      display_order: 3,
    });
  });

  it('answers not_found for another user’s goal, and changes nothing', async () => {
    const theirs = await goal(other.id);
    const before = await goalRow(theirs);
    const result = await actions.updateGoal({
      id: theirs,
      name: 'Hijacked',
      targetAmount: '1',
      displayOrder: 0,
    });
    expect(result).toEqual({
      ok: false,
      error: { kind: 'not_found', entity: 'goal' },
    });
    expect(await goalRow(theirs)).toEqual(before);
    expect(updateTag).not.toHaveBeenCalled();
  });

  it('raising the target of an achieved goal reopens it', async () => {
    const id = await goal(owner.id, 1_000);
    await actions.addContribution({
      goalId: id,
      amount: '10',
      occurredOn: '2026-12-01',
    });
    expect((await goalRow(id))?.status).toBe('achieved');
    await actions.updateGoal({
      id,
      name: 'Bigger',
      targetAmount: '20',
      displayOrder: 0,
    });
    const row = await goalRow(id);
    expect(row?.status).toBe('active');
    expect(row?.achieved_at).not.toBeNull();
  });
});

describe('deleteGoal', () => {
  it('deletes the goal and its contributions', async () => {
    const id = await goal(owner.id);
    await actions.addContribution({
      goalId: id,
      amount: '100',
      occurredOn: '2026-12-01',
    });
    updateTag.mockClear();
    expect(await actions.deleteGoal({ id })).toEqual({
      ok: true,
      data: { id },
    });
    expect(await goalRow(id)).toBeNull();
    const { count } = await admin
      .from('goal_contributions')
      .select('id', { count: 'exact', head: true })
      .eq('goal_id', id);
    expect(count).toBe(0);
    expect(invalidated()).toEqual(
      [
        tags.goals(owner.id),
        tags.dashboard(owner.id),
        tags.sts(owner.id),
      ].sort(),
    );
  });

  it('answers not_found for another user’s goal, and keeps it', async () => {
    const theirs = await goal(other.id);
    expect(await actions.deleteGoal({ id: theirs })).toEqual({
      ok: false,
      error: { kind: 'not_found', entity: 'goal' },
    });
    expect(await goalRow(theirs)).not.toBeNull();
  });
});

describe('addContribution', () => {
  it('adds a contribution in the goal’s currency and reports the status', async () => {
    const id = await goal(owner.id, 1_000_000);
    const result = await actions.addContribution({
      goalId: id,
      amount: '4,200',
      occurredOn: '2026-12-01',
      note: '  first  ',
    });
    expect(result).toMatchObject({
      ok: true,
      data: { goalId: id, goalStatus: 'active' },
    });
    if (!result.ok) return;
    const { data } = await admin
      .from('goal_contributions')
      .select(
        'user_id, amount_minor, currency, occurred_on, note, transaction_id',
      )
      .eq('id', result.data.id)
      .single();
    expect(data).toEqual({
      user_id: owner.id,
      amount_minor: 420_000,
      currency: 'PHP',
      occurred_on: '2026-12-01',
      note: 'first',
      transaction_id: null,
    });
    expect(invalidated()).toEqual(
      [
        tags.accounts(owner.id),
        tags.transactions(owner.id),
        tags.goals(owner.id),
        tags.dashboard(owner.id),
        tags.sts(owner.id),
        tags.timeline(owner.id),
      ].sort(),
    );
  });

  it('reaching the target marks the goal achieved, and says so', async () => {
    const id = await goal(owner.id, 100_000);
    await actions.addContribution({
      goalId: id,
      amount: '600',
      occurredOn: '2026-12-01',
    });
    const result = await actions.addContribution({
      goalId: id,
      amount: '400',
      occurredOn: '2026-12-02',
    });
    expect(result).toMatchObject({
      ok: true,
      data: { goalStatus: 'achieved' },
    });
    const row = await goalRow(id);
    expect(row?.status).toBe('achieved');
    expect(row?.achieved_at).not.toBeNull();
  });

  it('parses the amount in the goal’s own currency', async () => {
    const id = await goal(owner.id, 1_000_000, 'JPY');
    const result = await actions.addContribution({
      goalId: id,
      amount: '1,500',
      occurredOn: '2026-12-01',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const { data } = await admin
      .from('goal_contributions')
      .select('amount_minor, currency')
      .eq('id', result.data.id)
      .single();
    expect(data).toEqual({ amount_minor: 1_500, currency: 'JPY' });
  });

  it('answers not_found for another user’s goal — not forbidden', async () => {
    const theirs = await goal(other.id);
    expect(
      await actions.addContribution({
        goalId: theirs,
        amount: '1',
        occurredOn: '2026-12-01',
      }),
    ).toEqual({ ok: false, error: { kind: 'not_found', entity: 'goal' } });
    const { count } = await admin
      .from('goal_contributions')
      .select('id', { count: 'exact', head: true })
      .eq('goal_id', theirs);
    expect(count).toBe(0);
  });

  it('links the user’s own transaction', async () => {
    const id = await goal(owner.id);
    const tx = await transaction(owner.id);
    const result = await actions.addContribution({
      goalId: id,
      amount: '5,000',
      occurredOn: '2026-12-01',
      transactionId: tx,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const { data } = await admin
      .from('goal_contributions')
      .select('transaction_id')
      .eq('id', result.data.id)
      .single();
    expect(data?.transaction_id).toBe(tx);
  });

  it('answers not_found for another user’s transaction, and writes nothing', async () => {
    const id = await goal(owner.id);
    const theirs = await transaction(other.id);
    expect(
      await actions.addContribution({
        goalId: id,
        amount: '1',
        occurredOn: '2026-12-01',
        transactionId: theirs,
      }),
    ).toEqual({
      ok: false,
      error: { kind: 'not_found', entity: 'transaction' },
    });
    const { count } = await admin
      .from('goal_contributions')
      .select('id', { count: 'exact', head: true })
      .eq('goal_id', id);
    expect(count).toBe(0);
  });

  describe('moving the money between accounts (M6-F03)', () => {
    async function account(
      userId: string,
      { currency = 'PHP', archived = false } = {},
    ) {
      const { data, error } = await admin
        .from('accounts')
        .insert({
          user_id: userId,
          name: `Acct ${randomUUID().slice(0, 8)}`,
          type: 'savings',
          currency,
          archived_at: archived ? new Date().toISOString() : null,
        })
        .select('id')
        .single();
      if (error) throw error;
      return data.id;
    }

    async function legsOf(contributionId: string) {
      const { data: c, error } = await admin
        .from('goal_contributions')
        .select('amount_minor, transaction_id')
        .eq('id', contributionId)
        .single();
      if (error) throw error;
      const out = await admin
        .from('transactions')
        .select('transfer_group_id')
        .eq('id', c.transaction_id ?? '')
        .single();
      if (out.error) throw out.error;
      const legs = await admin
        .from('transactions')
        .select(
          'id, account_id, type, transfer_direction, amount_minor, currency, occurred_on',
        )
        .eq('transfer_group_id', out.data.transfer_group_id ?? '')
        .order('transfer_direction');
      if (legs.error) throw legs.error;
      return { contribution: c, legs: legs.data };
    }

    async function writtenFor(userId: string) {
      const [tx, contributions] = await Promise.all([
        admin
          .from('transactions')
          .select('id', { count: 'exact', head: true })
          .eq('user_id', userId)
          .eq('type', 'transfer'),
        admin
          .from('goal_contributions')
          .select('id', { count: 'exact', head: true })
          .eq('user_id', userId),
      ]);
      return { transfers: tx.count, contributions: contributions.count };
    }

    const refusal = (field: string, message: string) => ({
      ok: false,
      error: { kind: 'validation', fields: { [field]: [message] } },
    });

    it('records a transfer from one account into another, and the contribution linked to it', async () => {
      const id = await goal(owner.id);
      const wallet = await account(owner.id);
      const savings = await account(owner.id);
      const result = await actions.addContribution({
        goalId: id,
        amount: '5,000',
        occurredOn: '2026-12-01',
        accountId: wallet,
        toAccountId: savings,
      });
      expect(result).toMatchObject({
        ok: true,
        data: { goalId: id, goalStatus: 'active' },
      });
      if (!result.ok) return;
      const { contribution, legs } = await legsOf(result.data.id);
      expect(contribution.amount_minor).toBe(500_000);
      expect(legs.map((l) => [l.account_id, l.transfer_direction])).toEqual([
        [wallet, 'out'],
        [savings, 'in'],
      ]);
      expect(contribution.transaction_id).toBe(
        legs.find((l) => l.transfer_direction === 'out')?.id,
      );
      for (const leg of legs) {
        expect(leg).toMatchObject({
          type: 'transfer',
          amount_minor: 500_000,
          currency: 'PHP',
          occurred_on: '2026-12-01',
        });
      }
      expect(invalidated()).toEqual(
        ['accounts', 'dashboard', 'goals', 'sts', 'timeline', 'transactions']
          .map((tag) => tags[tag as keyof typeof tags](owner.id))
          .sort(),
      );
    });

    it('moves it into the goal’s own account when no destination is given', async () => {
      const savings = await account(owner.id);
      const id = await goal(owner.id);
      const linked = await admin
        .from('goals')
        .update({ account_id: savings })
        .eq('id', id);
      if (linked.error) throw linked.error;
      const wallet = await account(owner.id);
      const result = await actions.addContribution({
        goalId: id,
        amount: '1,000',
        occurredOn: '2026-12-01',
        accountId: wallet,
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const { legs } = await legsOf(result.data.id);
      expect(legs.map((l) => l.account_id)).toEqual([wallet, savings]);
    });

    it('asks where the money went when the goal has no account', async () => {
      const leaver = await createUser();
      await signInAs(leaver.email);
      const id = await goal(leaver.id);
      const wallet = await account(leaver.id);
      expect(
        await actions.addContribution({
          goalId: id,
          amount: '1',
          occurredOn: '2026-12-01',
          accountId: wallet,
        }),
      ).toEqual(refusal('toAccountId', GOAL_MESSAGES.toAccountRequired));
      expect(await writtenFor(leaver.id)).toEqual({
        transfers: 0,
        contributions: 0,
      });
    });

    it('refuses an account in another currency than the goal', async () => {
      const id = await goal(owner.id);
      const dollars = await account(owner.id, { currency: 'USD' });
      const savings = await account(owner.id);
      expect(
        await actions.addContribution({
          goalId: id,
          amount: '1',
          occurredOn: '2026-12-01',
          accountId: dollars,
          toAccountId: savings,
        }),
      ).toEqual(refusal('accountId', GOAL_MESSAGES.accountCurrency('PHP')));
    });

    it('refuses an archived account', async () => {
      const id = await goal(owner.id);
      const wallet = await account(owner.id);
      const closed = await account(owner.id, { archived: true });
      expect(
        await actions.addContribution({
          goalId: id,
          amount: '1',
          occurredOn: '2026-12-01',
          accountId: wallet,
          toAccountId: closed,
        }),
      ).toEqual(refusal('toAccountId', GOAL_MESSAGES.accountArchived));
    });

    it('treats another user’s account like one that does not exist, and writes nothing', async () => {
      const leaver = await createUser();
      await signInAs(leaver.email);
      const id = await goal(leaver.id);
      const wallet = await account(leaver.id);
      const theirs = await account(other.id);
      expect(
        await actions.addContribution({
          goalId: id,
          amount: '1',
          occurredOn: '2026-12-01',
          accountId: wallet,
          toAccountId: theirs,
        }),
      ).toEqual(refusal('toAccountId', GOAL_MESSAGES.accountInvalid));
      expect(await writtenFor(leaver.id)).toEqual({
        transfers: 0,
        contributions: 0,
      });
    });
  });

  it('refuses a transaction that already backs a contribution', async () => {
    const id = await goal(owner.id);
    const tx = await transaction(owner.id);
    const first = await actions.addContribution({
      goalId: id,
      amount: '1',
      occurredOn: '2026-12-01',
      transactionId: tx,
    });
    expect(first.ok).toBe(true);
    expect(
      await actions.addContribution({
        goalId: await goal(owner.id),
        amount: '1',
        occurredOn: '2026-12-01',
        transactionId: tx,
      }),
    ).toEqual({
      ok: false,
      error: {
        kind: 'validation',
        fields: { transactionId: [GOAL_MESSAGES.transactionTaken] },
      },
    });
  });

  it('refuses a linked transaction in another currency than the goal', async () => {
    const id = await goal(owner.id, 1_000_000, 'USD');
    const tx = await transaction(owner.id);
    expect(
      await actions.addContribution({
        goalId: id,
        amount: '1',
        occurredOn: '2026-12-01',
        transactionId: tx,
      }),
    ).toEqual({
      ok: false,
      error: {
        kind: 'validation',
        fields: { transactionId: [GOAL_MESSAGES.transactionCurrency('USD')] },
      },
    });
  });

  it('refuses a malformed goal id before reading anything', async () => {
    expect(
      await actions.addContribution({
        goalId: 'not-a-uuid',
        amount: '1',
        occurredOn: '2026-12-01',
      }),
    ).toEqual({
      ok: false,
      error: {
        kind: 'validation',
        fields: { goalId: [GOAL_MESSAGES.goalRequired] },
      },
    });
  });
});

describe('deleting the user', () => {
  // GoTrue deletes from auth.users as supabase_auth_admin, which has no
  // privilege on goals. The cascade removes the user's contributions and the
  // achieved trigger fires as that role: it must step aside, or no user who
  // ever contributed to a goal could delete their account.
  it('still lets a user with goal contributions be deleted', async () => {
    const leaver = await createUser();
    const goalId = await goal(leaver.id, 1_000);
    const { error: insertError } = await admin
      .from('goal_contributions')
      .insert([
        {
          user_id: leaver.id,
          goal_id: goalId,
          amount_minor: 400,
          currency: 'PHP',
          occurred_on: '2026-12-01',
        },
        {
          user_id: leaver.id,
          goal_id: goalId,
          amount_minor: 600,
          currency: 'PHP',
          occurred_on: '2026-12-02',
        },
      ]);
    if (insertError) throw insertError;
    expect((await goalRow(goalId))?.status).toBe('achieved');

    const { error } = await admin.auth.admin.deleteUser(leaver.id);
    expect(error).toBeNull();
    users.splice(users.indexOf(leaver.id), 1);
    const left = await admin
      .from('goal_contributions')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', leaver.id);
    expect(left.count).toBe(0);
    expect(await goalRow(goalId)).toBeNull();
  });
});
