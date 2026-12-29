import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest';

/**
 * The recurring actions' failure paths (M8-B07): what a live stack will not
 * produce on demand — a deadlock, a lost reply, a row changing between the
 * re-check and the write. The happy and ownership paths run against the real
 * database in tests/integration/recurring-actions.test.ts.
 */

const getClaims = vi.fn();
/** Each query's result, in the order the action runs them. */
let results: { data: unknown; error: unknown; status?: number }[] = [];
/** Every write the action sent, in order, with its values. */
let writes: { method: string; values: unknown }[] = [];
/** Every query: its table, what it does, and what it is filtered by. */
let queries: { table: string; method: string; filters: unknown[][] }[] = [];

function query(table: string): unknown {
  const sent = { table, method: 'read', filters: [] as unknown[][] };
  queries.push(sent);
  const next = () =>
    Promise.resolve(results.shift() ?? { data: null, error: null });
  const chain: Record<string, unknown> = {};
  chain['select'] = () => chain;
  chain['eq'] = (...filter: unknown[]) => {
    sent.filters.push(filter);
    return chain;
  };
  for (const method of ['insert', 'update', 'delete']) {
    chain[method] = (values: unknown) => {
      sent.method = method;
      writes.push({ method, values });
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
    Promise.resolve({ auth: { getClaims }, from: query }),
}));
const updateTag = vi.fn();
vi.mock('next/cache', () => ({ updateTag }));
let today = '2027-01-15';
vi.mock('@/lib/utils/today', () => ({ todayIn: () => today }));

const actions = await import('@/lib/server/actions/recurring');
const { RECURRING_MESSAGES } = await import('@/lib/validation/recurring');
const { TRANSACTION_MESSAGES } = await import('@/lib/validation/transactions');

const ID = '0b6f3a4e-8f1c-4c2a-9d3e-5a7b8c9d0e1f';
const ACCOUNT = '1c7a4b5f-9a2d-4d3b-8e4f-6b8c9d0e1f2a';
const CATEGORY = '2d8b5c6a-0b3e-4e4c-9f5a-7c9d0e1f2a3b';
const input = {
  accountId: ACCOUNT,
  type: 'expense',
  categoryId: CATEGORY,
  amount: '15,000',
  currency: 'PHP',
  description: 'Rent for a secret place',
  frequency: 'monthly',
  startOn: '2026-08-31',
};
const profile = { data: { timezone: 'Asia/Manila' }, error: null };
const account = { data: { currency: 'PHP', archived_at: null }, error: null };
const category = { data: { type: 'expense', archived_at: null }, error: null };
const rule = {
  data: {
    account_id: ACCOUNT,
    category_id: CATEGORY,
    frequency: 'monthly',
    start_on: '2026-08-31',
    end_on: null,
    is_active: true,
  },
  error: null,
};
const refused = (code: string, message = 'a detail with 1500000 in it') => ({
  data: null,
  error: { code, message },
  status: 400,
});
const deadlock = refused('40P01', 'deadlock detected');
const saved = { data: { id: ID }, error: null, status: 201 };
const changed = { data: [{ id: ID }], error: null, status: 200 };
const UNEXPECTED = {
  ok: false,
  error: { kind: 'unexpected', correlationId: expect.any(String) },
};
const RULE_NOT_FOUND = {
  ok: false,
  error: { kind: 'not_found', entity: 'recurring' },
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
  queries = [];
  today = '2027-01-15';
  updateTag.mockClear();
  stderr = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
});

const logged = () => stderr.mock.calls.map(([line]) => String(line)).join('\n');

/**
 * The second layer: RLS hides another user's rows from the integration tests
 * whether or not the action filters, so only this notices a missing filter.
 */
describe("every query is limited to the session's user", () => {
  it.each([
    [
      'createRecurring',
      () => actions.createRecurring(input),
      [account, category, profile, saved],
      ['accounts read', 'categories read', 'profiles read'],
    ],
    [
      'updateRecurring',
      () => actions.updateRecurring({ id: ID, ...input }),
      [rule, account, category, profile, changed],
      [
        'recurring_transactions read',
        'accounts read',
        'categories read',
        'profiles read',
        'recurring_transactions update',
      ],
    ],
    [
      'pauseRecurring',
      () => actions.pauseRecurring({ id: ID }),
      [changed],
      ['recurring_transactions update'],
    ],
    [
      'resumeRecurring',
      () => actions.resumeRecurring({ id: ID }),
      [rule, account, profile, changed],
      [
        'recurring_transactions read',
        'accounts read',
        'profiles read',
        'recurring_transactions update',
      ],
    ],
    [
      'deleteRecurring',
      () => actions.deleteRecurring({ id: ID }),
      [changed],
      ['recurring_transactions delete'],
    ],
  ])('%s', async (_name, run, script, expected) => {
    results = script;
    expect(await run()).toMatchObject({ ok: true });
    // An insert has no filter: it carries the user instead.
    const filtered = queries.filter(({ method }) => method !== 'insert');
    expect(filtered.map((q) => `${q.table} ${q.method}`)).toEqual(expected);
    for (const { table, filters } of filtered) {
      const owner = table === 'profiles' ? 'id' : 'user_id';
      expect(filters).toContainEqual([owner, 'user-1']);
    }
    for (const { method, values } of writes) {
      if (method === 'insert') {
        expect(values).toMatchObject({ user_id: 'user-1' });
      }
    }
  });
});

