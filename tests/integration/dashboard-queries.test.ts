import { randomUUID } from 'node:crypto';

import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { addDays } from '@/lib/core/dates/calendar-date';
import { presetRange } from '@/lib/core/dates/date-range';
import { MixedCurrencyError } from '@/lib/core/money/arithmetic';
import { todayIn } from '@/lib/utils/today';
import type { TablesInsert } from '@/types/database';

/**
 * M4-B03: getDashboardSummary against the local stack — figures that match a
 * hand-computed expectation, a constant number of round trips however much
 * the user owns, and nothing of a second user's.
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

// "No rates stored", without deleting anyone's rates: ratesFor keeps its real
// behaviour unless a test switches the stored rates off.
const rateSource = { none: false };
vi.mock('@/lib/server/queries/exchange-rates', async (importOriginal) => {
  const real =
    await importOriginal<
      typeof import('@/lib/server/queries/exchange-rates')
    >();
  return {
    ...real,
    ratesFor: (...args: Parameters<typeof real.ratesFor>) =>
      rateSource.none ? Promise.resolve(null) : real.ratesFor(...args),
  };
});

const { createAdminClient } = await import('@/lib/server/supabase/admin');
const { createServerSupabaseClient } =
  await import('@/lib/server/supabase/server');
const { getDashboardSummary } = await import('@/lib/server/queries/dashboard');

const admin = createAdminClient();
const password = `pw-${randomUUID()}`;
const users: string[] = [];

async function createUser() {
  const email = `m4-b03-${randomUUID()}@example.test`;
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

async function account(userId: string, name: string, openingMinor = 0) {
  const { data, error } = await admin
    .from('accounts')
    .insert({
      user_id: userId,
      name,
      type: 'cash',
      currency: 'PHP',
      opening_balance_minor: openingMinor,
    })
    .select('id')
    .single();
  if (error) throw error;
  return data.id;
}

async function category(
  userId: string,
  name: string,
  type: 'income' | 'expense',
) {
  const { data, error } = await admin
    .from('categories')
    .select('id')
    .eq('user_id', userId)
    .eq('name', name)
    .eq('type', type)
    .single();
  if (error) throw error;
  return data.id;
}

async function seed(rows: Omit<TablesInsert<'transactions'>, 'currency'>[]) {
  const { error } = await admin.from('transactions').insert(
    rows.map((r) => ({
      currency: 'PHP',
      category_id: null,
      description: null,
      transfer_group_id: null,
      transfer_direction: null,
      ...r,
    })),
  );
  if (error) throw error;
}

/** Counts PostgREST round trips made while `run` executes. */
async function restCalls(run: () => Promise<unknown>): Promise<number> {
  const real = globalThis.fetch;
  let calls = 0;
  const spy = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation((input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.includes('/rest/v1/')) calls++;
      return real(input, init);
    });
  try {
    await run();
  } finally {
    spy.mockRestore();
  }
  return calls;
}

// Dates relative to the profile's today (Asia/Manila, the default), so the
// expectation holds on any day the suite runs — including the 1st.
const today = todayIn('Asia/Manila');
const period = presetRange('this-month', today);
const prior = presetRange('last-month', today);

let owner: { id: string; email: string };
let other: { id: string; email: string };

