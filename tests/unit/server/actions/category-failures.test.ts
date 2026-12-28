import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest';

/**
 * The category actions' failure paths and check order (M3-B08). The happy and
 * ownership paths run against the real database in
 * tests/integration/category-actions.test.ts; these script what a live stack
 * will not produce on demand — an outage, a transaction landing between the
 * count and the write — and prove the action's own checks run before any
 * write, not only the database's.
 */

const getClaims = vi.fn();
/** Each query's result, in the order the action runs them. */
let results: { data?: unknown; count?: number | null; error: unknown }[] = [];
/** Every write method the action called, in order. */
let writes: string[] = [];

function query(): unknown {
  const next = () =>
    Promise.resolve(results.shift() ?? { data: null, error: null });
  const chain: Record<string, unknown> = {};
  for (const method of ['select', 'eq', 'is']) {
    chain[method] = () => chain;
  }
  for (const method of ['insert', 'update', 'delete']) {
    chain[method] = () => {
      writes.push(method);
      return chain;
    };
  }
  chain['single'] = next;
  chain['maybeSingle'] = next;
  chain['then'] = (resolve: (value: unknown) => unknown) =>
    next().then(resolve);
  return chain;
}

vi.mock('@/lib/server/supabase/server', () => ({
  createServerSupabaseClient: () =>
    Promise.resolve({ auth: { getClaims }, from: () => query() }),
}));
const updateTag = vi.fn();
vi.mock('next/cache', () => ({ updateTag }));

const actions = await import('@/lib/server/actions/categories');
const { CATEGORY_MESSAGES } = await import('@/lib/validation/categories');

const ID = '0b6f3a4e-8f1c-4c2a-9d3e-5a7b8c9d0e1f';
const update = {
  id: ID,
  name: 'Secret hobby',
  type: 'income',
  icon: 'tag',
};
const ownedExpense = {
  data: { type: 'expense', is_default: false },
  error: null,
};
const UNEXPECTED = {
  ok: false,
  error: { kind: 'unexpected', correlationId: expect.any(String) },
};
const TYPE_LOCKED = {
  ok: false,
  error: {
    kind: 'conflict',
    reason: 'category_in_use',
    message: CATEGORY_MESSAGES.typeLocked('expense'),
  },
};

const TYPE_LOCKED_BY_BUDGET = {
  ok: false,
  error: {
    kind: 'conflict',
    reason: 'category_in_use',
    message: CATEGORY_MESSAGES.typeLockedByBudget('expense'),
  },
};

let stderr: MockInstance<typeof console.error>;
beforeEach(() => {
  getClaims.mockReset();
  getClaims.mockResolvedValue({
    data: { claims: { sub: 'user-1' } },
    error: null,
  });
  results = [];
  writes = [];
  updateTag.mockClear();
  stderr = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
});

function logged(): string {
  return stderr.mock.calls.map(([line]) => String(line)).join('\n');
}

describe('the action checks before it writes', () => {
  // The trigger would also refuse this; the action must refuse it first, with
  // its explanation, and never attempt the update.
  it('refuses a type change on a category in use without attempting a write', async () => {
    results = [ownedExpense, { count: 2, error: null }];
    expect(await actions.updateCategory(update)).toEqual(TYPE_LOCKED);
    expect(writes).toEqual([]);
  });

  it('refuses a type change on a category a budget uses without attempting a write', async () => {
    results = [
      ownedExpense,
      { count: 0, error: null },
      { count: 1, error: null },
    ];
    expect(await actions.updateCategory(update)).toEqual(TYPE_LOCKED_BY_BUDGET);
    expect(writes).toEqual([]);
  });

  it('does not count transactions when the type is unchanged', async () => {
    results = [ownedExpense, { data: [{ id: ID }], error: null }];
    expect(
      await actions.updateCategory({ ...update, type: 'expense' }),
    ).toEqual({ ok: true, data: { id: ID } });
    expect(writes).toEqual(['update']);
  });

  it('refuses to delete a default category without attempting a write', async () => {
    results = [{ data: { type: 'expense', is_default: true }, error: null }];
    expect(await actions.deleteCategory({ id: ID })).toEqual({
      ok: false,
      error: {
        kind: 'conflict',
        reason: 'default_category',
        message: CATEGORY_MESSAGES.defaultUndeletable,
      },
    });
    expect(writes).toEqual([]);
  });

  it('answers unauthenticated before reading the input', async () => {
    getClaims.mockResolvedValue({ data: null, error: null });
    for (const run of [
      () => actions.createCategory(null),
      () => actions.updateCategory({ id: 'nope' }),
      () => actions.deleteCategory(42),
    ]) {
      expect(await run()).toEqual({
        ok: false,
        error: { kind: 'unauthenticated' },
      });
    }
  });
});

