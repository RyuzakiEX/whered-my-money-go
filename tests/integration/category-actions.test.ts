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
 * M3-B08: the category Server Actions against the local stack. The user
 * comes from the session; another user's category answers `not_found`,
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
const actions = await import('@/lib/server/actions/categories');
const { tags } = await import('@/lib/server/cache/tags');
const { CATEGORY_MESSAGES } = await import('@/lib/validation/categories');

const admin = createAdminClient();
const password = `pw-${randomUUID()}`;
const users: string[] = [];

async function createUser() {
  const email = `m3-b08-${randomUUID()}@example.test`;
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

/** A user-created category, inserted as the runner. */
async function category(
  userId: string,
  name: string,
  type: 'income' | 'expense' = 'expense',
) {
  const { data, error } = await admin
    .from('categories')
    .insert({ user_id: userId, name, type, icon: 'tag' })
    .select('id')
    .single();
  if (error) throw error;
  return data.id;
}

async function categoryRow(id: string) {
  const { data, error } = await admin
    .from('categories')
    .select('user_id, name, type, color, icon, is_default')
    .eq('id', id)
    .maybeSingle();
  if (error) throw error;
  return data;
}

/** An expense of `amount` minor units under `categoryId`, as the runner. */
async function expenseUnder(
  userId: string,
  accountId: string,
  categoryId: string,
  amount = 45000,
) {
  const { data, error } = await admin
    .from('transactions')
    .insert({
      user_id: userId,
      account_id: accountId,
      category_id: categoryId,
      amount_minor: amount,
      currency: 'PHP',
      type: 'expense',
      occurred_on: '2026-11-20',
    })
    .select('id')
    .single();
  if (error) throw error;
  return data.id;
}

let owner: { id: string; email: string };
let other: { id: string; email: string };
let wallet: string;
let food: string;
let otherFood: string;

beforeAll(async () => {
  owner = await createUser();
  other = await createUser();
  const { data, error } = await admin
    .from('accounts')
    .insert({
      user_id: owner.id,
      name: 'Wallet',
      type: 'cash',
      currency: 'PHP',
    })
    .select('id')
    .single();
  if (error) throw error;
  wallet = data.id;
  food = await seeded(owner.id, 'Food');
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

const CATEGORY_CHANGE_TAGS = [
  'transactions',
  'categories',
  'budgets',
  'dashboard',
] as const;

function expectInvalidated(userId: string) {
  expect(updateTag.mock.calls.map(([tag]) => tag as string).sort()).toEqual(
    CATEGORY_CHANGE_TAGS.map((name) => tags[name](userId)).sort(),
  );
}

const NOT_FOUND = {
  ok: false,
  error: { kind: 'not_found', entity: 'category' },
};

describe('createCategory', () => {
  it('creates a category for the session user and invalidates the category row', async () => {
    const result = await actions.createCategory({
      name: '  Coffee  ',
      type: 'expense',
      color: '#7C2D12',
      icon: 'coffee',
    });
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    expect(await categoryRow(result.data.id)).toEqual({
      user_id: owner.id,
      name: 'Coffee',
      type: 'expense',
      color: '#7C2D12',
      icon: 'coffee',
      is_default: false,
    });
    expectInvalidated(owner.id);
  });

  it('applies the default colour when none is given', async () => {
    const result = await actions.createCategory({
      name: 'Plain',
      type: 'income',
      icon: 'tag',
    });
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    expect((await categoryRow(result.data.id))?.color).toBe('#64748B');
  });

  it('maps a duplicate name to a field error naming the existing category, not the constraint', async () => {
    const result = await actions.createCategory({
      name: 'FOOD',
      type: 'expense',
      icon: 'tag',
    });
    expect(result).toEqual({
      ok: false,
      error: {
        kind: 'validation',
        fields: { name: [CATEGORY_MESSAGES.nameTaken('Food', 'expense')] },
      },
    });
    expect(JSON.stringify(result)).not.toContain('categories_unique_name');
    expect(updateTag).not.toHaveBeenCalled();
  });

  it('allows the same name under the other type', async () => {
    const result = await actions.createCategory({
      name: 'Food',
      type: 'income',
      icon: 'tag',
    });
    expect(result.ok).toBe(true);
  });

  it('refuses a submitted user_id or isDefault: ownership and defaults are not input', async () => {
    for (const extra of [{ user_id: other.id }, { isDefault: true }]) {
      const result = await actions.createCategory({
        name: `Sneaky ${randomUUID().slice(0, 8)}`,
        type: 'expense',
        icon: 'tag',
        ...extra,
      });
      expect(result).toMatchObject({
        ok: false,
        error: { kind: 'validation' },
      });
    }
    expect(updateTag).not.toHaveBeenCalled();
  });

  it('answers unauthenticated when signed out', async () => {
    jar.clear();
    expect(
      await actions.createCategory({ name: 'X', type: 'expense', icon: 'tag' }),
    ).toEqual({ ok: false, error: { kind: 'unauthenticated' } });
  });
});

describe('updateCategory', () => {
  it('renames and recolours a default category, which stays a default', async () => {
    const result = await actions.updateCategory({
      id: food,
      name: 'Food & drink',
      type: 'expense',
      color: '#B45309',
      icon: 'utensils',
    });
    expect(result).toEqual({ ok: true, data: { id: food } });
    expect(await categoryRow(food)).toMatchObject({
      name: 'Food & drink',
      color: '#B45309',
      is_default: true,
    });
    expectInvalidated(owner.id);
  });

  it('keeps the colour when none is given', async () => {
    const id = await category(
      owner.id,
      `Keep colour ${randomUUID().slice(0, 8)}`,
    );
    const before = await categoryRow(id);
    await actions.updateCategory({
      id,
      name: 'Kept colour',
      type: 'expense',
      icon: 'tag',
    });
    expect((await categoryRow(id))?.color).toBe(before?.color);
  });

  it('changes the type of a category no transaction uses', async () => {
    const id = await category(owner.id, 'Side gig');
    const result = await actions.updateCategory({
      id,
      name: 'Side gig',
      type: 'income',
      icon: 'briefcase',
    });
    expect(result).toEqual({ ok: true, data: { id } });
    expect((await categoryRow(id))?.type).toBe('income');
  });

  it('refuses to change the type of a category in use, and changes nothing', async () => {
    const id = await category(owner.id, 'Gifts');
    await expenseUnder(owner.id, wallet, id);
    const result = await actions.updateCategory({
      id,
      name: 'Gifts received',
      type: 'income',
      icon: 'gift',
    });
    expect(result).toEqual({
      ok: false,
      error: {
        kind: 'conflict',
        reason: 'category_in_use',
        message: CATEGORY_MESSAGES.typeLocked('expense'),
      },
    });
    // Not even the rename: the request was refused as a whole.
    expect(await categoryRow(id)).toMatchObject({
      name: 'Gifts',
      type: 'expense',
    });
    expect(updateTag).not.toHaveBeenCalled();
  });

  it('refuses to change the type of a category a budget uses, explaining the budget', async () => {
    const id = await category(owner.id, 'Budgeted hobby');
    const { error } = await admin.from('budgets').insert({
      user_id: owner.id,
      category_id: id,
      amount_minor: 100_000,
      currency: 'PHP',
      period_start: '2026-12-01',
    });
    if (error) throw error;
    const result = await actions.updateCategory({
      id,
      name: 'Budgeted hobby',
      type: 'income',
      icon: 'tag',
    });
    expect(result).toEqual({
      ok: false,
      error: {
        kind: 'conflict',
        reason: 'category_in_use',
        message: CATEGORY_MESSAGES.typeLockedByBudget('expense'),
      },
    });
    expect((await categoryRow(id))?.type).toBe('expense');
    expect(updateTag).not.toHaveBeenCalled();
  });

  it('refuses to change the type of a category a recurring rule uses, saying so', async () => {
    const id = await category(owner.id, 'Rent rule');
    const { error } = await admin.from('recurring_transactions').insert({
      user_id: owner.id,
      account_id: wallet,
      category_id: id,
      type: 'expense',
      amount_minor: 1_500_000,
      currency: 'PHP',
      frequency: 'monthly',
      start_on: '2026-12-01',
    });
    if (error) throw error;
    const result = await actions.updateCategory({
      id,
      name: 'Rent rule',
      type: 'income',
      icon: 'tag',
    });
    expect(result).toEqual({
      ok: false,
      error: {
        kind: 'conflict',
        reason: 'category_in_use',
        message: CATEGORY_MESSAGES.typeLockedByRule('expense'),
      },
    });
    expect((await categoryRow(id))?.type).toBe('expense');
  });

  it('still renames a category in use when the type stays', async () => {
    const id = await category(owner.id, 'Hobbies');
    await expenseUnder(owner.id, wallet, id);
    const result = await actions.updateCategory({
      id,
      name: 'Hobbies & crafts',
      type: 'expense',
      icon: 'palette',
    });
    expect(result).toEqual({ ok: true, data: { id } });
  });

  // The 2026-12-05 regression finding: the database itself now refuses, so a
  // signed-in user going around the action through PostgREST cannot
  // reclassify their history either.
  it('the database refuses the same type change sent straight through the API', async () => {
    const id = await category(owner.id, 'Pets');
    await expenseUnder(owner.id, wallet, id);
    const client = await createServerSupabaseClient();
    const { error } = await client
      .from('categories')
      .update({ type: 'income' })
      .eq('id', id);
    expect(error?.code).toBe('23514');
    expect((await categoryRow(id))?.type).toBe('expense');
  });

  it('maps a rename onto an existing name to a field error', async () => {
    const id = await category(
      owner.id,
      `Rename me ${randomUUID().slice(0, 8)}`,
    );
    const result = await actions.updateCategory({
      id,
      name: 'transportation',
      type: 'expense',
      icon: 'tag',
    });
    expect(result).toEqual({
      ok: false,
      error: {
        kind: 'validation',
        fields: {
          name: [CATEGORY_MESSAGES.nameTaken('Transportation', 'expense')],
        },
      },
    });
  });

  it('maps a type change onto a name the other type already has to a field error', async () => {
    const id = await category(owner.id, 'Salary', 'expense');
    const result = await actions.updateCategory({
      id,
      name: 'Salary',
      type: 'income',
      icon: 'tag',
    });
    expect(result).toEqual({
      ok: false,
      error: {
        kind: 'validation',
        fields: { name: [CATEGORY_MESSAGES.nameTaken('Salary', 'income')] },
      },
    });
  });

  it("answers not_found for another user's category and leaves it alone", async () => {
    const result = await actions.updateCategory({
      id: otherFood,
      name: 'Hijacked',
      type: 'expense',
      icon: 'tag',
    });
    expect(result).toEqual(NOT_FOUND);
    expect((await categoryRow(otherFood))?.name).toBe('Food');
    expect(updateTag).not.toHaveBeenCalled();
  });

  it('answers not_found for an id that does not exist, the same way', async () => {
    expect(
      await actions.updateCategory({
        id: randomUUID(),
        name: 'Ghost',
        type: 'expense',
        icon: 'tag',
      }),
    ).toEqual(NOT_FOUND);
  });
});

describe('deleteCategory', () => {
  it('refuses to delete a default category, with the reason, and keeps it', async () => {
    const transport = await seeded(owner.id, 'Transportation');
    const result = await actions.deleteCategory({ id: transport });
    expect(result).toEqual({
      ok: false,
      error: {
        kind: 'conflict',
        reason: 'default_category',
        message: CATEGORY_MESSAGES.defaultUndeletable,
      },
    });
    expect(await categoryRow(transport)).not.toBeNull();
    expect(updateTag).not.toHaveBeenCalled();
  });

  it('deletes an unused user-created category and invalidates the category row', async () => {
    const id = await category(owner.id, 'Short-lived');
    expect(await actions.deleteCategory({ id })).toEqual({
      ok: true,
      data: { id },
    });
    expect(await categoryRow(id)).toBeNull();
    expectInvalidated(owner.id);
  });

  it('uncategorises the transactions of a category in use, and changes nothing else about them', async () => {
    const id = await category(owner.id, 'Doomed');
    const first = await expenseUnder(owner.id, wallet, id, 12345);
    const second = await expenseUnder(owner.id, wallet, id, 678);
    const { data: before } = await admin
      .from('account_balances')
      .select('current_balance_minor')
      .eq('account_id', wallet)
      .single();

    expect(await actions.deleteCategory({ id })).toEqual({
      ok: true,
      data: { id },
    });

    const { data: rows, error } = await admin
      .from('transactions')
      .select('id, category_id, amount_minor, type, account_id')
      .in('id', [first, second])
      .order('amount_minor');
    if (error) throw error;
    expect(rows).toEqual([
      {
        id: second,
        category_id: null,
        amount_minor: 678,
        type: 'expense',
        account_id: wallet,
      },
      {
        id: first,
        category_id: null,
        amount_minor: 12345,
        type: 'expense',
        account_id: wallet,
      },
    ]);
    const { data: after } = await admin
      .from('account_balances')
      .select('current_balance_minor')
      .eq('account_id', wallet)
      .single();
    expect(after?.current_balance_minor).toBe(before?.current_balance_minor);
  });

  it("answers not_found for another user's category and leaves it alone", async () => {
    const theirs = await category(other.id, 'Theirs');
    expect(await actions.deleteCategory({ id: theirs })).toEqual(NOT_FOUND);
    expect(await categoryRow(theirs)).not.toBeNull();
    expect(updateTag).not.toHaveBeenCalled();
  });

  it('answers not_found for an id that does not exist, the same way', async () => {
    expect(await actions.deleteCategory({ id: randomUUID() })).toEqual(
      NOT_FOUND,
    );
  });

  it('refuses a malformed id as a validation error', async () => {
    expect(await actions.deleteCategory({ id: 'not-a-uuid' })).toEqual({
      ok: false,
      error: {
        kind: 'validation',
        fields: { id: [CATEGORY_MESSAGES.idInvalid] },
      },
    });
  });
});
