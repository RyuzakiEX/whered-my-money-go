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

import { addDays, endOfMonth } from '@/lib/core/dates/calendar-date';
import { presetRange } from '@/lib/core/dates/date-range';
import { MixedCurrencyError } from '@/lib/core/money/arithmetic';
import { todayIn } from '@/lib/utils/today';
import type { TablesInsert } from '@/types/database';

/**
 * M5-B05: listBudgets against the local stack — each budget with progress
 * that matches a hand-computed expectation, unbudgeted spending listed, a
 * constant number of round trips however many budgets, and nothing of a
 * second user's.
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
const { currentBudgetPeriod, listBudgets } =
  await import('@/lib/server/queries/budgets');

const admin = createAdminClient();
const password = `pw-${randomUUID()}`;
const users: string[] = [];

async function createUser() {
  const email = `m5-b05q-${randomUUID()}@example.test`;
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

async function account(userId: string, name = 'Wallet') {
  const { data, error } = await admin
    .from('accounts')
    .insert({ user_id: userId, name, type: 'cash', currency: 'PHP' })
    .select('id')
    .single();
  if (error) throw error;
  return data.id;
}

async function budget(
  userId: string,
  categoryId: string,
  periodStart: string,
  amountMinor: number,
  currency = 'PHP',
) {
  const { error } = await admin.from('budgets').insert({
    user_id: userId,
    category_id: categoryId,
    amount_minor: amountMinor,
    currency,
    period_start: periodStart,
  });
  if (error) throw error;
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
let food: string;
let transport: string;
let shopping: string;
let salary: string;

beforeAll(async () => {
  owner = await createUser();
  other = await createUser();
  food = await seeded(owner.id, 'Food');
  transport = await seeded(owner.id, 'Transportation');
  shopping = await seeded(owner.id, 'Shopping');
  salary = await seeded(owner.id, 'Salary');
  const wallet = await account(owner.id);
  const bank = await account(owner.id, 'Bank');

  // Spec §11's Food and Transportation rows, plus unbudgeted Shopping.
  await budget(owner.id, food, period.from, 1_000_000);
  await budget(owner.id, transport, period.from, 400_000);
  const group = randomUUID();
  await seed([
    {
      user_id: owner.id,
      account_id: wallet,
      type: 'expense',
      category_id: food,
      amount_minor: 500_000,
      occurred_on: period.from,
    },
    {
      user_id: owner.id,
      account_id: wallet,
      type: 'expense',
      category_id: food,
      amount_minor: 220_000,
      occurred_on: today,
    },
    {
      user_id: owner.id,
      account_id: wallet,
      type: 'expense',
      category_id: transport,
      amount_minor: 480_000,
      occurred_on: period.from,
    },
    {
      user_id: owner.id,
      account_id: wallet,
      type: 'expense',
      category_id: shopping,
      amount_minor: 540_000,
      occurred_on: period.from,
    },
    // Excluded: scheduled, last month, income, uncategorised, a transfer.
    {
      user_id: owner.id,
      account_id: wallet,
      type: 'expense',
      category_id: food,
      amount_minor: 9_999_999,
      occurred_on: addDays(today, 1),
    },
    {
      user_id: owner.id,
      account_id: wallet,
      type: 'expense',
      category_id: food,
      amount_minor: 7_777_777,
      occurred_on: prior.from,
    },
    {
      user_id: owner.id,
      account_id: wallet,
      type: 'income',
      category_id: salary,
      amount_minor: 5_000_000,
      occurred_on: period.from,
    },
    {
      user_id: owner.id,
      account_id: wallet,
      type: 'expense',
      amount_minor: 123_400,
      occurred_on: period.from,
    },
    {
      user_id: owner.id,
      account_id: wallet,
      type: 'transfer',
      amount_minor: 300_000,
      occurred_on: period.from,
      transfer_group_id: group,
      transfer_direction: 'out',
    },
    {
      user_id: owner.id,
      account_id: bank,
      type: 'transfer',
      amount_minor: 300_000,
      occurred_on: period.from,
      transfer_group_id: group,
      transfer_direction: 'in',
    },
  ]);

  // The second user budgets and spends in their own Food.
  const otherFood = await seeded(other.id, 'Food');
  const otherWallet = await account(other.id);
  await budget(other.id, otherFood, period.from, 50_000);
  await seed([
    {
      user_id: other.id,
      account_id: otherWallet,
      type: 'expense',
      category_id: otherFood,
      amount_minor: 88_800,
      occurred_on: period.from,
    },
  ]);
});

beforeEach(async () => {
  await signInAs(owner.email);
});

afterAll(async () => {
  for (const id of users) {
    const { error } = await admin.auth.admin.deleteUser(id);
    if (error) throw error;
  }
});

describe('listBudgets', () => {
  it('lists this month’s budgets with their progress, by category name', async () => {
    const view = await listBudgets();
    expect(view).toMatchObject({
      today,
      currency: 'PHP',
      periodStart: period.from,
      periodEnd: period.to,
    });
    expect(
      view?.items.map((i) => [
        i.category.name,
        i.progress.budgetMinor,
        i.progress.spentMinor,
        i.progress.remainingMinor,
        i.progress.status,
      ]),
    ).toEqual([
      ['Food', 1_000_000, 720_000, 280_000, 'on_track'],
      ['Transportation', 400_000, 480_000, -80_000, 'exceeded'],
    ]);
  });

  it('excludes scheduled, prior-month, income, uncategorised and transfer rows from spend', async () => {
    const view = await listBudgets();
    const foodRow = view?.items.find((i) => i.budget.categoryId === food);
    // 500,000 + 220,000 only: not the future 9,999,999 or last month's 7,777,777.
    expect(foodRow?.progress.spentMinor).toBe(720_000);
  });

  it('lists spending in unbudgeted categories separately, so none is hidden', async () => {
    const view = await listBudgets();
    expect(
      view?.unbudgeted.map((u) => [u.category.name, u.spentMinor]),
    ).toEqual([['Shopping', 540_000]]);
  });

  it('totals the budgeted rows, with remaining unclamped', async () => {
    expect((await listBudgets())?.totals).toEqual({
      budgetMinor: 1_400_000,
      spentMinor: 1_200_000,
      remainingMinor: 200_000,
    });
  });

  it('shows a past period with its own spend', async () => {
    await budget(owner.id, food, prior.from, 8_000_000);
    const view = await listBudgets(prior.from);
    expect(view?.periodEnd).toBe(prior.to);
    expect(
      view?.items.map((i) => [
        i.category.name,
        i.progress.spentMinor,
        i.progress.daysRemaining,
      ]),
    ).toEqual([['Food', 7_777_777, 0]]);
  });

  it('throws on a period start that is not the 1st: a caller bug', async () => {
    await expect(listBudgets(addDays(period.from, 1))).rejects.toThrow(
      RangeError,
    );
  });

  it("shows none of another user's budgets or spend", async () => {
    const view = await listBudgets();
    const ids = view?.items.map((i) => i.budget.categoryId) ?? [];
    expect(ids).not.toContain(await seeded(other.id, 'Food'));
    expect(view?.unbudgeted.map((u) => u.spentMinor)).not.toContain(88_800);

    await signInAs(other.email);
    const theirs = await listBudgets();
    expect(theirs?.items.map((i) => i.progress.spentMinor)).toEqual([88_800]);
  });

  it('answers null when signed out', async () => {
    jar.clear();
    expect(await listBudgets()).toBeNull();
  });

  it('makes the same number of round trips with 1 budget or 12', async () => {
    const small = await createUser();
    const big = await createUser();
    const smallFood = await seeded(small.id, 'Food');
    await budget(small.id, smallFood, period.from, 1_000);

    const bigWallet = await account(big.id);
    const expenseCategories =
      (
        await admin
          .from('categories')
          .select('id')
          .eq('user_id', big.id)
          .eq('type', 'expense')
      ).data ?? [];
    expect(expenseCategories.length).toBeGreaterThanOrEqual(8);
    for (const c of expenseCategories) {
      await budget(big.id, c.id, period.from, 100_000);
    }
    await seed(
      expenseCategories.flatMap((c, i) =>
        Array.from({ length: 5 }, (_, j) => ({
          user_id: big.id,
          account_id: bigWallet,
          type: 'expense' as const,
          category_id: c.id,
          amount_minor: 100 + i + j,
          occurred_on: period.from,
        })),
      ),
    );

    await signInAs(small.email);
    const smallCalls = await restCalls(() => listBudgets());
    await signInAs(big.email);
    let bigView: Awaited<ReturnType<typeof listBudgets>> = null;
    const bigCalls = await restCalls(async () => {
      bigView = await listBudgets();
    });
    expect(bigView!.items).toHaveLength(expenseCategories.length);
    expect(bigCalls).toBe(smallCalls);
  });

  it('lists a budget in another currency separately, uncompared, instead of failing', async () => {
    const switcher = await createUser();
    const switcherFood = await seeded(switcher.id, 'Food');
    const switcherTransport = await seeded(switcher.id, 'Transportation');
    // Set before the profile's currency changed (here: inserted as USD).
    await budget(switcher.id, switcherFood, period.from, 50_000, 'USD');
    await budget(switcher.id, switcherTransport, period.from, 70_000);
    await signInAs(switcher.email);
    const view = await listBudgets();
    expect(view?.items.map((i) => i.category.name)).toEqual(['Transportation']);
    expect(
      view?.otherCurrency.map((o) => [o.category.name, o.budget.currency]),
    ).toEqual([['Food', 'USD']]);
    expect(view?.totals.budgetMinor).toBe(70_000);
  });

  it('converts spend in another currency at the latest rate, or refuses with none stored', async () => {
    const mixed = await createUser();
    const mixedFood = await seeded(mixed.id, 'Food');
    const usd = await admin
      .from('accounts')
      .insert({
        user_id: mixed.id,
        name: 'Dollars',
        type: 'cash',
        currency: 'USD',
      })
      .select('id')
      .single();
    if (usd.error) throw usd.error;
    const { error } = await admin.from('transactions').insert({
      user_id: mixed.id,
      account_id: usd.data.id,
      type: 'expense',
      category_id: mixedFood,
      amount_minor: 1_000,
      currency: 'USD',
      occurred_on: period.from,
    });
    if (error) throw error;
    await budget(mixed.id, mixedFood, period.from, 100_000);

    // M9-B12, ADR-0008. Dated far ahead so a rate the local job fetches
    // mid-run can never be the latest; written with the service role.
    const rateDate = '2099-01-02';
    const rates = await admin.from('exchange_rates').upsert([
      { rate_date: rateDate, currency: 'PHP', per_eur: 69.292 },
      { rate_date: rateDate, currency: 'USD', per_eur: 1.082 },
      { rate_date: rateDate, currency: 'JPY', per_eur: 174.42 },
    ]);
    if (rates.error) throw rates.error;
    try {
      await signInAs(mixed.email);
      const view = await listBudgets();
      // $10.00 × 69.292 / 1.082 = ₱640.4066… → ₱640.41, against a PHP limit.
      expect(view?.items.map((i) => i.progress.spentMinor)).toEqual([64_041]);
      expect(view?.totals.spentMinor).toBe(64_041);
      expect(view?.convertedAt).toBe(rateDate);
    } finally {
      // Only this test's rows: a developer's real local rates stay.
      await admin.from('exchange_rates').delete().eq('rate_date', rateDate);
    }

    // With no rates at all, a sum across currencies must not render.
    rateSource.none = true;
    try {
      await expect(listBudgets()).rejects.toThrow(MixedCurrencyError);
    } finally {
      rateSource.none = false;
    }
  });

  it('reads no rates when every figure is in the profile currency', async () => {
    const plain = await createUser();
    const plainFood = await seeded(plain.id, 'Food');
    await budget(plain.id, plainFood, period.from, 100_000);
    await signInAs(plain.email);
    const view = await listBudgets();
    expect(view?.convertedAt).toBeNull();
  });

  it('orders categories case-insensitively', async () => {
    const lower = await createUser();
    const { data, error } = await admin
      .from('categories')
      .insert({
        user_id: lower.id,
        name: 'aardvark care',
        type: 'expense',
        icon: 'tag',
      })
      .select('id')
      .single();
    if (error) throw error;
    await budget(lower.id, data.id, period.from, 1_000);
    await budget(lower.id, await seeded(lower.id, 'Food'), period.from, 1_000);
    await signInAs(lower.email);
    expect((await listBudgets())?.items.map((i) => i.category.name)).toEqual([
      'aardvark care',
      'Food',
    ]);
  });
});

describe('the current period (M5-B06)', () => {
  // 2026-09-30T16:30Z is 00:30 on 1 October in Manila (UTC+8), and still the
  // last evening of September in UTC.
  const manilaMidnightPast = new Date('2026-09-30T16:30:00Z');
  const justBefore = new Date('2026-09-30T15:59:59Z');

  it("begins at the user's midnight, not UTC's", () => {
    expect(currentBudgetPeriod('Asia/Manila', manilaMidnightPast)).toBe(
      '2026-10-01',
    );
    expect(currentBudgetPeriod('UTC', manilaMidnightPast)).toBe('2026-09-01');
  });

  it('is still the old month one second before the user’s midnight', () => {
    expect(currentBudgetPeriod('Asia/Manila', justBefore)).toBe('2026-09-01');
  });

  it('runs behind UTC for a user west of it', () => {
    // 03:00Z on 1 October is still 30 September in New York.
    expect(
      currentBudgetPeriod('America/New_York', new Date('2026-10-01T03:00:00Z')),
    ).toBe('2026-09-01');
  });
});

describe('read-only periods (M5-B06)', () => {
  beforeEach(async () => {
    await signInAs(owner.email);
  });

  it('marks this month and next writable', async () => {
    expect(await listBudgets()).toMatchObject({
      access: 'current',
      readOnly: false,
    });
    const next = addDays(period.to, 1);
    expect(await listBudgets(next)).toMatchObject({
      access: 'next',
      readOnly: false,
    });
  });

  it('marks a past period read-only, and one beyond next month too', async () => {
    expect(await listBudgets(prior.from)).toMatchObject({
      access: 'past',
      readOnly: true,
    });
    const afterNext = addDays(endOfMonth(addDays(period.to, 1)), 1);
    expect(await listBudgets(afterNext)).toMatchObject({
      access: 'beyond',
      readOnly: true,
    });
  });
});