describe('when the database changes between the re-check and the write', () => {
  // The trigger's real message (captured from the local stack): the
  // constraint name travels in a field PostgREST does not return.
  it('a transaction filed under the category after the count gets the same conflict', async () => {
    results = [
      ownedExpense,
      { count: 0, error: null },
      { count: 0, error: null },
      {
        data: null,
        error: {
          code: '23514',
          message: `category type cannot change while transactions use it (category ${ID})`,
        },
      },
    ];
    expect(await actions.updateCategory(update)).toEqual(TYPE_LOCKED);
    expect(updateTag).not.toHaveBeenCalled();
  });

  it('a budget set on the category after the counts gets the budget conflict', async () => {
    results = [
      ownedExpense,
      { count: 0, error: null },
      { count: 0, error: null },
      {
        data: null,
        error: {
          code: '23514',
          message: `category type cannot change while budgets use it (category ${ID})`,
        },
      },
    ];
    expect(await actions.updateCategory(update)).toEqual(TYPE_LOCKED_BY_BUDGET);
    expect(updateTag).not.toHaveBeenCalled();
  });

  it('a recurring rule on the category gets the rule conflict', async () => {
    results = [
      ownedExpense,
      { count: 0, error: null },
      { count: 0, error: null },
      {
        data: null,
        error: {
          code: '23514',
          message: `category type cannot change while recurring rules use it (category ${ID})`,
        },
      },
    ];
    expect(await actions.updateCategory(update)).toEqual({
      ok: false,
      error: {
        kind: 'conflict',
        reason: 'category_in_use',
        message: CATEGORY_MESSAGES.typeLockedByRule('expense'),
      },
    });
    expect(updateTag).not.toHaveBeenCalled();
  });

  it('an update whose row vanished answers not_found', async () => {
    results = [
      ownedExpense,
      { count: 0, error: null },
      { count: 0, error: null },
      { data: [], error: null },
    ];
    expect(await actions.updateCategory(update)).toEqual({
      ok: false,
      error: { kind: 'not_found', entity: 'category' },
    });
    expect(updateTag).not.toHaveBeenCalled();
  });

  it('a delete whose row vanished answers not_found', async () => {
    results = [ownedExpense, { data: [], error: null }];
    expect(await actions.deleteCategory({ id: ID })).toEqual({
      ok: false,
      error: { kind: 'not_found', entity: 'category' },
    });
    expect(updateTag).not.toHaveBeenCalled();
  });

  it('some other check violation is unexpected, not a guess', async () => {
    results = [
      ownedExpense,
      { count: 0, error: null },
      { count: 0, error: null },
      {
        data: null,
        error: {
          code: '23514',
          message:
            'new row for relation "categories" violates check constraint "categories_color_hex"',
        },
      },
    ];
    expect(await actions.updateCategory(update)).toEqual(UNEXPECTED);
  });
});

describe('no raw Postgres error text reaches the caller', () => {
  const outage = {
    data: null,
    error: {
      code: '57014',
      message: 'canceling statement due to statement timeout: Secret hobby',
    },
  };

  it.each([
    [
      'createCategory, on the write',
      () => {
        results = [outage];
        return actions.createCategory({
          name: 'Secret hobby',
          type: 'expense',
          icon: 'tag',
        });
      },
    ],
    [
      'updateCategory, on the re-check',
      () => {
        results = [outage];
        return actions.updateCategory(update);
      },
    ],
    [
      'updateCategory, on the count',
      () => {
        results = [ownedExpense, outage];
        return actions.updateCategory(update);
      },
    ],
    [
      'deleteCategory, on the delete',
      () => {
        results = [ownedExpense, outage];
        return actions.deleteCategory({ id: ID });
      },
    ],
  ] as const)(
    '%s answers unexpected with a correlation id only',
    async (_, run) => {
      const result = await run();
      expect(result).toEqual(UNEXPECTED);
      const text = JSON.stringify(result);
      expect(text).not.toContain('canceling');
      expect(text).not.toContain('Secret');
      // The log keeps the code for diagnosis, but never the name.
      expect(logged()).toContain('57014');
      expect(logged()).not.toContain('Secret');
      expect(updateTag).not.toHaveBeenCalled();
    },
  );

  it('an Auth outage answers unexpected, not unauthenticated', async () => {
    getClaims.mockResolvedValue({
      data: null,
      error: { code: 'unexpected_failure', message: 'JWKS fetch failed' },
    });
    expect(
      await actions.createCategory({ name: 'X', type: 'expense', icon: 'tag' }),
    ).toEqual(UNEXPECTED);
    expect(logged()).toContain('category.auth_failed');
    expect(logged()).not.toContain('JWKS fetch failed');
  });
});
