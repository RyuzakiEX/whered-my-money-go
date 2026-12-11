import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest';

/**
 * The budget actions' check order and failure paths (M5-B05). The happy and
 * ownership paths run against the real database in
 * tests/integration/budget-actions.test.ts; these prove the action's own
 * category re-check runs before any write — not only the database's — and
 * script what a live stack will not produce on demand.
 */

const getClaims = vi.fn();
/** Each query's result, in the order the action runs them. */
let results: { data?: unknown; error: unknown }[] = [];
/** Every write method the action called, in order. */
let writes: string[] = [];

function query(): unknown {
  const next = () =>
    Promise.resolve(results.shift() ?? { data: null, error: null });
  const chain: Record<string, unknown> = {};
  for (const method of ['select', 'eq']) {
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
    Promise.resolve({
      auth: { getClaims },
      from: () => query(),
      rpc: () =>
        Promise.resolve(results.shift() ?? { data: null, error: null }),
    }),
}));
const updateTag = vi.fn();
vi.mock('next/cache', () => ({ updateTag }));

const actions = await import('@/lib/server/actions/budgets');
const { BUDGET_MESSAGES } = await import('@/lib/validation/budgets');
const { budgetPeriodOf } = await import('@/lib/core/budgets/period');
const { todayIn } = await import('@/lib/utils/today');

/** This month in the profile's timezone: inside the writable window. */
const THIS_MONTH = budgetPeriodOf(todayIn('Asia/Manila')).periodStart;

