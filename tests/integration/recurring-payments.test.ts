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

import type { TablesInsert } from '@/types/database';

/**
 * M8-B09: recording a payment against a rule, on the local stack. The payment
 * settles the bill it names and nothing else, whenever it was made; its type
 * and category are the rule's; and the link survives an edit and an undo.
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

// 30 January 2027 in Manila: rent due on 1 February can be paid early.
const NOW = new Date('2027-01-30T04:00:00Z');
vi.mock('@/lib/utils/today', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/utils/today')>();
  return { ...real, todayIn: (zone: string) => real.todayIn(zone, NOW) };
});

const { createAdminClient } = await import('@/lib/server/supabase/admin');
const { createServerSupabaseClient } =
  await import('@/lib/server/supabase/server');
const actions = await import('@/lib/server/actions/transactions');
const app = await import('@/app/(app)/transaction-actions');
const { recreateInput } = await import('@/lib/server/queries/transactions');
const { getTimeline } = await import('@/lib/server/queries/timeline');
const { tags } = await import('@/lib/server/cache/tags');
const { RECURRING_MESSAGES } = await import('@/lib/validation/recurring');
const { TRANSACTION_MESSAGES } = await import('@/lib/validation/transactions');

const admin = createAdminClient();
const password = `pw-${randomUUID()}`;
const users: string[] = [];

async function must<T>(
  query: PromiseLike<{ data: T; error: { message: string } | null }>,
): Promise<NonNullable<T>> {
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return data as NonNullable<T>;
}

async function createUser() {
  const email = `m8-b09-${randomUUID()}@example.test`;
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

const account = async (
  userId: string,
  extra: Partial<TablesInsert<'accounts'>> = {},
) =>
  (
    await must(
      admin
        .from('accounts')
        .insert({
          user_id: userId,
          name: `Bank ${randomUUID().slice(0, 8)}`,
          type: 'bank',
          currency: 'PHP',
          ...extra,
        })
        .select('id')
        .single(),
    )
  ).id;

/** Rent of ₱15,000, due on the 1st. */
const rentRule = async (
  userId: string,
  accountId: string,
  extra: Partial<TablesInsert<'recurring_transactions'>> = {},
) =>
  (
    await must(
      admin
        .from('recurring_transactions')
        .insert({
          user_id: userId,
          account_id: accountId,
          type: 'expense',
          amount_minor: 1_500_000,
          currency: 'PHP',
          description: 'Rent',
          frequency: 'monthly',
          start_on: '2026-08-01',
          ...extra,
        })
        .select('id')
        .single(),
    )
  ).id;

const row = (id: string) =>
  must(admin.from('transactions').select('*').eq('id', id).single());

const paymentsOf = async (ruleId: string) =>
  (
    await must(
      admin
        .from('transactions')
        .select('id')
        .eq('recurring_transaction_id', ruleId),
    )
  ).length;

/** The dates the timeline still projects for a rule, over 60 days. */
const projected = async (ruleId: string) => {
  const view = await getTimeline(60);
  return (view?.result.days ?? [])
    .flatMap((day) => day.events)
    .filter((event) => event.sourceId.startsWith(ruleId))
    .map((event) => event.date);
};

let owner: { id: string; email: string };
let other: { id: string; email: string };
let bank: string;
let bills: string;

const payment = (ruleId: string, extra: Record<string, unknown> = {}) => ({
  ruleId,
  occurrenceOn: '2027-02-01',
  accountId: bank,
  amount: '15,000',
  currency: 'PHP',
  occurredOn: '2027-01-30',
  description: 'Rent',
  ...extra,
});

async function paid(ruleId: string, extra: Record<string, unknown> = {}) {
  const result = await actions.recordRecurringPayment(payment(ruleId, extra));
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  updateTag.mockClear();
  return result.data.id;
}