beforeAll(async () => {
  owner = await createUser();
  other = await createUser();
  const wallet = await account(owner.id, 'Wallet', 1_000_00);
  const bank = await account(owner.id, 'Bank', 20_000_00);
  const food = await category(owner.id, 'Food', 'expense');
  const salary = await category(owner.id, 'Salary', 'income');
  const group = randomUUID();

  await seed([
    // This period, actual.
    {
      user_id: owner.id,
      account_id: bank,
      type: 'income',
      category_id: salary,
      amount_minor: 50_000_00,
      occurred_on: period.from,
      description: 'Payroll',
    },
    {
      user_id: owner.id,
      account_id: wallet,
      type: 'expense',
      category_id: food,
      amount_minor: 1_250_50,
      occurred_on: period.from,
      description: 'Lunch',
    },
    {
      user_id: owner.id,
      account_id: wallet,
      type: 'expense',
      amount_minor: 300_00,
      occurred_on: today,
      description: 'Unfiled',
    },
    // A transfer: changes no figure, and no balance total.
    {
      user_id: owner.id,
      account_id: bank,
      type: 'transfer',
      amount_minor: 5_000_00,
      occurred_on: period.from,
      transfer_group_id: group,
      transfer_direction: 'out',
    },
    {
      user_id: owner.id,
      account_id: wallet,
      type: 'transfer',
      amount_minor: 5_000_00,
      occurred_on: period.from,
      transfer_group_id: group,
      transfer_direction: 'in',
    },
    // Scheduled: excluded from every figure and from the recent list.
    {
      user_id: owner.id,
      account_id: wallet,
      type: 'expense',
      category_id: food,
      amount_minor: 999_00,
      occurred_on: addDays(today, 1),
      description: 'Scheduled',
    },
    // The prior period.
    {
      user_id: owner.id,
      account_id: bank,
      type: 'income',
      category_id: salary,
      amount_minor: 40_000_00,
      occurred_on: prior.from,
      description: 'Old payroll',
    },
    {
      user_id: owner.id,
      account_id: wallet,
      type: 'expense',
      category_id: food,
      amount_minor: 2_000_00,
      occurred_on: prior.to,
      description: 'Old dinner',
    },
  ]);

  // Another user's money, on the same days: none of it may show up.
  const theirs = await account(other.id, 'Theirs', 7_777_00);
  await seed([
    {
      user_id: other.id,
      account_id: theirs,
      type: 'expense',
      amount_minor: 123_456_00,
      occurred_on: period.from,
      description: 'Not yours',
    },
    {
      user_id: other.id,
      account_id: theirs,
      type: 'income',
      amount_minor: 654_321_00,
      occurred_on: today,
      description: 'Not yours either',
    },
  ]);
});

afterEach(() => {
  jar.clear();
});

afterAll(async () => {
  for (const id of users) await admin.auth.admin.deleteUser(id);
});

