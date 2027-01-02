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
 * M8-B07: the recurring rule Server Actions against the local stack. The user
 * comes from the session; another user's rule, account or category answers
 * `not_found`; `next_on` is computed here and never taken from the client;
 * and deleting a rule keeps the payments recorded against it.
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

// Late on 14 January in UTC: already the 15th in Manila, still the 14th in
// Honolulu.
const NOW = new Date('2027-01-14T20:00:00Z');
vi.mock('@/lib/utils/today', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/utils/today')>();
  return { ...real, todayIn: (zone: string) => real.todayIn(zone, NOW) };
});

const { createAdminClient } = await import('@/lib/server/supabase/admin');
const { createServerSupabaseClient } =
  await import('@/lib/server/supabase/server');
const actions = await import('@/lib/server/actions/recurring');
const { getTimeline } = await import('@/lib/server/queries/timeline');
const { countRecurringByAccount, listRecurring } =
  await import('@/lib/server/queries/recurring');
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
  const email = `m8-b07-${randomUUID()}@example.test`;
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

const category = async (
  userId: string,
  type: 'income' | 'expense' = 'expense',
  extra: Partial<TablesInsert<'categories'>> = {},
) =>
  (
    await must(
      admin
        .from('categories')
        .insert({
          user_id: userId,
          name: `Bills ${randomUUID().slice(0, 8)}`,
          type,
          icon: 'receipt',
          ...extra,
        })
        .select('id')
        .single(),
    )
  ).id;

const ruleRow = (id: string) =>
  admin
    .from('recurring_transactions')
    .select('*')
    .eq('id', id)
    .maybeSingle()
    .then(({ data, error }) => {
      if (error) throw error;
      return data;
    });

const rulesOf = async (userId: string) =>
  (
    await must(
      admin.from('recurring_transactions').select('id').eq('user_id', userId),
    )
  ).length;

const pay = async (ruleId: string, accountId: string, occurrenceOn: string) =>
  (
    await must(
      admin
        .from('transactions')
        .insert({
          user_id: owner.id,
          account_id: accountId,
          type: 'expense',
          amount_minor: 1_500_000,
          currency: 'PHP',
          occurred_on: '2027-01-10',
          recurring_transaction_id: ruleId,
          recurring_occurrence_on: occurrenceOn,
        })
        .select('id')
        .single(),
    )
  ).id;

const invalidated = () =>
  updateTag.mock.calls.map(([tag]) => tag as string).sort();
const RECURRING_ROW = () =>
  (['recurring', 'dashboard', 'sts', 'timeline'] as const)
    .map((name) => tags[name](owner.id))
    .sort();

const notFound = (entity: string) => ({
  ok: false,
  error: { kind: 'not_found', entity },
});

let owner: { id: string; email: string };
let other: { id: string; email: string };
let bank: string;
let bills: string;
let theirBank: string;
let theirBills: string;

/** Rent: monthly on the 31st, so clamping shows in the next date. */
const rent = (extra: Record<string, unknown> = {}) => ({
  accountId: bank,
  type: 'expense',
  categoryId: bills,
  amount: '15,000',
  currency: 'PHP',
  description: 'Rent',
  frequency: 'monthly',
  startOn: '2026-08-31',
  ...extra,
});

async function created(extra: Record<string, unknown> = {}) {
  const result = await actions.createRecurring(rent(extra));
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  updateTag.mockClear();
  return result.data.id;
}