const ID = '0b6f3a4e-8f1c-4c2a-9d3e-5a7b8c9d0e1f';
const CATEGORY = '5c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f';
const create = {
  categoryId: CATEGORY,
  amount: '1,000',
  periodStart: THIS_MONTH,
};
const profile = {
  data: { currency: 'PHP', timezone: 'Asia/Manila' },
  error: null,
};
const expenseCategory = {
  data: { type: 'expense', archived_at: null },
  error: null,
};
const fieldError = (field: string, message: string) => ({
  ok: false,
  error: { kind: 'validation', fields: { [field]: [message] } },
});
const PERIOD_CLOSED = {
  ok: false,
  error: {
    kind: 'conflict',
    reason: 'period_closed',
    message: BUDGET_MESSAGES.periodClosedForChanges,
  },
};
const UNEXPECTED = {
  ok: false,
  error: { kind: 'unexpected', correlationId: expect.any(String) },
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

describe('the action checks the category before it writes', () => {
  it('refuses an income category without attempting the insert', async () => {
    results = [
      profile,
      { data: { type: 'income', archived_at: null }, error: null },
    ];
    expect(await actions.createBudget(create)).toEqual(
      fieldError('categoryId', BUDGET_MESSAGES.categoryNotExpense),
    );
    expect(writes).toEqual([]);
  });

  it('answers not_found for a category it cannot see, without attempting the insert', async () => {
    results = [profile, { data: null, error: null }];
    expect(await actions.createBudget(create)).toEqual({
      ok: false,
      error: { kind: 'not_found', entity: 'category' },
    });
    expect(writes).toEqual([]);
  });

  it('refuses a move to an income category without attempting the update', async () => {
    results = [
      {
        data: {
          category_id: CATEGORY,
          currency: 'PHP',
          period_start: THIS_MONTH,
        },
        error: null,
      },
      profile,
      { data: { type: 'income', archived_at: null }, error: null },
    ];
    expect(
      await actions.updateBudget({ id: ID, categoryId: CATEGORY, amount: '1' }),
    ).toEqual(fieldError('categoryId', BUDGET_MESSAGES.categoryNotExpense));
    expect(writes).toEqual([]);
  });

  it('keeps a budget on its archived category, but will not move one onto another', async () => {
    const archived = {
      data: { type: 'expense', archived_at: '2026-11-01T00:00:00Z' },
      error: null,
    };
    results = [
      {
        data: {
          category_id: CATEGORY,
          currency: 'PHP',
          period_start: THIS_MONTH,
        },
        error: null,
      },
      profile,
      archived,
      { data: [{ id: ID }], error: null },
    ];
    expect(
      await actions.updateBudget({ id: ID, categoryId: CATEGORY, amount: '1' }),
    ).toEqual({ ok: true, data: { id: ID } });

    results = [
      {
        data: { category_id: ID, currency: 'PHP', period_start: THIS_MONTH },
        error: null,
      },
      profile,
      archived,
    ];
    expect(
      await actions.updateBudget({ id: ID, categoryId: CATEGORY, amount: '1' }),
    ).toEqual(fieldError('categoryId', BUDGET_MESSAGES.categoryArchived));
  });

  it("refuses to change a past month's budget without attempting the update", async () => {
    results = [
      {
        data: {
          category_id: CATEGORY,
          currency: 'PHP',
          period_start: '2020-01-01',
        },
        error: null,
      },
      profile,
    ];
    expect(
      await actions.updateBudget({ id: ID, categoryId: CATEGORY, amount: '1' }),
    ).toEqual(PERIOD_CLOSED);
    expect(writes).toEqual([]);
  });

  it("refuses to delete a past month's budget without attempting the delete", async () => {
    results = [
      {
        data: {
          category_id: CATEGORY,
          currency: 'PHP',
          period_start: '2020-01-01',
        },
        error: null,
      },
      profile,
    ];
    expect(await actions.deleteBudget({ id: ID })).toEqual(PERIOD_CLOSED);
    expect(writes).toEqual([]);
  });

  it('deletes a budget even when the profile currency is unreadable: only the timezone matters', async () => {
    results = [
      {
        data: {
          category_id: CATEGORY,
          currency: 'PHP',
          period_start: THIS_MONTH,
        },
        error: null,
      },
      { data: { currency: 'XXX', timezone: 'Asia/Manila' }, error: null },
      { data: [{ id: ID }], error: null },
    ];
    expect(await actions.deleteBudget({ id: ID })).toEqual({
      ok: true,
      data: { id: ID },
    });
  });

  it('refuses to change a budget beyond next month, as the page shows it read-only', async () => {
    results = [
      {
        data: {
          category_id: CATEGORY,
          currency: 'PHP',
          period_start: '2099-01-01',
        },
        error: null,
      },
      profile,
    ];
    expect(await actions.deleteBudget({ id: ID })).toEqual({
      ok: false,
      error: {
        kind: 'conflict',
        reason: 'period_closed',
        message: BUDGET_MESSAGES.periodTooFar,
      },
    });
    expect(writes).toEqual([]);
  });

  it('reads a timezone the runtime does not know as the default zone, as the pages do', async () => {
    // Asia/Manila's month is writable, so the action carries on to the
    // category check rather than failing on the zone.
    results = [
      { data: { currency: 'PHP', timezone: 'Not/AZone' }, error: null },
      { data: { type: 'income', archived_at: null }, error: null },
    ];
    expect(await actions.createBudget(create)).toEqual(
      fieldError('categoryId', BUDGET_MESSAGES.categoryNotExpense),
    );
    expect(writes).toEqual([]);
  });

  it('answers unauthenticated before reading the input', async () => {
    getClaims.mockResolvedValue({ data: null, error: null });
    for (const run of [
      () => actions.createBudget(null),
      () => actions.updateBudget({ id: 'nope' }),
      () => actions.deleteBudget(42),
    ]) {
      expect(await run()).toEqual({
        ok: false,
        error: { kind: 'unauthenticated' },
      });
    }
  });
});

describe('when the database refuses the write', () => {
  it('maps the expense-only trigger, after a type change in between, to the field error', async () => {
    results = [
      profile,
      expenseCategory,
      {
        data: null,
        error: {
          code: '23514',
          message: `a budget needs an expense category; category ${CATEGORY} is income`,
        },
      },
    ];
    expect(await actions.createBudget(create)).toEqual(
      fieldError('categoryId', BUDGET_MESSAGES.categoryNotExpense),
    );
  });

  it('maps the unique constraint to the duplicate message', async () => {
    results = [
      profile,
      expenseCategory,
      {
        data: null,
        error: {
          code: '23505',
          message:
            'duplicate key value violates unique constraint "budgets_unique_period"',
        },
      },
    ];
    expect(await actions.createBudget(create)).toEqual(
      fieldError('categoryId', BUDGET_MESSAGES.duplicate),
    );
  });

  it('names a category deleted between the check and the write', async () => {
    results = [
      profile,
      expenseCategory,
      { data: null, error: { code: '42501', message: 'row-level security' } },
      { data: null, error: null },
    ];
    expect(await actions.createBudget(create)).toEqual({
      ok: false,
      error: { kind: 'not_found', entity: 'category' },
    });
  });

  it('answers unexpected for anything else, logging the code but never the message', async () => {
    results = [
      profile,
      expenseCategory,
      { data: null, error: { code: '08006', message: 'secret driver detail' } },
    ];
    expect(await actions.createBudget(create)).toEqual(UNEXPECTED);
    expect(logged()).toContain('08006');
    expect(logged()).not.toContain('secret driver detail');
    expect(updateTag).not.toHaveBeenCalled();
  });

  it('answers unexpected when the profile cannot be read', async () => {
    results = [{ data: null, error: { code: '57014', message: 'timeout' } }];
    expect(await actions.createBudget(create)).toEqual(UNEXPECTED);
    expect(writes).toEqual([]);
  });

  it('answers not_found for an update whose row vanished', async () => {
    results = [
      {
        data: {
          category_id: CATEGORY,
          currency: 'PHP',
          period_start: THIS_MONTH,
        },
        error: null,
      },
      profile,
      expenseCategory,
      { data: [], error: null },
    ];
    expect(
      await actions.updateBudget({ id: ID, categoryId: CATEGORY, amount: '1' }),
    ).toEqual({ ok: false, error: { kind: 'not_found', entity: 'budget' } });
  });

  it('never logs an amount beside the user', async () => {
    results = [
      profile,
      expenseCategory,
      { data: null, error: { code: '08006', message: 'x' } },
    ];
    await actions.createBudget({ ...create, amount: '98,765.43' });
    expect(logged()).not.toMatch(/98765|98,765|9876543/);
  });
});

describe('copyBudgetsFromPeriod', () => {
  const copy = {
    fromPeriodStart: budgetPeriodOf('2026-01-15').periodStart,
    toPeriodStart: THIS_MONTH,
  };

  it('reports the counts the function returns', async () => {
    results = [profile, { data: { copied: 3, skipped: 1 }, error: null }];
    expect(await actions.copyBudgetsFromPeriod(copy)).toEqual({
      ok: true,
      data: { copied: 3, skipped: 1 },
    });
  });

  it('answers unexpected when the copy fails, logging only the code', async () => {
    results = [
      profile,
      { data: null, error: { code: '40001', message: 'serialization detail' } },
    ];
    expect(await actions.copyBudgetsFromPeriod(copy)).toEqual(UNEXPECTED);
    expect(logged()).toContain('40001');
    expect(logged()).not.toContain('serialization detail');
    expect(updateTag).not.toHaveBeenCalled();
  });

  it('answers unexpected for a result it cannot read, rather than guessing counts', async () => {
    results = [profile, { data: { copied: -1 }, error: null }];
    expect(await actions.copyBudgetsFromPeriod(copy)).toEqual(UNEXPECTED);
  });
});
