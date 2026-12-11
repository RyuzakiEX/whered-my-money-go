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
 * M5-B05: the budget Server Actions against the local stack. The user comes
 * from the session; the category is re-verified as the user's own and an
 * expense category; another user's budget or category answers `not_found`,
 * exactly like an id that never existed.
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
const actions = await import('@/lib/server/actions/budgets');
const { tags } = await import('@/lib/server/cache/tags');
const { BUDGET_MESSAGES } = await import('@/lib/validation/budgets');
const { AMOUNT_MESSAGES } = await import('@/lib/validation/money');
const { budgetPeriodOf, shiftPeriod } =
  await import('@/lib/core/budgets/period');
const { todayIn } = await import('@/lib/utils/today');

// The profile's timezone is Asia/Manila (the default), so its months are
// the writable window's: this month and next.
const THIS_MONTH = budgetPeriodOf(todayIn('Asia/Manila')).periodStart;
const NEXT_MONTH = shiftPeriod(THIS_MONTH, 1);
const LAST_MONTH = shiftPeriod(THIS_MONTH, -1);

const admin = createAdminClient();
const password = `pw-${randomUUID()}`;
const users: string[] = [];

async function createUser() {
  const email = `m5-b05-${randomUUID()}@example.test`;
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

/** A seeded default category's id. */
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

async function budgetRow(id: string) {
  const { data, error } = await admin
    .from('budgets')
    .select(
      'user_id, category_id, amount_minor, currency, period, period_start',
    )
    .eq('id', id)
    .maybeSingle();
  if (error) throw error;
  return data;
}

/** A budget inserted as the runner, bypassing the action. */
async function budget(
  userId: string,
  categoryId: string,
  periodStart = '2026-12-01',
  amountMinor = 500_000,
  currency = 'PHP',
) {
  const { data, error } = await admin
    .from('budgets')
    .insert({
      user_id: userId,
      category_id: categoryId,
      amount_minor: amountMinor,
      currency,
      period_start: periodStart,
    })
    .select('id')
    .single();
  if (error) throw error;
  return data.id;
}

let freshCount = 0;
/** A new expense category of the owner's, so each test budgets its own. */
async function fresh() {
  freshCount += 1;
  const { data, error } = await admin
    .from('categories')
    .insert({
      user_id: owner.id,
      name: `Budget test ${String(freshCount)}`,
      type: 'expense',
      icon: 'tag',
    })
    .select('id')
    .single();
  if (error) throw error;
  return data.id;
}

let owner: { id: string; email: string };
let other: { id: string; email: string };
let food: string;
let transport: string;
let salary: string;
let shopping: string;
let otherFood: string;

beforeAll(async () => {
  owner = await createUser();
  other = await createUser();
  food = await seeded(owner.id, 'Food');
  transport = await seeded(owner.id, 'Transportation');
  salary = await seeded(owner.id, 'Salary');
  shopping = await seeded(owner.id, 'Shopping');
  otherFood = await seeded(other.id, 'Food');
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

/** budgets and dashboard — never sts (state-and-caching.md). */
function expectInvalidated(userId: string) {
  const invalidated = updateTag.mock.calls.map(([tag]) => tag as string);
  expect(invalidated.sort()).toEqual(
    [tags.budgets(userId), tags.dashboard(userId)].sort(),
  );
  expect(invalidated).not.toContain(tags.sts(userId));
}

const BUDGET_NOT_FOUND = {
  ok: false,
  error: { kind: 'not_found', entity: 'budget' },
};
const CATEGORY_NOT_FOUND = {
  ok: false,
  error: { kind: 'not_found', entity: 'category' },
};
const fieldError = (field: string, message: string) => ({
  ok: false,
  error: { kind: 'validation', fields: { [field]: [message] } },
});

describe('createBudget', () => {
  it('creates a budget for the session user in the profile currency', async () => {
    const result = await actions.createBudget({
      categoryId: food,
      amount: '10,000',
      periodStart: NEXT_MONTH,
    });
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    expect(await budgetRow(result.data.id)).toEqual({
      user_id: owner.id,
      category_id: food,
      amount_minor: 1_000_000,
      currency: 'PHP',
      period: 'monthly',
      period_start: NEXT_MONTH,
    });
    expectInvalidated(owner.id);
  });

  it('maps a duplicate to a friendly field error, not the constraint name', async () => {
    await budget(owner.id, transport, THIS_MONTH);
    const result = await actions.createBudget({
      categoryId: transport,
      amount: '4,000',
      periodStart: THIS_MONTH,
    });
    expect(result).toEqual(fieldError('categoryId', BUDGET_MESSAGES.duplicate));
    expect(JSON.stringify(result)).not.toContain('budgets_unique_period');
    expect(updateTag).not.toHaveBeenCalled();
  });

  it('refuses an income category, before the database has to', async () => {
    const result = await actions.createBudget({
      categoryId: salary,
      amount: '1,000',
      periodStart: THIS_MONTH,
    });
    expect(result).toEqual(
      fieldError('categoryId', BUDGET_MESSAGES.categoryNotExpense),
    );
    const { count } = await admin
      .from('budgets')
      .select('id', { count: 'exact', head: true })
      .eq('category_id', salary);
    expect(count).toBe(0);
  });

  it("answers not_found for another user's category — not forbidden — and writes nothing", async () => {
    const result = await actions.createBudget({
      categoryId: otherFood,
      amount: '1,000',
      periodStart: THIS_MONTH,
    });
    expect(result).toEqual(CATEGORY_NOT_FOUND);
    const { count } = await admin
      .from('budgets')
      .select('id', { count: 'exact', head: true })
      .eq('category_id', otherFood);
    expect(count).toBe(0);
  });

  it('answers not_found for a category that does not exist, the same way', async () => {
    expect(
      await actions.createBudget({
        categoryId: randomUUID(),
        amount: '1,000',
        periodStart: THIS_MONTH,
      }),
    ).toEqual(CATEGORY_NOT_FOUND);
  });

  it('refuses an archived category', async () => {
    const { data, error } = await admin
      .from('categories')
      .insert({
        user_id: owner.id,
        name: 'Old hobby',
        type: 'expense',
        icon: 'tag',
        archived_at: new Date().toISOString(),
      })
      .select('id')
      .single();
    if (error) throw error;
    expect(
      await actions.createBudget({
        categoryId: data.id,
        amount: '1,000',
        periodStart: THIS_MONTH,
      }),
    ).toEqual(fieldError('categoryId', BUDGET_MESSAGES.categoryArchived));
  });

  it('refuses zero against the amount field', async () => {
    expect(
      await actions.createBudget({
        categoryId: food,
        amount: '0',
        periodStart: THIS_MONTH,
      }),
    ).toEqual(fieldError('amount', AMOUNT_MESSAGES.notPositive));
  });

  it('refuses a submitted user_id or currency: neither is input', async () => {
    for (const extra of [{ user_id: other.id }, { currency: 'USD' }]) {
      const result = await actions.createBudget({
        categoryId: shopping,
        amount: '1,000',
        periodStart: THIS_MONTH,
        ...extra,
      });
      expect(result.ok).toBe(false);
    }
    const { count } = await admin
      .from('budgets')
      .select('id', { count: 'exact', head: true })
      .eq('category_id', shopping);
    expect(count).toBe(0);
  });

  it('answers unauthenticated when signed out', async () => {
    jar.clear();
    expect(
      await actions.createBudget({
        categoryId: food,
        amount: '1,000',
        periodStart: THIS_MONTH,
      }),
    ).toEqual({ ok: false, error: { kind: 'unauthenticated' } });
  });
});

describe('updateBudget', () => {
  it('changes the amount and invalidates budgets and dashboard', async () => {
    const category = await fresh();
    const id = await budget(owner.id, category, THIS_MONTH);
    const result = await actions.updateBudget({
      id,
      categoryId: category,
      amount: '12,500.50',
    });
    expect(result).toEqual({ ok: true, data: { id } });
    expect(await budgetRow(id)).toMatchObject({
      amount_minor: 1_250_050,
      period_start: THIS_MONTH,
    });
    expectInvalidated(owner.id);
  });

  it('moves the budget to another expense category', async () => {
    const id = await budget(owner.id, await fresh(), THIS_MONTH);
    const target = await fresh();
    expect(
      await actions.updateBudget({ id, categoryId: target, amount: '100' }),
    ).toEqual({ ok: true, data: { id } });
    expect((await budgetRow(id))?.category_id).toBe(target);
  });

  it('maps a move onto a category already budgeted that month to the duplicate message', async () => {
    const source = await fresh();
    const taken = await fresh();
    const id = await budget(owner.id, source, NEXT_MONTH);
    await budget(owner.id, taken, NEXT_MONTH);
    expect(
      await actions.updateBudget({ id, categoryId: taken, amount: '100' }),
    ).toEqual(fieldError('categoryId', BUDGET_MESSAGES.duplicate));
    expect((await budgetRow(id))?.category_id).toBe(source);
  });

  it('refuses a move to an income category', async () => {
    const id = await budget(owner.id, await fresh(), THIS_MONTH);
    expect(
      await actions.updateBudget({ id, categoryId: salary, amount: '100' }),
    ).toEqual(fieldError('categoryId', BUDGET_MESSAGES.categoryNotExpense));
  });

  it("answers not_found for a move to another user's category, and changes nothing", async () => {
    const category = await fresh();
    const id = await budget(owner.id, category, THIS_MONTH);
    expect(
      await actions.updateBudget({ id, categoryId: otherFood, amount: '100' }),
    ).toEqual(CATEGORY_NOT_FOUND);
    expect((await budgetRow(id))?.category_id).toBe(category);
  });

  it("answers not_found for another user's budget, and leaves it alone", async () => {
    const theirs = await budget(other.id, otherFood, THIS_MONTH, 777);
    expect(
      await actions.updateBudget({
        id: theirs,
        categoryId: food,
        amount: '1',
      }),
    ).toEqual(BUDGET_NOT_FOUND);
    expect((await budgetRow(theirs))?.amount_minor).toBe(777);
  });

  it('parses the amount in the budget’s own currency', async () => {
    const category = await fresh();
    const id = await budget(owner.id, category, THIS_MONTH, 5000, 'JPY');
    expect(
      await actions.updateBudget({ id, categoryId: category, amount: '15.5' }),
    ).toEqual(fieldError('amount', AMOUNT_MESSAGES.too_many_decimals('JPY')));
    expect(
      await actions.updateBudget({ id, categoryId: category, amount: '6000' }),
    ).toEqual({ ok: true, data: { id } });
    expect(await budgetRow(id)).toMatchObject({
      amount_minor: 6000,
      currency: 'JPY',
    });
  });

  it('refuses a change of month: periodStart is not an update field', async () => {
    const category = await fresh();
    const id = await budget(owner.id, category, THIS_MONTH);
    const result = await actions.updateBudget({
      id,
      categoryId: category,
      amount: '1',
      periodStart: NEXT_MONTH,
    });
    expect(result.ok).toBe(false);
    expect((await budgetRow(id))?.period_start).toBe(THIS_MONTH);
  });
});

describe('deleteBudget', () => {
  it('deletes the budget and invalidates budgets and dashboard', async () => {
    const id = await budget(owner.id, await fresh(), THIS_MONTH);
    expect(await actions.deleteBudget({ id })).toEqual({
      ok: true,
      data: { id },
    });
    expect(await budgetRow(id)).toBeNull();
    expectInvalidated(owner.id);
  });

  it("answers not_found for another user's budget, and leaves it alone", async () => {
    const theirs = await budget(other.id, otherFood, NEXT_MONTH);
    expect(await actions.deleteBudget({ id: theirs })).toEqual(
      BUDGET_NOT_FOUND,
    );
    expect(await budgetRow(theirs)).not.toBeNull();
  });

  it('answers not_found for an id that does not exist, the same way', async () => {
    expect(await actions.deleteBudget({ id: randomUUID() })).toEqual(
      BUDGET_NOT_FOUND,
    );
  });

  it('refuses a malformed id as a validation error', async () => {
    const result = await actions.deleteBudget({ id: 'nope' });
    expect(result).toEqual(fieldError('id', BUDGET_MESSAGES.idInvalid));
  });
});

describe('the writable window (M5-B06)', () => {
  it('refuses a budget more than one month ahead', async () => {
    const result = await actions.createBudget({
      categoryId: shopping,
      amount: '1,000',
      periodStart: shiftPeriod(THIS_MONTH, 2),
    });
    expect(result).toEqual(
      fieldError('periodStart', BUDGET_MESSAGES.periodTooFar),
    );
    expect(updateTag).not.toHaveBeenCalled();
  });

  it('refuses to change or delete a budget in a month that is over', async () => {
    const category = await fresh();
    const id = await budget(owner.id, category, LAST_MONTH, 4_000);
    const closed = {
      ok: false,
      error: {
        kind: 'conflict',
        reason: 'period_closed',
        message: BUDGET_MESSAGES.periodClosedForChanges,
      },
    };
    expect(
      await actions.updateBudget({ id, categoryId: category, amount: '1' }),
    ).toEqual(closed);
    expect(
      await actions.updateBudget({
        id,
        categoryId: await fresh(),
        amount: '1',
      }),
    ).toEqual(closed);
    expect(await actions.deleteBudget({ id })).toEqual(closed);
    expect(await budgetRow(id)).toMatchObject({
      category_id: category,
      amount_minor: 4_000,
    });
    expect(updateTag).not.toHaveBeenCalled();
  });

  it('refuses a new budget in a month that is over', async () => {
    expect(
      await actions.createBudget({
        categoryId: shopping,
        amount: '1,000',
        periodStart: LAST_MONTH,
      }),
    ).toEqual(fieldError('periodStart', BUDGET_MESSAGES.periodClosed));
  });
});

describe('copyBudgetsFromPeriod', () => {
  let copier: { id: string; email: string };
  let copierFood: string;
  let copierTransport: string;
  let copierShopping: string;
  let retired: string;

  beforeAll(async () => {
    copier = await createUser();
    copierFood = await seeded(copier.id, 'Food');
    copierTransport = await seeded(copier.id, 'Transportation');
    copierShopping = await seeded(copier.id, 'Shopping');
    const { data, error } = await admin
      .from('categories')
      .insert({
        user_id: copier.id,
        name: 'Retired',
        type: 'expense',
        icon: 'tag',
      })
      .select('id')
      .single();
    if (error) throw error;
    retired = data.id;

    // Last month: four budgets, only one of which can be copied.
    await budget(copier.id, copierFood, LAST_MONTH, 1_000_000);
    await budget(copier.id, copierTransport, LAST_MONTH, 400_000);
    await budget(copier.id, copierShopping, LAST_MONTH, 50_000, 'USD');
    await budget(copier.id, retired, LAST_MONTH, 30_000);
    await admin
      .from('categories')
      .update({ archived_at: new Date().toISOString() })
      .eq('id', retired);
    // This month already budgets Transportation, differently.
    await budget(copier.id, copierTransport, THIS_MONTH, 999);
  });

  beforeEach(async () => {
    await signInAs(copier.email);
  });

  async function amounts(periodStart: string) {
    const { data, error } = await admin
      .from('budgets')
      .select('category_id, amount_minor, currency')
      .eq('user_id', copier.id)
      .eq('period_start', periodStart);
    if (error) throw error;
    return new Map(data.map((r) => [r.category_id, r]));
  }

  it('copies last month into this one, skipping what it cannot or need not copy', async () => {
    const result = await actions.copyBudgetsFromPeriod({
      fromPeriodStart: LAST_MONTH,
      toPeriodStart: THIS_MONTH,
    });
    // Food copied; Transportation already budgeted, Shopping in USD, and the
    // archived category skipped.
    expect(result).toEqual({ ok: true, data: { copied: 1, skipped: 3 } });
    const now = await amounts(THIS_MONTH);
    expect(now.get(copierFood)).toEqual({
      category_id: copierFood,
      amount_minor: 1_000_000,
      currency: 'PHP',
    });
    // The existing budget is kept, not overwritten.
    expect(now.get(copierTransport)?.amount_minor).toBe(999);
    expect(now.has(copierShopping)).toBe(false);
    expect(now.has(retired)).toBe(false);
    expectInvalidated(copier.id);
  });

  it('is idempotent: a second run copies nothing', async () => {
    const before = await amounts(THIS_MONTH);
    expect(
      await actions.copyBudgetsFromPeriod({
        fromPeriodStart: LAST_MONTH,
        toPeriodStart: THIS_MONTH,
      }),
    ).toEqual({ ok: true, data: { copied: 0, skipped: 4 } });
    expect(await amounts(THIS_MONTH)).toEqual(before);
  });

  it('copies into next month too', async () => {
    expect(
      await actions.copyBudgetsFromPeriod({
        fromPeriodStart: THIS_MONTH,
        toPeriodStart: NEXT_MONTH,
      }),
    ).toEqual({ ok: true, data: { copied: 2, skipped: 0 } });
  });

  it('refuses a target in the past or more than a month ahead, writing nothing', async () => {
    expect(
      await actions.copyBudgetsFromPeriod({
        fromPeriodStart: THIS_MONTH,
        toPeriodStart: LAST_MONTH,
      }),
    ).toEqual(fieldError('toPeriodStart', BUDGET_MESSAGES.periodClosed));
    expect(
      await actions.copyBudgetsFromPeriod({
        fromPeriodStart: THIS_MONTH,
        toPeriodStart: shiftPeriod(THIS_MONTH, 2),
      }),
    ).toEqual(fieldError('toPeriodStart', BUDGET_MESSAGES.periodTooFar));
    expect((await amounts(shiftPeriod(THIS_MONTH, 2))).size).toBe(0);
  });

  it('refuses copying a month onto itself', async () => {
    expect(
      await actions.copyBudgetsFromPeriod({
        fromPeriodStart: THIS_MONTH,
        toPeriodStart: THIS_MONTH,
      }),
    ).toEqual(fieldError('fromPeriodStart', BUDGET_MESSAGES.copySamePeriod));
  });

  it('refuses a month onto itself in SQL too, for a direct API call', async () => {
    const client = await createServerSupabaseClient();
    const { error } = await client.rpc('copy_budgets', {
      p_from: THIS_MONTH,
      p_to: THIS_MONTH,
      p_currency: 'PHP',
    });
    expect(error?.code).toBe('22023');
  });

  it("copies only the caller's own budgets: another user gets nothing of the copier's", async () => {
    const stranger = await createUser();
    await signInAs(stranger.email);
    expect(
      await actions.copyBudgetsFromPeriod({
        fromPeriodStart: LAST_MONTH,
        toPeriodStart: NEXT_MONTH,
      }),
    ).toEqual({ ok: true, data: { copied: 0, skipped: 0 } });
    const { count } = await admin
      .from('budgets')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', stranger.id);
    expect(count).toBe(0);
  });

  it('answers unauthenticated when signed out', async () => {
    jar.clear();
    expect(
      await actions.copyBudgetsFromPeriod({
        fromPeriodStart: LAST_MONTH,
        toPeriodStart: THIS_MONTH,
      }),
    ).toEqual({ ok: false, error: { kind: 'unauthenticated' } });
  });
});