describe('getDashboardSummary', () => {
  it('returns null without a session', async () => {
    jar.clear();
    expect(await getDashboardSummary()).toBeNull();
  });

  it('assembles figures that match the hand-computed expectation', async () => {
    await signInAs(owner.email);
    const summary = await getDashboardSummary();
    if (!summary) throw new Error('expected a summary');

    expect(summary.today).toBe(today);
    expect(summary.currency).toBe('PHP');
    expect(summary.period).toEqual(period);

    // Openings 21,000.00 + income 50,000.00 − expenses 1,250.50 − 300.00 −
    // prior month 2,000.00 + prior income 40,000.00; the transfer nets to 0.
    expect(summary.balanceMinor).toBe(10_744_950);

    expect(summary.current).toEqual({
      incomeMinor: 5_000_000,
      expensesMinor: 155_050,
      savingsMinor: 4_844_950,
      netMinor: 4_844_950,
    });
    expect(summary.prior).toEqual({
      incomeMinor: 4_000_000,
      expensesMinor: 200_000,
      savingsMinor: 3_800_000,
      netMinor: 3_800_000,
    });
    expect(summary.activity).toEqual({ current: true, prior: true });
    expect(summary.delta).toEqual({
      incomeMinor: 1_000_000,
      expensesMinor: -44_950,
      savingsMinor: 1_044_950,
      netMinor: 1_044_950,
    });

    // 125,050 / 155,050 → 8065.14…; 30,000 / 155,050 → 1934.86…: the
    // leftover basis point goes to the larger remainder, uncategorised.
    expect(summary.breakdown.totalMinor).toBe(155_050);
    expect(
      summary.breakdown.slices.map((s) => [
        s.kind === 'category' ? s.category.name : s.kind,
        s.amountMinor,
        s.shareBps,
      ]),
    ).toEqual([
      ['Food', 125_050, 8065],
      ['uncategorised', 30_000, 1935],
    ]);

    // The default range is this month, day by day, with every day present.
    expect(summary.cashFlow.granularity).toBe('day');
    expect(summary.cashFlow.buckets[0]?.start).toBe(period.from);
    expect(summary.cashFlow.buckets.at(-1)?.end).toBe(period.to);
    const sum = (key: 'incomeMinor' | 'expensesMinor') =>
      summary.cashFlow.buckets.reduce((acc, b) => acc + b[key], 0);
    expect(sum('incomeMinor')).toBe(5_000_000);
    expect(sum('expensesMinor')).toBe(155_050);

    // Recent: actual rows only, newest first; the scheduled row is not here.
    const recent = summary.recent.map((t) => t.description);
    expect(recent).not.toContain('Scheduled');
    expect(recent).toContain('Unfiled');
    expect(summary.recent.every((t) => t.occurredOn <= today)).toBe(true);
    expect(summary.recent.length).toBeLessThanOrEqual(10);
  });

  it('covers a wider cash-flow range on request, still excluding transfers', async () => {
    await signInAs(owner.email);
    const summary = await getDashboardSummary({ range: 'last-3-months' });
    if (!summary) throw new Error('expected a summary');
    expect(summary.cashFlow.granularity).toBe('week');
    const income = summary.cashFlow.buckets.reduce(
      (a, b) => a + b.incomeMinor,
      0,
    );
    const expenses = summary.cashFlow.buckets.reduce(
      (a, b) => a + b.expensesMinor,
      0,
    );
    expect(income).toBe(9_000_000);
    expect(expenses).toBe(355_050);
  });

  it("never shows a second user's data", async () => {
    await signInAs(other.email);
    const theirs = await getDashboardSummary();
    if (!theirs) throw new Error('expected a summary');
    expect(theirs.balanceMinor).toBe(7_777_00 - 123_456_00 + 654_321_00);
    expect(theirs.current.expensesMinor).toBe(123_456_00);
    expect(theirs.activity).toEqual({ current: true, prior: false });
    expect(theirs.breakdown.slices).toEqual([
      { kind: 'uncategorised', amountMinor: 123_456_00, shareBps: 10_000 },
    ]);
    expect(theirs.recent.map((t) => t.description).sort()).toEqual([
      'Not yours',
      'Not yours either',
    ]);

    await signInAs(owner.email);
    const mine = await getDashboardSummary();
    expect(mine?.recent.map((t) => t.description)).not.toContain('Not yours');
    expect(mine?.current.incomeMinor).toBe(5_000_000);
  });

  it('makes the same number of round trips with 1 account or 12, few categories or many', async () => {
    const small = await createUser();
    const big = await createUser();
    const smallAccount = await account(small.id, 'Only');
    await seed([
      {
        user_id: small.id,
        account_id: smallAccount,
        type: 'expense',
        amount_minor: 1_00,
        occurred_on: today,
      },
    ]);
    const expenseCategories =
      (
        await admin
          .from('categories')
          .select('id')
          .eq('user_id', big.id)
          .eq('type', 'expense')
      ).data ?? [];
    const accounts: string[] = [];
    for (let i = 0; i < 12; i += 1)
      accounts.push(await account(big.id, `Account ${String(i)}`));
    await seed(
      accounts.flatMap((acct, i) =>
        expenseCategories.map((c, j) => ({
          user_id: big.id,
          account_id: acct,
          type: 'expense' as const,
          category_id: c.id,
          amount_minor: 100 + i * 10 + j,
          occurred_on: period.from,
        })),
      ),
    );

    await signInAs(small.email);
    const smallCalls = await restCalls(() => getDashboardSummary());
    await signInAs(big.email);
    const bigCalls = await restCalls(() => getDashboardSummary());

    expect(bigCalls).toBe(smallCalls);
    // profile, accounts (balances embedded), totals, recent.
    expect(smallCalls).toBe(4);
  });
});