beforeAll(async () => {
  owner = await createUser();
  other = await createUser();
  [bank, bills, theirBank, theirBills] = await Promise.all([
    account(owner.id),
    category(owner.id),
    account(other.id),
    category(other.id),
  ]);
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

describe('unauthenticated', () => {
  it.each([
    ['createRecurring', () => actions.createRecurring(rent())],
    [
      'updateRecurring',
      () => actions.updateRecurring(rent({ id: randomUUID() })),
    ],
    ['pauseRecurring', () => actions.pauseRecurring({ id: randomUUID() })],
    ['resumeRecurring', () => actions.resumeRecurring({ id: randomUUID() })],
    ['deleteRecurring', () => actions.deleteRecurring({ id: randomUUID() })],
  ])('%s answers unauthenticated', async (_name, run) => {
    jar.clear();
    expect(await run()).toEqual({
      ok: false,
      error: { kind: 'unauthenticated' },
    });
    expect(updateTag).not.toHaveBeenCalled();
  });
});

describe('createRecurring', () => {
  it("saves the rule for the session's user with a computed next date", async () => {
    const result = await actions.createRecurring(rent());
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    expect(await ruleRow(result.data.id)).toMatchObject({
      user_id: owner.id,
      account_id: bank,
      category_id: bills,
      type: 'expense',
      amount_minor: 1_500_000,
      currency: 'PHP',
      description: 'Rent',
      frequency: 'monthly',
      start_on: '2026-08-31',
      end_on: null,
      is_active: true,
      next_on: '2027-01-31',
    });
    expect(invalidated()).toEqual(RECURRING_ROW());
  });

  it.each([
    ['a client-supplied nextOn', { nextOn: '2027-06-01' }],
    ['a client-supplied next_on', { next_on: '2027-06-01' }],
    ['a client-supplied user_id', { user_id: randomUUID() }],
  ])('refuses %s and saves nothing', async (_name, extra) => {
    const before = await rulesOf(owner.id);
    expect(await actions.createRecurring(rent(extra))).toMatchObject({
      ok: false,
      error: { kind: 'validation' },
    });
    expect(await rulesOf(owner.id)).toBe(before);
  });

  it("counts today in the user's own timezone", async () => {
    const due14th = { startOn: '2027-01-14' };
    // Manila is already on the 15th, so this month's has passed.
    expect(await ruleRow(await created(due14th))).toMatchObject({
      next_on: '2027-02-14',
    });
    const setZone = (timezone: string) =>
      must(
        admin
          .from('profiles')
          .update({ timezone })
          .eq('id', owner.id)
          .select('id'),
      );
    await setZone('Pacific/Honolulu');
    try {
      expect(await ruleRow(await created(due14th))).toMatchObject({
        next_on: '2027-01-14',
      });
    } finally {
      await setZone('Asia/Manila');
    }
  });

  it('saves a rule that has already ended with no next date', async () => {
    const id = await created({ endOn: '2026-12-31' });
    expect(await ruleRow(id)).toMatchObject({ is_active: true, next_on: null });
  });

  it("answers not_found for another user's account or category", async () => {
    const before = await rulesOf(owner.id);
    expect(
      await actions.createRecurring(rent({ accountId: theirBank })),
    ).toEqual(notFound('account'));
    expect(
      await actions.createRecurring(rent({ accountId: randomUUID() })),
    ).toEqual(notFound('account'));
    expect(
      await actions.createRecurring(rent({ categoryId: theirBills })),
    ).toEqual(notFound('category'));
    expect(await rulesOf(owner.id)).toBe(before);
    expect(updateTag).not.toHaveBeenCalled();
  });

  it('refuses an archived account', async () => {
    const archived = await account(owner.id, {
      archived_at: '2026-12-01T00:00:00Z',
    });
    expect(
      await actions.createRecurring(rent({ accountId: archived })),
    ).toEqual({
      ok: false,
      error: {
        kind: 'conflict',
        reason: 'account_archived',
        message: RECURRING_MESSAGES.accountArchived,
      },
    });
  });

  it('names the field when the currency or category does not fit', async () => {
    const income = await category(owner.id, 'income');
    const archived = await category(owner.id, 'expense', {
      archived_at: '2026-12-01T00:00:00Z',
    });
    const fields = async (extra: Record<string, unknown>) => {
      const result = await actions.createRecurring(rent(extra));
      return result.ok ? null : result.error;
    };
    expect(await fields({ currency: 'USD' })).toEqual({
      kind: 'validation',
      fields: { currency: [TRANSACTION_MESSAGES.currencyMismatch('PHP')] },
    });
    expect(await fields({ categoryId: income })).toEqual({
      kind: 'validation',
      fields: {
        categoryId: [TRANSACTION_MESSAGES.categoryWrongType('expense')],
      },
    });
    expect(await fields({ categoryId: archived })).toEqual({
      kind: 'validation',
      fields: { categoryId: [TRANSACTION_MESSAGES.categoryArchived] },
    });
  });
});

describe('the rule limit', () => {
  it('is refused by the database with the way out', async () => {
    const full = await createUser();
    const theirs = await account(full.id);
    await must(
      admin
        .from('recurring_transactions')
        .insert(
          Array.from({ length: 200 }, () => ({
            user_id: full.id,
            account_id: theirs,
            type: 'expense' as const,
            amount_minor: 100,
            currency: 'PHP',
            frequency: 'monthly' as const,
            start_on: '2026-08-31',
          })),
        )
        .select('id'),
    );
    await signInAs(full.email);
    expect(
      await actions.createRecurring(
        rent({ accountId: theirs, categoryId: null }),
      ),
    ).toEqual({
      ok: false,
      error: {
        kind: 'conflict',
        reason: 'recurring_limit',
        message: RECURRING_MESSAGES.limitReached,
      },
    });
    expect(await rulesOf(full.id)).toBe(200);
  });
});

describe('updateRecurring', () => {
  it('replaces every field and recomputes the next date', async () => {
    const id = await created();
    const result = await actions.updateRecurring(
      rent({
        id,
        amount: '900',
        categoryId: null,
        description: null,
        frequency: 'weekly',
        startOn: '2027-01-04',
        endOn: '2027-03-01',
      }),
    );
    expect(result).toEqual({ ok: true, data: { id } });
    expect(await ruleRow(id)).toMatchObject({
      amount_minor: 90_000,
      category_id: null,
      description: null,
      frequency: 'weekly',
      start_on: '2027-01-04',
      end_on: '2027-03-01',
      next_on: '2027-01-18',
    });
    expect(invalidated()).toEqual(RECURRING_ROW());
  });

  it('refuses a client-supplied nextOn and changes nothing', async () => {
    const id = await created();
    expect(
      await actions.updateRecurring(rent({ id, nextOn: '2027-06-01' })),
    ).toMatchObject({ ok: false, error: { kind: 'validation' } });
    expect(await ruleRow(id)).toMatchObject({ next_on: '2027-01-31' });
  });

  it('keeps a paused rule paused, with no next date', async () => {
    const id = await created();
    await actions.pauseRecurring({ id });
    expect(
      await actions.updateRecurring(rent({ id, amount: '16,000' })),
    ).toMatchObject({ ok: true });
    expect(await ruleRow(id)).toMatchObject({
      amount_minor: 1_600_000,
      is_active: false,
      next_on: null,
    });
  });

  it("answers not_found for another user's account or category", async () => {
    const id = await created();
    const before = await ruleRow(id);
    expect(
      await actions.updateRecurring(rent({ id, accountId: theirBank })),
    ).toEqual(notFound('account'));
    expect(
      await actions.updateRecurring(rent({ id, categoryId: theirBills })),
    ).toEqual(notFound('category'));
    expect(await ruleRow(id)).toEqual(before);
  });

  it('refuses to move a rule onto an archived account', async () => {
    const id = await created();
    const before = await ruleRow(id);
    const archived = await account(owner.id, {
      archived_at: '2026-12-01T00:00:00Z',
    });
    expect(
      await actions.updateRecurring(rent({ id, accountId: archived })),
    ).toMatchObject({
      ok: false,
      error: { kind: 'conflict', reason: 'account_archived' },
    });
    expect(await ruleRow(id)).toEqual(before);
  });

  it('keeps an archived category the rule already had', async () => {
    const old = await category(owner.id);
    const id = await created({ categoryId: old });
    await must(
      admin
        .from('categories')
        .update({ archived_at: '2026-12-01T00:00:00Z' })
        .eq('id', old)
        .select('id'),
    );
    expect(
      await actions.updateRecurring(rent({ id, categoryId: old })),
    ).toMatchObject({ ok: true });
  });

  it.each([
    ['start date', { startOn: '2026-08-30' }],
    ['frequency', { frequency: 'weekly' }],
    ['type', { type: 'income', categoryId: null }],
  ])('refuses to change the %s of a paid rule', async (_name, change) => {
    const id = await created();
    await pay(id, bank, '2027-01-31');
    const before = await ruleRow(id);
    expect(await actions.updateRecurring(rent({ id, ...change }))).toEqual({
      ok: false,
      error: {
        kind: 'conflict',
        reason: 'recurring_paid',
        message: RECURRING_MESSAGES.paidScheduleLocked,
      },
    });
    expect(await ruleRow(id)).toEqual(before);
    expect(updateTag).not.toHaveBeenCalled();
  });

  it('still changes the amount and end date of a paid rule', async () => {
    const id = await created();
    await pay(id, bank, '2027-01-31');
    expect(
      await actions.updateRecurring(
        rent({ id, amount: '16,000', endOn: '2027-01-20' }),
      ),
    ).toMatchObject({ ok: true });
    // Ending the rule is the way out the refusal names.
    expect(await ruleRow(id)).toMatchObject({
      amount_minor: 1_600_000,
      end_on: '2027-01-20',
      next_on: null,
    });
  });
});

describe('pauseRecurring and resumeRecurring', () => {
  it('projects nothing while paused, and picks up from today', async () => {
    const id = await created({ startOn: '2026-08-20' });
    const projected = async () => {
      const view = await getTimeline(30);
      return (view?.result.days ?? [])
        .flatMap((day) => day.events)
        .filter((event) => event.sourceId.startsWith(id))
        .map((event) => event.date);
    };
    expect(await projected()).toEqual(['2027-01-20']);

    expect(await actions.pauseRecurring({ id })).toEqual({
      ok: true,
      data: { id },
    });
    expect(await ruleRow(id)).toMatchObject({
      is_active: false,
      next_on: null,
    });
    expect(invalidated()).toEqual(RECURRING_ROW());
    expect(await projected()).toEqual([]);

    updateTag.mockClear();
    expect(await actions.resumeRecurring({ id })).toEqual({
      ok: true,
      data: { id },
    });
    expect(await ruleRow(id)).toMatchObject({
      is_active: true,
      next_on: '2027-01-20',
    });
    expect(invalidated()).toEqual(RECURRING_ROW());
    expect(await projected()).toEqual(['2027-01-20']);
  });

  it('gives a rule that has ended no next date when it resumes', async () => {
    const id = await created({ endOn: '2026-12-31' });
    await actions.pauseRecurring({ id });
    expect(await actions.resumeRecurring({ id })).toMatchObject({ ok: true });
    expect(await ruleRow(id)).toMatchObject({ is_active: true, next_on: null });
  });

  it('pauses, but does not resume, a rule on an archived account', async () => {
    const closing = await account(owner.id);
    const id = await created({ accountId: closing });
    await must(
      admin
        .from('accounts')
        .update({ archived_at: '2026-12-01T00:00:00Z' })
        .eq('id', closing)
        .select('id'),
    );
    expect(await actions.pauseRecurring({ id })).toMatchObject({ ok: true });
    expect(await actions.resumeRecurring({ id })).toMatchObject({
      ok: false,
      error: { kind: 'conflict', reason: 'account_archived' },
    });
    expect(await ruleRow(id)).toMatchObject({ is_active: false });
  });
});

describe('deleteRecurring', () => {
  it('deletes the rule and keeps the payments recorded against it', async () => {
    const id = await created();
    const payment = await pay(id, bank, '2027-01-31');
    expect(await actions.deleteRecurring({ id })).toEqual({
      ok: true,
      data: { id },
    });
    expect(await ruleRow(id)).toBeNull();
    const kept = await must(
      admin.from('transactions').select('*').eq('id', payment).single(),
    );
    expect(kept).toMatchObject({
      amount_minor: 1_500_000,
      occurred_on: '2027-01-10',
      recurring_transaction_id: null,
    });
    expect(invalidated()).toEqual(RECURRING_ROW());
  });
});

describe("another user's rule", () => {
  it('answers not_found to every action and is unchanged', async () => {
    const theirs = (
      await must(
        admin
          .from('recurring_transactions')
          .insert({
            user_id: other.id,
            account_id: theirBank,
            type: 'expense',
            amount_minor: 100,
            currency: 'PHP',
            frequency: 'monthly',
            start_on: '2026-08-31',
            next_on: '2027-01-31',
          })
          .select('id')
          .single(),
      )
    ).id;
    const before = await ruleRow(theirs);
    for (const id of [theirs, randomUUID()]) {
      expect(await actions.updateRecurring(rent({ id }))).toEqual(
        notFound('recurring'),
      );
      expect(await actions.pauseRecurring({ id })).toEqual(
        notFound('recurring'),
      );
      expect(await actions.resumeRecurring({ id })).toEqual(
        notFound('recurring'),
      );
      expect(await actions.deleteRecurring({ id })).toEqual(
        notFound('recurring'),
      );
    }
    expect(await ruleRow(theirs)).toEqual(before);
    expect(updateTag).not.toHaveBeenCalled();
  });
});

describe('listRecurring (M8-F04)', () => {
  const listed = async () => {
    const view = await listRecurring();
    if (!view) throw new Error('no view');
    return view;
  };

  it('lists the user’s own rules, soonest first, with what each needs', async () => {
    // Today is 15 January in Manila.
    const end = await created({ description: 'End' });
    const mid = await created({
      description: null,
      startOn: '2027-01-20',
      categoryId: bills,
    });
    const view = await listed();
    expect(view.today).toBe('2027-01-15');
    const mine = view.items.filter((i) => [end, mid].includes(i.rule.id));
    expect(mine.map((i) => [i.rule.id, i.nextUnpaidOn])).toEqual([
      [mid, '2027-01-20'],
      [end, '2027-01-31'],
    ]);
    // With no words of its own, it is called by its category.
    expect(mine[0]?.label).toBe(mine[0]?.category?.name);
    expect(mine[1]).toMatchObject({
      label: 'End',
      hasPayments: false,
      category: { id: bills },
      account: { currency: 'PHP', archived: false },
      rule: { amountMinor: 1_500_000, frequency: 'monthly', isActive: true },
    });
  });

  it('skips a paid date, and an old payment only locks the schedule', async () => {
    const id = await created();
    await pay(id, bank, '2026-12-31');
    const one = async () =>
      (await listed()).items.find((i) => i.rule.id === id);
    expect(await one()).toMatchObject({
      nextUnpaidOn: '2027-01-31',
      hasPayments: true,
    });
    await pay(id, bank, '2027-01-31');
    expect((await one())?.nextUnpaidOn).toBe('2027-02-28');
  });

  it('agrees with the timeline about a payment named earlier in the month', async () => {
    // The database takes any date; the app itself names only real ones.
    const id = await created();
    await pay(id, bank, '2027-01-05');
    const next = (await listed()).items.find((i) => i.rule.id === id);
    expect(next?.nextUnpaidOn).toBe('2027-02-28');
    const timeline = await getTimeline(60, {});
    expect(
      timeline?.result.days
        .flatMap((day) => day.events)
        .find((e) => e.sourceId.startsWith(id))?.date,
    ).toBe('2027-02-28');
  });

  it('keeps paused and finished ones, last and with no next date', async () => {
    const paused = await created({ description: 'Paused' });
    await actions.pauseRecurring({ id: paused });
    const finished = await created({
      description: 'Finished',
      endOn: '2026-12-31',
    });
    const active = await created({ description: 'Active' });
    const mine = (await listed()).items.filter((i) =>
      [paused, finished, active].includes(i.rule.id),
    );
    expect(mine.map((i) => [i.label, i.nextUnpaidOn, i.rule.isActive])).toEqual(
      [
        ['Active', '2027-01-31', true],
        ['Finished', null, true],
        ['Paused', null, false],
      ],
    );
  });

  it('never shows another user’s, and is null signed out', async () => {
    const id = await created();
    await signInAs(other.email);
    expect((await listed()).items.map((i) => i.rule.id)).not.toContain(id);
    jar.clear();
    expect(await listRecurring()).toBeNull();
    await signInAs(owner.email);
  });
});

describe('countRecurringByAccount (M8-F04)', () => {
  it('counts what a delete takes, paused and finished too, and only theirs', async () => {
    const mine = await account(owner.id);
    const empty = await account(owner.id);
    const theirs = await account(other.id);
    const rule = { accountId: mine, categoryId: null };
    await created(rule);
    await created({ ...rule, endOn: '2026-12-31' });
    const paused = await created(rule);
    await actions.pauseRecurring({ id: paused });
    await must(
      admin
        .from('recurring_transactions')
        .insert({
          user_id: other.id,
          account_id: theirs,
          type: 'expense',
          amount_minor: 100,
          currency: 'PHP',
          frequency: 'monthly',
          start_on: '2027-01-31',
        })
        .select('id'),
    );

    const counts = await countRecurringByAccount();
    expect(counts.get(mine)).toBe(3);
    expect(counts.has(empty)).toBe(false);
    expect(counts.has(theirs)).toBe(false);

    // The number is a promise: deleting the account takes exactly those.
    const before = await rulesOf(owner.id);
    await must(admin.from('accounts').delete().eq('id', mine).select('id'));
    expect(await rulesOf(owner.id)).toBe(before - 3);

    jar.clear();
    expect((await countRecurringByAccount()).size).toBe(0);
    await signInAs(owner.email);
  });
});