describe('a deadlock', () => {
  it.each([
    [
      'createRecurring',
      () => actions.createRecurring(input),
      [account, category, profile],
      saved,
    ],
    [
      'updateRecurring',
      () => actions.updateRecurring({ id: ID, ...input }),
      [rule, account, category, profile],
      changed,
    ],
    ['pauseRecurring', () => actions.pauseRecurring({ id: ID }), [], changed],
    [
      'resumeRecurring',
      () => actions.resumeRecurring({ id: ID }),
      [rule, account, profile],
      changed,
    ],
    ['deleteRecurring', () => actions.deleteRecurring({ id: ID }), [], changed],
  ])('%s sends the same write once more', async (_name, run, reads, done) => {
    results = [...reads, deadlock, done];
    expect(await run()).toEqual({ ok: true, data: { id: ID } });
    expect(writes).toHaveLength(2);
    expect(writes[1]).toEqual(writes[0]);
  });

  it('gives up after the second one, having saved nothing', async () => {
    results = [account, category, profile, deadlock, deadlock, saved];
    expect(await actions.createRecurring(input)).toEqual(UNEXPECTED);
    expect(writes).toHaveLength(2);
    expect(updateTag).not.toHaveBeenCalled();
  });

  it('says the account is gone when that is what it lost to', async () => {
    results = [
      account,
      category,
      profile,
      deadlock,
      refused('42501'),
      { data: null, error: null },
    ];
    expect(await actions.createRecurring(input)).toEqual({
      ok: false,
      error: { kind: 'not_found', entity: 'account' },
    });
  });
});

describe('a lost reply', () => {
  const lost = { data: null, error: { code: '', message: 'x' }, status: 0 };

  it.each([
    [
      'createRecurring',
      () => actions.createRecurring(input),
      [account, category, profile],
    ],
    [
      'updateRecurring',
      () => actions.updateRecurring({ id: ID, ...input }),
      [rule, account, category, profile],
    ],
    ['pauseRecurring', () => actions.pauseRecurring({ id: ID }), []],
    [
      'resumeRecurring',
      () => actions.resumeRecurring({ id: ID }),
      [rule, account, profile],
    ],
    ['deleteRecurring', () => actions.deleteRecurring({ id: ID }), []],
  ])(
    '%s is unconfirmed, never sent twice, and refreshes the views',
    async (_name, run, reads) => {
      results = [...reads, lost, saved];
      expect(await run()).toEqual({
        ok: false,
        error: { kind: 'unconfirmed' },
      });
      expect(writes).toHaveLength(1);
      expect(updateTag).toHaveBeenCalled();
    },
  );
});

describe('when something changes between the re-check and the write', () => {
  it('names a category whose type changed', async () => {
    results = [
      account,
      category,
      profile,
      refused('23514', 'rule type expense does not match category type income'),
    ];
    expect(await actions.createRecurring(input)).toEqual({
      ok: false,
      error: {
        kind: 'validation',
        fields: {
          categoryId: [TRANSACTION_MESSAGES.categoryWrongType('expense')],
        },
      },
    });
  });

  it('names an account whose currency changed', async () => {
    results = [
      account,
      category,
      profile,
      refused('23514', "a rule must be in its account's currency"),
      { data: { currency: 'USD', archived_at: null }, error: null },
    ];
    expect(await actions.createRecurring(input)).toEqual({
      ok: false,
      error: {
        kind: 'validation',
        fields: { currency: [TRANSACTION_MESSAGES.currencyMismatch('USD')] },
      },
    });
  });

  it('answers not_found for a rule deleted meanwhile', async () => {
    const none = { data: [], error: null, status: 200 };
    results = [rule, account, category, profile, none];
    expect(await actions.updateRecurring({ id: ID, ...input })).toEqual(
      RULE_NOT_FOUND,
    );
    results = [rule, account, profile, none];
    expect(await actions.resumeRecurring({ id: ID })).toEqual(RULE_NOT_FOUND);
    expect(updateTag).not.toHaveBeenCalled();
  });
});

it('names the way out at the rule limit, and logs no error', async () => {
  results = [
    account,
    category,
    profile,
    refused(
      '53400',
      'too many rows in recurring_transactions: the limit is 20',
    ),
  ];
  expect(await actions.createRecurring(input)).toEqual({
    ok: false,
    error: {
      kind: 'conflict',
      reason: 'recurring_limit',
      message: RECURRING_MESSAGES.limitReached,
    },
  });
  expect(stderr).not.toHaveBeenCalled();
  expect(updateTag).not.toHaveBeenCalled();
});

describe('an outage', () => {
  const down = refused('XX000');

  it.each([
    ['the account', [down]],
    ['the category', [account, down]],
    ['the profile', [account, category, down]],
    ['the write', [account, category, profile, down]],
  ])('on %s is unexpected and logs no value', async (_name, script) => {
    results = script;
    expect(await actions.createRecurring(input)).toEqual(UNEXPECTED);
    expect(logged()).toContain('XX000');
    expect(logged()).not.toMatch(/1500000|15,000|secret/);
    expect(updateTag).not.toHaveBeenCalled();
  });

  it('on the rule is unexpected, not a missing rule', async () => {
    results = [down];
    expect(await actions.updateRecurring({ id: ID, ...input })).toEqual(
      UNEXPECTED,
    );
    expect(writes).toEqual([]);
  });
});

it('saves no next date past 2099, which the column would refuse', async () => {
  today = '2099-12-31';
  results = [account, category, profile, saved];
  await actions.createRecurring({ ...input, startOn: '2026-08-15' });
  expect(writes[0]?.values).toMatchObject({ next_on: null });
});