describe('getDashboardSummary across currencies (M9-B12, ADR-0008)', () => {
  // Dated far ahead so a real rate the local job fetches mid-run can never
  // be the latest; written with the service role, as only the job may.
  const RATE_DATE = '2099-01-02';
  const rates = [
    { rate_date: RATE_DATE, currency: 'PHP', per_eur: 69.292 },
    { rate_date: RATE_DATE, currency: 'USD', per_eur: 1.082 },
    { rate_date: RATE_DATE, currency: 'JPY', per_eur: 174.42 },
  ];
  let switcher: { id: string; email: string };

  beforeAll(async () => {
    // A user whose profile is PHP, with a dollar account kept from before.
    switcher = await createUser();
    const wallet = await account(switcher.id, 'Wallet', 1_000_00);
    const dollars = await admin
      .from('accounts')
      .insert({
        user_id: switcher.id,
        name: 'Dollars',
        type: 'cash',
        currency: 'USD',
        opening_balance_minor: 100_00,
      })
      .select('id')
      .single();
    if (dollars.error) throw dollars.error;
    const food = await category(switcher.id, 'Food', 'expense');
    const transport = await category(switcher.id, 'Transportation', 'expense');
    const { error } = await admin.from('transactions').insert([
      {
        user_id: switcher.id,
        account_id: dollars.data.id,
        type: 'expense',
        category_id: food,
        amount_minor: 10_00,
        currency: 'USD',
        occurred_on: period.from,
      },
      {
        // Converted alone, $10.00 → ₱640.41 and $0.13 → ₱8.33, summing to
        // ₱648.74; their total, $10.13, converts to ₱648.73. The slices must
        // add up to the tile, so the month converts as one.
        user_id: switcher.id,
        account_id: dollars.data.id,
        type: 'expense',
        category_id: transport,
        amount_minor: 13,
        currency: 'USD',
        occurred_on: period.from,
      },
      {
        user_id: switcher.id,
        account_id: wallet,
        type: 'expense',
        category_id: food,
        amount_minor: 50_00,
        currency: 'PHP',
        occurred_on: period.from,
      },
    ]);
    if (error) throw error;
  });

  afterAll(async () => {
    await admin.from('exchange_rates').delete().eq('rate_date', RATE_DATE);
  });

  it('converts the other currency at the latest rate and says which', async () => {
    const { error } = await admin.from('exchange_rates').upsert(rates);
    if (error) throw error;
    await signInAs(switcher.email);
    const summary = await getDashboardSummary();
    // (₱1,000.00 − ₱50.00) + ($100.00 − $10.13) × 69.292 / 1.082 (₱5,755.33)
    expect(summary?.balanceMinor).toBe(670_533);
    // $10.13 → ₱648.73, plus ₱50.00
    expect(summary?.current.expensesMinor).toBe(69_873);
    // The breakdown's slices and the cash-flow totals add up to the same tile.
    expect(summary?.breakdown.totalMinor).toBe(69_873);
    expect(
      summary?.breakdown.slices.reduce((sum, s) => sum + s.amountMinor, 0),
    ).toBe(69_873);
    expect(summary?.cashFlow.totals.expensesMinor).toBe(69_873);
    expect(summary?.convertedAt).toBe(RATE_DATE);
  });

  it('still refuses to add the currencies together with no rates stored', async () => {
    rateSource.none = true;
    try {
      await signInAs(switcher.email);
      await expect(getDashboardSummary()).rejects.toThrow(MixedCurrencyError);
    } finally {
      rateSource.none = false;
    }
  });
});
