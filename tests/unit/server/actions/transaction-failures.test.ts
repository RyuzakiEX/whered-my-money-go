import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest';

/**
 * The transaction actions' failure paths and check order (M3-B07). The happy
 * and ownership paths run against the real database in
 * tests/integration/transaction-actions.test.ts; these script what a live
 * stack will not produce on demand — an outage, a row changing between the
 * re-check and the write — and prove the action's own checks run before any
 * write, not only the database's.
 */

const getClaims = vi.fn();
/** Each query's result, in the order the action runs them. */
let results: { data: unknown; error: unknown; status?: number }[] = [];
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

const actions = await import('@/lib/server/actions/transactions');
const { TRANSACTION_MESSAGES } = await import('@/lib/validation/transactions');

const ID = '0b6f3a4e-8f1c-4c2a-9d3e-5a7b8c9d0e1f';
const ACCOUNT = '1c7a4b5f-9a2d-4d3b-8e4f-6b8c9d0e1f2a';
const CATEGORY = '2d8b5c6a-0b3e-4e4c-9f5a-7c9d0e1f2a3b';
const input = {
  accountId: ACCOUNT,
  type: 'expense',
  categoryId: CATEGORY,
  amount: '250.50',
  currency: 'PHP',
  occurredOn: '2026-11-20',
  description: 'Lunch at a secret place',
};
const activeAccount = {
  data: { currency: 'PHP', archived_at: null },
  error: null,
};
const expenseCategory = {
  data: { type: 'expense', archived_at: null },
  error: null,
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

describe('the action checks before it writes', () => {
  // The database's trigger would also refuse this; the action must refuse it
  // first, with a field message, and never attempt the insert.
  it('refuses a category of the other type without attempting a write', async () => {
    results = [
      activeAccount,
      { data: { type: 'income', archived_at: null }, error: null },
    ];
    expect(await actions.createTransaction(input)).toEqual({
      ok: false,
      error: {
        kind: 'validation',
        fields: {
          categoryId: [TRANSACTION_MESSAGES.categoryWrongType('expense')],
        },
      },
    });
    expect(writes).toEqual([]);
  });

  it('refuses a currency mismatch without attempting a write', async () => {
    results = [{ data: { currency: 'USD', archived_at: null }, error: null }];
    expect(await actions.createTransaction(input)).toMatchObject({
      ok: false,
      error: { kind: 'validation', fields: { currency: expect.any(Array) } },
    });
    expect(writes).toEqual([]);
  });

  it('answers unauthenticated before reading the input', async () => {
    getClaims.mockResolvedValue({ data: null, error: null });
    for (const run of [
      () => actions.createTransaction(null),
      () => actions.updateTransaction({ id: 'nope' }),
      () => actions.deleteTransaction(42),
    ]) {
      expect(await run()).toEqual({
        ok: false,
        error: { kind: 'unauthenticated' },
      });
    }
  });
});

describe('when the database changes between the re-check and the write', () => {
  // The real error Postgres returns (captured from the local stack, M3-B07
  // review): the cross-table insert policy fails BEFORE any foreign key can,
  // so a reference that vanished arrives as 42501, not 23503.
  const rlsRefused = {
    data: null,
    error: {
      code: '42501',
      message:
        'new row violates row-level security policy for table "transactions"',
    },
  };

  it('a category that vanished answers not_found for the category', async () => {
    results = [
      activeAccount,
      expenseCategory,
      rlsRefused,
      activeAccount, // the re-check after the refusal: account still there
      { data: null, error: null }, // ...but the category is gone
    ];
    expect(await actions.createTransaction(input)).toEqual({
      ok: false,
      error: { kind: 'not_found', entity: 'category' },
    });
  });

  it('an account that vanished answers not_found for the account', async () => {
    results = [
      activeAccount,
      expenseCategory,
      rlsRefused,
      { data: null, error: null }, // the re-check: the account is gone
    ];
    expect(await actions.createTransaction(input)).toEqual({
      ok: false,
      error: { kind: 'not_found', entity: 'account' },
    });
  });

  it('a refusal the re-check cannot explain is unexpected, not a guess', async () => {
    results = [
      activeAccount,
      expenseCategory,
      rlsRefused,
      activeAccount,
      expenseCategory,
    ];
    expect(await actions.createTransaction(input)).toEqual(UNEXPECTED);
  });

  // The trigger's real message: the constraint name travels in a separate
  // field PostgREST does not return, so the message text is what identifies it.
  it("a category whose type changed gets the re-check's own field error", async () => {
    results = [
      activeAccount,
      expenseCategory,
      {
        data: null,
        error: {
          code: '23514',
          message:
            'transaction type expense does not match category type income (category 305a3798-0d87-4757-ae0e-bd8c2a0e3119)',
        },
      },
    ];
    expect(await actions.createTransaction(input)).toEqual({
      ok: false,
      error: {
        kind: 'validation',
        fields: {
          categoryId: [TRANSACTION_MESSAGES.categoryWrongType('expense')],
        },
      },
    });
  });

  it('an update whose row vanished answers not_found', async () => {
    results = [
      {
        data: {
          account_id: ACCOUNT,
          category_id: CATEGORY,
          transfer_group_id: null,
        },
        error: null,
      },
      activeAccount, // the current account: not archived
      activeAccount, // the new placement
      expenseCategory,
      { data: [], error: null }, // the update matched nothing
    ];
    expect(await actions.updateTransaction({ ...input, id: ID })).toEqual({
      ok: false,
      error: { kind: 'not_found', entity: 'transaction' },
    });
    expect(updateTag).not.toHaveBeenCalled();
  });
});

describe('createTransfer (M3-B09)', () => {
  const TO = '3e9c6d7b-1c4f-4f5d-8a6b-8d0e1f2a3b4c';
  const transfer = {
    fromAccountId: ACCOUNT,
    toAccountId: TO,
    amount: '250.50',
    currency: 'PHP',
    occurredOn: '2026-11-20',
    description: 'Lunch at a secret place',
  };

  it('refuses a destination in another currency without attempting a write', async () => {
    results = [
      activeAccount,
      { data: { currency: 'USD', archived_at: null }, error: null },
    ];
    expect(await actions.createTransfer(transfer)).toEqual({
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
    expect(writes).toEqual([]);
  });

  it('a destination that vanished before the write answers not_found for the account', async () => {
    results = [
      activeAccount,
      activeAccount,
      {
        data: null,
        error: {
          code: '42501',
          message:
            'new row violates row-level security policy for table "transactions"',
        },
      },
      activeAccount, // the re-check: the source is still there
      { data: null, error: null }, // ...but the destination is gone
    ];
    expect(await actions.createTransfer(transfer)).toEqual({
      ok: false,
      error: { kind: 'not_found', entity: 'account' },
    });
    expect(writes).toEqual(['insert']);
    expect(updateTag).not.toHaveBeenCalled();
  });

  it('an outage on the write answers unexpected, with no driver text or amount', async () => {
    results = [
      activeAccount,
      activeAccount,
      {
        data: null,
        error: {
          code: '57014',
          message:
            'canceling statement due to statement timeout: Lunch at a secret place 25050',
        },
      },
    ];
    const result = await actions.createTransfer(transfer);
    expect(result).toEqual(UNEXPECTED);
    expect(JSON.stringify(result)).not.toContain('secret');
    expect(logged()).toContain('57014');
    expect(logged()).not.toContain('25050');
    expect(updateTag).not.toHaveBeenCalled();
  });
});

describe('a write whose answer was lost', () => {
  const UNCONFIRMED = { ok: false, error: { kind: 'unconfirmed' } };
  // What supabase-js reports for a dropped connection, and for a gateway's
  // own error page: the row may be saved either way.
  const lost = {
    dropped: { data: null, status: 0, error: { code: '', message: 'fetch' } },
    reset: { data: null, status: 0, error: { code: 'EPIPE', message: '' } },
    gateway: { data: null, status: 504, error: { message: '<html>' } },
  };

  it.each(Object.entries(lost))(
    'createTransaction never claims nothing was saved: %s',
    async (_, answer) => {
      results = [activeAccount, expenseCategory, answer];
      expect(await actions.createTransaction(input)).toEqual(UNCONFIRMED);
      // It may be saved, so what depends on it is stale.
      expect(updateTag).toHaveBeenCalled();
    },
  );

  it('nor do a transfer, an edit, or a delete', async () => {
    const row = {
      data: {
        account_id: ACCOUNT,
        category_id: CATEGORY,
        transfer_group_id: null,
      },
      error: null,
    };
    results = [activeAccount, activeAccount, lost.dropped];
    expect(
      await actions.createTransfer({
        fromAccountId: ACCOUNT,
        toAccountId: '3e9c6d7b-1c4f-4f5d-8a6b-8d0e1f2a3b4c',
        amount: '1',
        currency: 'PHP',
        occurredOn: '2026-11-20',
        description: null,
      }),
    ).toEqual(UNCONFIRMED);
    results = [
      row,
      activeAccount,
      activeAccount,
      expenseCategory,
      lost.dropped,
    ];
    expect(await actions.updateTransaction({ ...input, id: ID })).toEqual(
      UNCONFIRMED,
    );
    results = [row, activeAccount, lost.dropped];
    expect(await actions.deleteTransaction({ id: ID })).toEqual(UNCONFIRMED);
  });
});

describe('restoreTransaction', () => {
  const goalLinks = [{ contributionId: ID, leg: 'out' }];

  it('reports a goal link that could not be put back', async () => {
    results = [
      activeAccount,
      expenseCategory,
      { data: { id: ID }, error: null },
      { data: null, error: { code: '57014', message: 'timeout' } },
    ];
    expect(
      await actions.restoreTransaction({ kind: 'single', input, goalLinks }),
    ).toEqual({
      ok: true,
      data: { goalLinked: false, recurringLinked: true },
    });
    expect(writes).toEqual(['insert', 'update']);
  });

  it('refuses unknown keys and more links than a transfer has legs', async () => {
    for (const bad of [
      { kind: 'single', input, goalLinks, user_id: 'x' },
      { kind: 'single', input, goalLinks: Array(3).fill(goalLinks[0]) },
      // A transfer settles no bill.
      {
        kind: 'transfer',
        input,
        recurringLink: {
          ruleId: ID,
          occurrenceOn: '2026-12-01',
          startOn: '2026-12-01',
          frequency: 'monthly',
        },
      },
    ]) {
      const result = await actions.restoreTransaction(bad);
      expect(result).toMatchObject({ error: { kind: 'validation' } });
    }
    expect(writes).toEqual([]);
  });
});

describe('no raw Postgres error text reaches the caller', () => {
  const outage = {
    data: null,
    error: {
      code: '57014',
      message:
        'canceling statement due to statement timeout: Lunch at a secret place 25050',
    },
  };

  it.each([
    [
      'createTransaction, on the write',
      () => {
        results = [activeAccount, expenseCategory, outage];
        return actions.createTransaction(input);
      },
    ],
    [
      'createTransaction, on the re-check',
      () => {
        results = [outage];
        return actions.createTransaction(input);
      },
    ],
    [
      'updateTransaction, reading the row',
      () => {
        results = [outage];
        return actions.updateTransaction({ ...input, id: ID });
      },
    ],
    [
      'deleteTransaction, on the delete',
      () => {
        results = [
          {
            data: {
              account_id: ACCOUNT,
              category_id: null,
              transfer_group_id: null,
            },
            error: null,
          },
          activeAccount,
          outage,
        ];
        return actions.deleteTransaction({ id: ID });
      },
    ],
  ] as const)(
    '%s answers unexpected with a correlation id only',
    async (_, run) => {
      const result = await run();
      expect(result).toEqual(UNEXPECTED);
      const text = JSON.stringify(result);
      expect(text).not.toContain('canceling');
      expect(text).not.toContain('secret');
      expect(text).not.toContain('25050');
      // The log keeps the code for diagnosis, but never the amount or text.
      expect(logged()).toContain('57014');
      expect(logged()).not.toContain('secret');
      expect(logged()).not.toContain('25050');
      expect(updateTag).not.toHaveBeenCalled();
    },
  );

  it('an Auth outage answers unexpected, not unauthenticated', async () => {
    getClaims.mockResolvedValue({
      data: null,
      error: { code: 'unexpected_failure', message: 'JWKS fetch failed' },
    });
    expect(await actions.createTransaction(input)).toEqual(UNEXPECTED);
    expect(logged()).toContain('transaction.auth_failed');
    expect(logged()).not.toContain('JWKS fetch failed');
  });
});
