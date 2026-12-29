import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * recordRecurringPayment's and the linked undo's failure paths (M8-B09), and
 * the owner filter on every query: RLS hides another user's rows from
 * tests/integration/recurring-payments.test.ts whether or not it is there.
 */

const getClaims = vi.fn();
/** Each query's result, in the order the action runs them. */
let results: { data: unknown; error: unknown; status?: number }[] = [];
/** Every query: its table, what it does, its filters, and what it writes. */
let queries: {
  table: string;
  method: string;
  filters: unknown[][];
  values?: unknown;
}[] = [];

function query(table: string): unknown {
  const sent: (typeof queries)[number] = { table, method: 'read', filters: [] };
  queries.push(sent);
  const next = () =>
    Promise.resolve(results.shift() ?? { data: null, error: null });
  const chain: Record<string, unknown> = {};
  chain['select'] = () => chain;
  for (const method of ['eq', 'gte', 'lte']) {
    chain[method] = (...filter: unknown[]) => {
      sent.filters.push(filter);
      return chain;
    };
  }
  chain['insert'] = (values: unknown) => {
    sent.method = 'insert';
    sent.values = values;
    return chain;
  };
  chain['delete'] = () => {
    sent.method = 'delete';
    return chain;
  };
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

const actions = await import('@/lib/server/actions/transactions');
const { RECURRING_MESSAGES } = await import('@/lib/validation/recurring');
const { tags } = await import('@/lib/server/cache/tags');

const RULE = '0b6f3a4e-8f1c-4c2a-9d3e-5a7b8c9d0e1f';
const ACCOUNT = '1c7a4b5f-9a2d-4d3b-8e4f-6b8c9d0e1f2a';
const CATEGORY = '2d8b5c6a-0b3e-4e4c-9f5a-7c9d0e1f2a3b';
const SAVED = '3e9c6d7b-1c4f-4f5d-8a6b-8d0e1f2a3b4c';
const payment = {
  ruleId: RULE,
  occurrenceOn: '2027-02-01',
  accountId: ACCOUNT,
  amount: '15,000',
  currency: 'PHP',
  occurredOn: '2027-01-30',
  description: null,
};
const undo = {
  kind: 'single',
  input: {
    accountId: ACCOUNT,
    type: 'expense',
    categoryId: CATEGORY,
    amount: '15,000',
    currency: 'PHP',
    occurredOn: '2027-01-30',
    description: null,
  },
  recurringLink: { ruleId: RULE, occurrenceOn: '2027-02-01' },
};
const ruleRow = {
  id: RULE,
  type: 'expense',
  category_id: CATEGORY,
  frequency: 'monthly',
  start_on: '2026-08-01',
  end_on: null as string | null,
};
const rule = { data: ruleRow, error: null };
const none = { data: [], error: null };
const account = { data: { currency: 'PHP', archived_at: null }, error: null };
const category = { data: { type: 'expense', archived_at: null }, error: null };
const saved = { data: { id: SAVED }, error: null, status: 201 };
const refused = (code: string, message = 'x') => ({
  data: null,
  error: { code, message },
  status: 400,
});
const moved = {
  data: { ...ruleRow, frequency: 'yearly', start_on: '2026-08-05' },
  error: null,
};
const removed = { data: [{ id: SAVED }], error: null, status: 200 };
const gone = { data: null, error: null };
const UNEXPECTED = {
  ok: false,
  error: { kind: 'unexpected', correlationId: expect.any(String) },
};

beforeEach(() => {
  getClaims.mockReset();
  getClaims.mockResolvedValue({
    data: { claims: { sub: 'user-1' } },
    error: null,
  });
  results = [];
  queries = [];
  updateTag.mockClear();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
});

const written = () => queries.filter((q) => q.method === 'insert');

describe("every query is limited to the session's user", () => {
  it.each([
    [
      'recordRecurringPayment',
      () => actions.recordRecurringPayment(payment),
      [rule, none, account, category, saved, rule],
      [
        'recurring_transactions',
        'transactions',
        'accounts',
        'categories',
        'recurring_transactions',
      ],
    ],
    [
      'restoreTransaction',
      () => actions.restoreTransaction(undo),
      [rule, account, category, saved, rule],
      [
        'recurring_transactions',
        'accounts',
        'categories',
        'recurring_transactions',
      ],
    ],
  ])('%s', async (_name, run, script, expected) => {
    results = script;
    expect(await run()).toMatchObject({ ok: true });
    const reads = queries.filter((q) => q.method === 'read');
    expect(reads.map((q) => q.table)).toEqual(expected);
    for (const { filters } of reads) {
      expect(filters).toContainEqual(['user_id', 'user-1']);
    }
    expect(written()).toMatchObject([
      {
        table: 'transactions',
        values: {
          user_id: 'user-1',
          recurring_transaction_id: RULE,
          recurring_occurrence_on: '2027-02-01',
        },
      },
    ]);
  });
});

describe('recordRecurringPayment', () => {
  it('says a lost reply is unconfirmed and refreshes the rules too', async () => {
    results = [
      rule,
      none,
      account,
      category,
      { data: null, error: { code: '', message: 'x' }, status: 0 },
    ];
    expect(await actions.recordRecurringPayment(payment)).toEqual({
      ok: false,
      error: { kind: 'unconfirmed' },
    });
    expect(updateTag).toHaveBeenCalledWith(tags.recurring('user-1'));
  });

  it('answers not_found for a rule deleted before the write', async () => {
    results = [rule, none, account, category, refused('42501'), gone];
    expect(await actions.recordRecurringPayment(payment)).toEqual({
      ok: false,
      error: { kind: 'not_found', entity: 'recurring' },
    });
  });

  // Saved, but the rule was made yearly from another day in between. From here
  // on the database locks its schedule, so this answer is final.
  it('takes the payment back when the schedule moved during the save', async () => {
    results = [rule, none, account, category, saved, moved, removed];
    expect(await actions.recordRecurringPayment(payment)).toEqual({
      ok: false,
      error: {
        kind: 'validation',
        fields: { occurrenceOn: [RECURRING_MESSAGES.occurrenceUnknown] },
      },
    });
    expect(queries.at(-1)).toEqual({
      table: 'transactions',
      method: 'delete',
      filters: [
        ['id', SAVED],
        ['user_id', 'user-1'],
      ],
    });
  });

  it('never says nothing was saved when it cannot be taken back', async () => {
    results = [rule, none, account, category, saved, moved, refused('XX000')];
    expect(await actions.recordRecurringPayment(payment)).toEqual({
      ok: false,
      error: { kind: 'unconfirmed' },
    });
  });

  it.each([
    ['its rule is deleted', gone],
    ['its rule cannot be read', refused('XX000')],
  ])('stands when %s just after the save', async (_name, after) => {
    results = [rule, none, account, category, saved, after];
    expect(await actions.recordRecurringPayment(payment)).toEqual({
      ok: true,
      data: { id: SAVED },
    });
  });

  it.each([
    ['the rule', [refused('XX000')]],
    ['the earlier payments', [rule, refused('XX000')]],
  ])('writes nothing when %s cannot be read', async (_name, script) => {
    results = script;
    expect(await actions.recordRecurringPayment(payment)).toEqual(UNEXPECTED);
    expect(written()).toEqual([]);
  });
});

describe('an undo that settled a bill', () => {
  it('keeps the link when the rule was ended since', async () => {
    results = [
      { data: { ...ruleRow, end_on: '2026-12-31' }, error: null },
      account,
      category,
      saved,
    ];
    expect(await actions.restoreTransaction(undo)).toEqual({
      ok: true,
      data: { goalLinked: true, recurringLinked: true },
    });
  });

  it('comes back unlinked when the rule changed type since', async () => {
    results = [
      { data: { ...ruleRow, type: 'income' }, error: null },
      account,
      category,
      saved,
    ];
    expect(await actions.restoreTransaction(undo)).toEqual({
      ok: true,
      data: { goalLinked: true, recurringLinked: false },
    });
    expect(written()).toMatchObject([
      { values: { recurring_transaction_id: null } },
    ]);
  });

  it.each([
    ['deletes the rule', [refused('42501'), gone]],
    [
      'changes its type',
      [refused('23514', 'a expense cannot settle a recurring income')],
    ],
    ['moves its schedule', [saved, moved, removed]],
  ])('comes back unlinked when another tab %s meanwhile', async (_n, race) => {
    results = [rule, account, category, ...race, account, category, saved];
    expect(await actions.restoreTransaction(undo)).toEqual({
      ok: true,
      data: { goalLinked: true, recurringLinked: false },
    });
    expect(written().at(-1)).toMatchObject({
      values: { recurring_transaction_id: null, recurring_occurrence_on: null },
    });
  });

  it('writes nothing when the rule cannot be read', async () => {
    results = [refused('XX000')];
    expect(await actions.restoreTransaction(undo)).toEqual(UNEXPECTED);
    expect(written()).toEqual([]);
  });
});