beforeAll(async () => {
  owner = await createUser();
  other = await createUser();
  bank = await account(owner.id);
  bills = (
    await must(
      admin
        .from('categories')
        .insert({
          user_id: owner.id,
          name: 'Rent and bills',
          type: 'expense',
          icon: 'receipt',
        })
        .select('id')
        .single(),
    )
  ).id;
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

describe('the sheet’s own endpoint, recordPayment (M8-F06)', () => {
  it('asks before a second payment, and saves one only when told to', async () => {
    const rule = await rentRule(owner.id, bank);
    const send = (confirmDuplicate: boolean) =>
      app.recordPayment(payment(rule, { confirmDuplicate }));
    expect(await send(false)).toEqual({ ok: true });
    const refused = await send(false);
    expect(refused).toMatchObject({ ok: false, duplicate: true });
    expect(refused).toHaveProperty(
      'message',
      expect.stringMatching(/already recorded .15,000\.00 .*Jan 30, 2027/),
    );
    expect(await paymentsOf(rule)).toBe(1);
    expect(await send(true)).toEqual({ ok: true });
    expect(await paymentsOf(rule)).toBe(2);
  });

  it('marks no other refusal as one', async () => {
    const refused = await app.recordPayment(payment(randomUUID()));
    expect(refused.ok).toBe(false);
    expect(refused).not.toHaveProperty('duplicate');
  });
});

describe('recordRecurringPayment', () => {
  it('answers unauthenticated without a session', async () => {
    jar.clear();
    expect(await actions.recordRecurringPayment(payment(randomUUID()))).toEqual(
      { ok: false, error: { kind: 'unauthenticated' } },
    );
  });

  it('settles a bill paid early, across a month boundary, and only it', async () => {
    const rule = await rentRule(owner.id, bank, { category_id: bills });
    expect(await projected(rule)).toEqual(['2027-02-01', '2027-03-01']);
    const cash = await account(owner.id);
    const result = await actions.recordRecurringPayment(
      payment(rule, {
        accountId: cash,
        amount: '15,200.50',
        description: 'Rent, with the late fee',
      }),
    );
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    expect(await row(result.data.id)).toMatchObject({
      user_id: owner.id,
      account_id: cash,
      type: 'expense',
      category_id: bills,
      amount_minor: 1_520_050,
      currency: 'PHP',
      occurred_on: '2027-01-30',
      description: 'Rent, with the late fee',
      recurring_transaction_id: rule,
      recurring_occurrence_on: '2027-02-01',
    });
    expect(await projected(rule)).toEqual(['2027-03-01']);
    expect(updateTag.mock.calls.map(([tag]) => tag as string).sort()).toEqual(
      (
        [
          'accounts',
          'transactions',
          'budgets',
          'recurring',
          'dashboard',
          'sts',
          'timeline',
        ] as const
      )
        .map((name) => tags[name](owner.id))
        .sort(),
    );
  });

  it.each([
    ['type', { type: 'income' }],
    ['categoryId', { categoryId: randomUUID() }],
    ['user_id', { user_id: randomUUID() }],
  ])('refuses a client-supplied %s', async (_name, extra) => {
    const rule = await rentRule(owner.id, bank);
    expect(
      await actions.recordRecurringPayment(payment(rule, extra)),
    ).toMatchObject({ ok: false, error: { kind: 'validation' } });
    expect(await paymentsOf(rule)).toBe(0);
  });

  it("answers not_found for another user's rule, as for none", async () => {
    const theirs = await rentRule(other.id, await account(other.id));
    for (const id of [theirs, randomUUID()]) {
      expect(await actions.recordRecurringPayment(payment(id))).toEqual({
        ok: false,
        error: { kind: 'not_found', entity: 'recurring' },
      });
    }
    expect(await paymentsOf(theirs)).toBe(0);
    expect(updateTag).not.toHaveBeenCalled();
  });

  it("answers not_found for another user's account", async () => {
    const rule = await rentRule(owner.id, bank);
    const theirs = await account(other.id);
    expect(
      await actions.recordRecurringPayment(
        payment(rule, { accountId: theirs }),
      ),
    ).toEqual({ ok: false, error: { kind: 'not_found', entity: 'account' } });
    expect(await paymentsOf(rule)).toBe(0);
  });

  it.each([
    ['is not on the schedule', '2027-02-02'],
    ['is before the rule started', '2026-07-01'],
    ['is after the rule ended', '2027-07-01'],
  ])('refuses a date that %s', async (_name, occurrenceOn) => {
    const rule = await rentRule(owner.id, bank, { end_on: '2027-06-30' });
    expect(
      await actions.recordRecurringPayment(payment(rule, { occurrenceOn })),
    ).toEqual({
      ok: false,
      error: {
        kind: 'validation',
        fields: { occurrenceOn: [RECURRING_MESSAGES.occurrenceUnknown] },
      },
    });
    expect(await paymentsOf(rule)).toBe(0);
  });

  it('records a past bill of a paused, ended rule', async () => {
    const rule = await rentRule(owner.id, bank, {
      is_active: false,
      end_on: '2026-12-31',
    });
    const id = await paid(rule, { occurrenceOn: '2026-12-01' });
    expect(await row(id)).toMatchObject({
      recurring_occurrence_on: '2026-12-01',
    });
  });

  it("keeps the rule's archived category", async () => {
    const old = (
      await must(
        admin
          .from('categories')
          .insert({
            user_id: owner.id,
            name: `Old ${randomUUID().slice(0, 8)}`,
            type: 'expense',
            icon: 'receipt',
            archived_at: '2026-12-01T00:00:00Z',
          })
          .select('id')
          .single(),
      )
    ).id;
    const id = await paid(await rentRule(owner.id, bank, { category_id: old }));
    expect(await row(id)).toMatchObject({ category_id: old });
  });

  it('refuses a second payment until confirmed, naming the earlier one', async () => {
    const rule = await rentRule(owner.id, bank);
    await paid(rule, { amount: '10,000', occurredOn: '2027-01-28' });
    expect(await actions.recordRecurringPayment(payment(rule))).toEqual({
      ok: false,
      error: {
        kind: 'conflict',
        reason: 'occurrence_recorded',
        message: RECURRING_MESSAGES.alreadyRecorded(
          '₱10,000.00',
          'Thu, Jan 28, 2027',
        ),
      },
    });
    expect(await paymentsOf(rule)).toBe(1);
    // Another month is another bill.
    await paid(rule, { occurrenceOn: '2027-03-01' });
    // A split payment.
    await paid(rule, { amount: '5,000', confirmDuplicate: true });
    expect(await paymentsOf(rule)).toBe(3);
    expect(await projected(rule)).toEqual([]);
  });
});

describe('two requests at the same moment', () => {
  // Every pair races: the lock on the rule makes one of each see the other.
  it('record one payment, and refuse the other', async () => {
    const rules = await Promise.all(
      Array.from({ length: 8 }, () => rentRule(owner.id, bank)),
    );
    const pairs = await Promise.all(
      rules.map((rule) =>
        Promise.all([
          actions.recordRecurringPayment(payment(rule)),
          actions.recordRecurringPayment(payment(rule)),
        ]),
      ),
    );
    for (const pair of pairs) {
      expect(pair.filter((result) => result.ok)).toHaveLength(1);
      expect(pair.find((result) => !result.ok)).toMatchObject({
        error: { kind: 'conflict', reason: 'occurrence_recorded' },
      });
    }
    expect(await Promise.all(rules.map(paymentsOf))).toEqual(
      rules.map(() => 1),
    );
  });
});

describe('a recorded payment afterwards', () => {
  it('keeps its link when edited', async () => {
    const rule = await rentRule(owner.id, bank);
    const id = await paid(rule);
    const edited = await actions.updateTransaction({
      id,
      accountId: bank,
      type: 'expense',
      categoryId: null,
      amount: '14,000',
      currency: 'PHP',
      occurredOn: '2027-01-15',
      description: 'Rent, less a refund',
    });
    expect(edited).toEqual({ ok: true, data: { id } });
    expect(await row(id)).toMatchObject({
      amount_minor: 1_400_000,
      recurring_transaction_id: rule,
      recurring_occurrence_on: '2027-02-01',
    });
    expect(await projected(rule)).toEqual(['2027-03-01']);
  });

  it('refuses a new type on the type field', async () => {
    const id = await paid(await rentRule(owner.id, bank));
    expect(
      await actions.updateTransaction({
        id,
        accountId: bank,
        type: 'income',
        categoryId: null,
        amount: '15,000',
        currency: 'PHP',
        occurredOn: '2027-01-30',
        description: null,
      }),
    ).toEqual({
      ok: false,
      error: {
        kind: 'validation',
        fields: { type: [TRANSACTION_MESSAGES.recurringType('income')] },
      },
    });
    expect(await row(id)).toMatchObject({ type: 'expense' });
  });

  it('brings the bill back when deleted, and settles it again on undo', async () => {
    const rule = await rentRule(owner.id, bank, { category_id: bills });
    const id = await paid(rule);
    const undo = await recreateInput(id);
    expect(undo).toMatchObject({
      recurringLink: {
        ruleId: rule,
        occurrenceOn: '2027-02-01',
        startOn: '2026-08-01',
        frequency: 'monthly',
      },
    });
    await actions.deleteTransaction({ id });
    expect(await projected(rule)).toEqual(['2027-02-01', '2027-03-01']);

    expect(await actions.restoreTransaction(undo)).toEqual({
      ok: true,
      data: { goalLinked: true, recurringLinked: true },
    });
    expect(await paymentsOf(rule)).toBe(1);
    expect(await projected(rule)).toEqual(['2027-03-01']);
  });

  it('comes back unlinked when its rule is gone or moved, and says so', async () => {
    const deleted = await rentRule(owner.id, bank);
    const moved = await rentRule(owner.id, bank);
    for (const rule of [deleted, moved]) {
      const marker = `undo ${rule}`;
      const id = await paid(rule, { description: marker });
      const undo = await recreateInput(id);
      await actions.deleteTransaction({ id });
      const rules = admin.from('recurring_transactions');
      await must(
        (rule === deleted
          ? rules.delete()
          : rules.update({ start_on: '2026-08-05' })
        )
          .eq('id', rule)
          .select('id'),
      );
      expect(await actions.restoreTransaction(undo)).toEqual({
        ok: true,
        data: { goalLinked: true, recurringLinked: false },
      });
      const back = await must(
        admin
          .from('transactions')
          .select('amount_minor, recurring_transaction_id')
          .eq('user_id', owner.id)
          .eq('description', marker)
          .single(),
      );
      expect(back).toEqual({
        amount_minor: 1_500_000,
        recurring_transaction_id: null,
      });
    }
  });

  // The toast's own path, which names each field it passes on.
  it('is settled again by the undo the app offers', async () => {
    const rule = await rentRule(owner.id, bank);
    const removed = await app.removeTransaction(await paid(rule));
    if (!removed.ok || !removed.undo) throw new Error('no undo');
    expect(await projected(rule)).toEqual(['2027-02-01', '2027-03-01']);
    expect(await app.restoreTransaction(removed.undo)).toEqual({
      ok: true,
      goalLinked: true,
      recurringLinked: true,
    });
    expect(await projected(rule)).toEqual(['2027-03-01']);
  });

  it('comes back even if the bill was paid again meanwhile', async () => {
    const rule = await rentRule(owner.id, bank);
    const id = await paid(rule);
    const undo = await recreateInput(id);
    await actions.deleteTransaction({ id });
    await paid(rule, { amount: '9,000' });
    expect(await actions.restoreTransaction(undo)).toEqual({
      ok: true,
      data: { goalLinked: true, recurringLinked: true },
    });
    expect(await paymentsOf(rule)).toBe(2);
  });

  it('does not settle a whole month with one week when undone late', async () => {
    const rule = await rentRule(owner.id, bank, {
      frequency: 'weekly',
      start_on: '2027-02-01',
    });
    const id = await paid(rule);
    const undo = await recreateInput(id);
    await actions.deleteTransaction({ id });
    await must(
      admin
        .from('recurring_transactions')
        .update({ frequency: 'monthly' })
        .eq('id', rule)
        .select('id'),
    );
    expect(await actions.restoreTransaction(undo)).toEqual({
      ok: true,
      data: { goalLinked: true, recurringLinked: false },
    });
    expect(await projected(rule)).toEqual(['2027-02-01', '2027-03-01']);
  });

  it('comes back to its archived category once its rule is gone', async () => {
    const old = (
      await must(
        admin
          .from('categories')
          .insert({
            user_id: owner.id,
            name: `Old ${randomUUID().slice(0, 8)}`,
            type: 'expense',
            icon: 'receipt',
            archived_at: '2026-12-01T00:00:00Z',
          })
          .select('id')
          .single(),
      )
    ).id;
    const rule = await rentRule(owner.id, bank, { category_id: old });
    const id = await paid(rule);
    const undo = await recreateInput(id);
    await actions.deleteTransaction({ id });
    await must(
      admin.from('recurring_transactions').delete().eq('id', rule).select('id'),
    );
    expect(await actions.restoreTransaction(undo)).toEqual({
      ok: true,
      data: { goalLinked: true, recurringLinked: false },
    });
    const back = await must(
      admin.from('transactions').select('id').eq('category_id', old),
    );
    expect(back).toHaveLength(1);
  });

  it("cannot be restored onto another user's rule", async () => {
    const theirs = await rentRule(other.id, await account(other.id));
    const undo = await recreateInput(
      await paid(await rentRule(owner.id, bank)),
    );
    expect(
      await actions.restoreTransaction({
        ...undo,
        recurringLink: {
          ruleId: theirs,
          occurrenceOn: '2027-02-01',
          startOn: '2026-08-01',
          frequency: 'monthly',
        },
      }),
    ).toEqual({ ok: true, data: { goalLinked: true, recurringLinked: false } });
    expect(await paymentsOf(theirs)).toBe(0);
  });
});
