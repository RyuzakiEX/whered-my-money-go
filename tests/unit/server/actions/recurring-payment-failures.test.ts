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
      from: query,
      rpc: (name: string, values: unknown) => {
        queries.push({ table: name, method: 'insert', filters: [], values });
        return Promise.resolve(results.shift());
      },
    }),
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
  recurringLink: {
    ruleId: RULE,
    occurrenceOn: '2027-02-01',
    startOn: '2026-08-01',
    frequency: 'monthly',
  },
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
const refused = (code: string, message = 'x') => ({
  data: null,
  error: { code, message },
  status: 400,
});
/** What record_recurring_payment answers. */
const paid = { data: SAVED, error: null, status: 200 };
const changed = refused('P0002');
const saved = { data: { id: SAVED }, error: null, status: 201 };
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
      [rule, none, account, category, paid],
      ['recurring_transactions', 'transactions', 'accounts', 'categories'],
      false,
    ],
    [
      'restoreTransaction',
      () => actions.restoreTransaction(undo),
      [rule, account, category, paid],
      ['recurring_transactions', 'accounts', 'categories'],
      // An undo puts back a payment that was already accepted once.
      true,
    ],
  ])('%s', async (_name, run, script, expected, allowDuplicate) => {
    results = script;
    expect(await run()).toMatchObject({ ok: true });
    expect(updateTag).toHaveBeenCalledWith(tags.recurring('user-1'));
    const reads = queries.filter((q) => q.method === 'read');
    expect(reads.map((q) => q.table)).toEqual(expected);
    for (const { filters } of reads) {
      expect(filters).toContainEqual(['user_id', 'user-1']);
    }
    // The rule as it was checked: the database refuses any other.
    expect(written()).toEqual([
      {
        table: 'record_recurring_payment',
        method: 'insert',
        filters: [],
        values: {
          p_rule_id: RULE,
          p_occurrence_on: '2027-02-01',
          p_start_on: '2026-08-01',
          p_frequency: 'monthly',
          p_type: 'expense',
          p_account_id: ACCOUNT,
          p_category_id: CATEGORY,
          p_amount_minor: 1_500_000,
          p_currency: 'PHP',
          p_occurred_on: '2027-01-30',
          p_allow_duplicate: allowDuplicate,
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

  it('names the payment that won when a double tap loses the race', async () => {
    const first = {
      id: SAVED,
      occurred_on: '2027-01-30',
      amount_minor: 1_500_000,
      currency: 'PHP',
      recurring_occurrence_on: '2027-02-01',
    };
    results = [
      rule,
      none,
      account,
      category,
      refused('23505'),
      { data: [first], error: null },
    ];
    expect(await actions.recordRecurringPayment(payment)).toEqual({
      ok: false,
      error: {
        kind: 'conflict',
        reason: 'occurrence_recorded',
        message: RECURRING_MESSAGES.alreadyRecorded(
          '₱15,000.00',
          'Sat, Jan 30, 2027',
        ),
      },
    });
    expect(updateTag).not.toHaveBeenCalled();
  });

  it('sends the payment once more after a deadlock, and only once', async () => {
    const deadlock = refused('40P01');
    results = [rule, none, account, category, deadlock, paid];
    expect(await actions.recordRecurringPayment(payment)).toEqual({
      ok: true,
      data: { id: SAVED },
    });
    expect(written()).toHaveLength(2);
    expect(written()[1]).toEqual(written()[0]);

    queries = [];
    results = [rule, none, account, category, deadlock, deadlock, paid];
    expect(await actions.recordRecurringPayment(payment)).toEqual(UNEXPECTED);
    expect(written()).toHaveLength(2);
  });

  it('answers not_found for a rule deleted before the write', async () => {
    results = [rule, none, account, category, changed, gone];
    expect(await actions.recordRecurringPayment(payment)).toEqual({
      ok: false,
      error: { kind: 'not_found', entity: 'recurring' },
    });
  });

  it('records nothing when the rule changed during the save', async () => {
    results = [rule, none, account, category, changed, rule];
    expect(await actions.recordRecurringPayment(payment)).toEqual({
      ok: false,
      error: {
        kind: 'conflict',
        reason: 'recurring_changed',
        message: RECURRING_MESSAGES.changedMeanwhile,
      },
    });
    expect(updateTag).not.toHaveBeenCalled();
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
      paid,
    ];
    expect(await actions.restoreTransaction(undo)).toEqual({
      ok: true,
      data: { goalLinked: true, recurringLinked: true },
    });
  });

  // 1 February is an occurrence of each, but not the same bill.
  it.each([
    ['frequency', { frequency: 'quarterly' }],
    ['start date', { start_on: '2026-09-01' }],
  ])('comes back unlinked when the %s changed since', async (_n, change) => {
    results = [
      { data: { ...ruleRow, ...change }, error: null },
      account,
      category,
      saved,
    ];
    expect(await actions.restoreTransaction(undo)).toEqual({
      ok: true,
      data: { goalLinked: true, recurringLinked: false },
    });
    expect(written().map((q) => q.table)).toEqual(['transactions']);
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
    expect(written().map((q) => q.table)).toEqual(['transactions']);
  });

  it.each([
    ['deletes the rule', gone],
    ['changes the rule', rule],
  ])('comes back unlinked when another tab %s meanwhile', async (_n, race) => {
    results = [
      rule,
      account,
      category,
      changed,
      race,
      account,
      category,
      saved,
    ];
    expect(await actions.restoreTransaction(undo)).toEqual({
      ok: true,
      data: { goalLinked: true, recurringLinked: false },
    });
    expect(written().map((q) => q.table)).toEqual([
      'record_recurring_payment',
      'transactions',
    ]);
  });

  it('writes nothing when the rule cannot be read', async () => {
    results = [refused('XX000')];
    expect(await actions.restoreTransaction(undo)).toEqual(UNEXPECTED);
    expect(written()).toEqual([]);
  });
});
