import { randomUUID } from 'node:crypto';

import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { addDays, endOfMonth } from '@/lib/core/dates/calendar-date';
import { computeSafeToSpend } from '@/lib/core/safe-to-spend';
import {
  InvalidHorizonError,
  type TimelineFilters,
  type TimelineHorizonDays,
} from '@/lib/core/timeline';
import type { TablesInsert } from '@/types/database';

import { generateDemoData } from '../../scripts/seed-demo/generate.mjs';

import { demoDue, demoRuleIds, demoRuleRows } from './demo-rules';

/**
 * M8-B06: getTimeline against the local stack: spec §10 from real rows, which
 * movements and rules count, a paid bill counted once, a constant number of
 * round trips, and nothing of a second user's.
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

const clock: { today: string | null } = { today: null };
vi.mock('@/lib/utils/today', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/utils/today')>();
  return {
    ...real,
    todayIn: (timeZone: string) => clock.today ?? real.todayIn(timeZone),
  };
});

const { createAdminClient } = await import('@/lib/server/supabase/admin');
const { createServerSupabaseClient } =
  await import('@/lib/server/supabase/server');
const { getSafeToSpendInput } =
  await import('@/lib/server/queries/safe-to-spend');
const { getTimeline, getUnrecorded } =
  await import('@/lib/server/queries/timeline');
const { todayIn } = await import('@/lib/utils/today');

const admin = createAdminClient();
const password = `pw-${randomUUID()}`;
const users: string[] = [];

/**
 * The 9th of NEXT month. account_balances uses the database's own clock, so
 * nothing may be dated between the real today and this one: balances here
 * come from opening balances alone.
 */
const realToday = todayIn('Asia/Manila');
const TODAY = `${addDays(endOfMonth(realToday), 1).slice(0, 8)}09`;
const day = (n: number) => `${TODAY.slice(0, 8)}${String(n).padStart(2, '0')}`;
const ahead = (days: number) => addDays(TODAY, days);

async function must<T>(
  query: PromiseLike<{ data: T; error: { message: string } | null }>,
): Promise<NonNullable<T>> {
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return data as NonNullable<T>;
}

/** A new signed-in user, with helpers that write as the admin. */
async function newUser() {
  const email = `m8-b06-${randomUUID()}@example.test`;
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (error) throw error;
  const id = data.user.id;
  users.push(id);
  jar.clear();
  const client = await createServerSupabaseClient();
  const signIn = await client.auth.signInWithPassword({ email, password });
  if (signIn.error) throw signIn.error;

  const account = async (
    name: string,
    openingMinor: number,
    extra: Partial<TablesInsert<'accounts'>> = {},
  ) => {
    const row = {
      user_id: id,
      name,
      type: 'bank' as const,
      currency: 'PHP',
      opening_balance_minor: openingMinor,
      ...extra,
    };
    return (
      await must(admin.from('accounts').insert(row).select('id').single())
    ).id;
  };
  const transaction = async (
    accountId: string,
    type: 'income' | 'expense',
    amountMinor: number,
    occurredOn: string,
    extra: Partial<TablesInsert<'transactions'>> = {},
  ) => {
    const row = {
      user_id: id,
      account_id: accountId,
      type,
      amount_minor: amountMinor,
      currency: 'PHP',
      occurred_on: occurredOn,
      ...extra,
    };
    return (
      await must(admin.from('transactions').insert(row).select('id').single())
    ).id;
  };
  const rule = async (
    accountId: string,
    type: 'income' | 'expense',
    amountMinor: number,
    startOn: string,
    extra: Partial<TablesInsert<'recurring_transactions'>> = {},
  ) => {
    const row = {
      user_id: id,
      account_id: accountId,
      type,
      amount_minor: amountMinor,
      currency: 'PHP',
      frequency: 'monthly' as const,
      start_on: startOn,
      ...extra,
    };
    return (
      await must(
        admin.from('recurring_transactions').insert(row).select('id').single(),
      )
    ).id;
  };
  const transfer = async (from: string, to: string, amountMinor: number) => {
    const group = randomUUID();
    const leg = (accountId: string, direction: 'out' | 'in') => ({
      user_id: id,
      account_id: accountId,
      type: 'transfer' as const,
      amount_minor: amountMinor,
      currency: 'PHP',
      occurred_on: day(20),
      transfer_group_id: group,
      transfer_direction: direction,
    });
    await must(
      admin
        .from('transactions')
        .insert([leg(from, 'out'), leg(to, 'in')])
        .select('id'),
    );
  };
  return { id, account, transaction, rule, transfer };
}

/** The timeline, with its events in one list. */
async function read(
  horizonDays: TimelineHorizonDays = 30,
  filters?: TimelineFilters,
) {
  const view = await getTimeline(horizonDays, filters);
  if (!view) throw new Error('no view');
  const events = view.result.days.flatMap((d) => d.events);
  return { ...view, events, dates: events.map((e) => e.date) };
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

beforeEach(() => {
  clock.today = TODAY;
});

afterAll(async () => {
  for (const id of users) {
    const { error } = await admin.auth.admin.deleteUser(id);
    if (error) throw error;
  }
});

/** Spec §10, half of it from recurring rules. */
async function specS10(user: Awaited<ReturnType<typeof newUser>>) {
  // One occurrence each: 30 days from 9 February reach 10 March.
  const end_on = endOfMonth(TODAY);
  const bank = await user.account('BPI', 3_700_000);
  await user.account('Cash', 500_000, { type: 'cash' });
  const card = await user.account('Card', 0, { type: 'credit_card' });
  const salary = await user.rule(bank, 'income', 3_500_000, '2026-01-10', {
    description: 'Salary',
    end_on,
  });
  await user.rule(bank, 'expense', 1_500_000, '2026-01-12', {
    description: 'Rent',
    end_on,
  });
  await user.transaction(card, 'expense', 850_000, day(15), {
    description: 'Credit Card',
  });
  await user.transaction(bank, 'income', 1_200_000, day(20), {
    description: 'Freelance',
  });
  await user.rule(bank, 'expense', 180_000, '2026-01-25', {
    description: 'Internet',
    end_on,
  });
  return { bank, card, salary };
}

describe('getTimeline', () => {
  it('is null without a session', async () => {
    jar.clear();
    expect(await getTimeline(30)).toBeNull();
  });

  it('refuses any other horizon before reading anything', async () => {
    await newUser();
    let refused: unknown;
    const calls = await restCalls(async () => {
      refused = await getTimeline(45 as TimelineHorizonDays).catch(
        (error: unknown) => error,
      );
    });
    expect(refused).toBeInstanceOf(InvalidHorizonError);
    expect(calls).toBe(0);
  });

  it('a new user has an empty timeline, not an error', async () => {
    await newUser();
    expect(await getTimeline(30)).toMatchObject({
      result: { days: [], openingBalanceMinor: 0, truncated: false },
      accounts: 'none',
      convertedAt: null,
    });
  });

  it('reproduces spec §10, from rules and transactions together', async () => {
    const user = await newUser();
    const { bank, salary } = await specS10(user);
    const { result, events, accounts } = await read();

    expect(result.openingBalanceMinor).toBe(4_200_000);
    expect(
      events.map((e) => [
        e.date,
        e.label,
        e.sourceKind,
        e.signedAmountMinor,
        e.projectedBalanceAfterMinor,
      ]),
    ).toEqual([
      [day(10), 'Salary', 'recurring', 3_500_000, 7_700_000],
      [day(12), 'Rent', 'recurring', -1_500_000, 6_200_000],
      [day(15), 'Credit Card', 'scheduled', -850_000, 5_350_000],
      [day(20), 'Freelance', 'scheduled', 1_200_000, 6_550_000],
      [day(25), 'Internet', 'recurring', -180_000, 6_370_000],
    ]);
    expect(events[0]).toMatchObject({
      sourceId: `${salary}:${day(10)}`,
      accountId: bank,
      recurringTransactionId: salary,
    });
    expect(result.shortfallDate).toBeNull();
    expect(accounts).toBe('counted');
  });

  it('includes both ends of the horizon and nothing outside it', async () => {
    const user = await newUser();
    const bank = await user.account('Bank', 1_000_000);
    await user.rule(bank, 'expense', 100, TODAY, { frequency: 'weekly' });
    await user.transaction(bank, 'expense', 200, TODAY); // already happened
    await user.transaction(bank, 'expense', 300, ahead(1));
    await user.transaction(bank, 'expense', 400, ahead(7));
    await user.transaction(bank, 'expense', 500, ahead(8));

    const { result, events } = await read(7);
    expect(result.horizon).toEqual({ from: TODAY, to: ahead(7) });
    expect(events.map((e) => [e.date, e.amountMinor])).toEqual([
      [TODAY, 100],
      [ahead(1), 300],
      [ahead(7), 400],
      [ahead(7), 100],
    ]);
    expect((await read(90)).events).toHaveLength(13 + 3);
  });

  it("starts from the user's own today, not the server's", async () => {
    clock.today = null;
    const days: string[] = [];
    // Never on the same date: 25 hours apart.
    for (const timezone of ['Pacific/Pago_Pago', 'Pacific/Kiritimati']) {
      const user = await newUser();
      await must(
        admin
          .from('profiles')
          .update({ timezone })
          .eq('id', user.id)
          .select('id'),
      );
      const { result } = await read(7);
      expect(result.horizon.to).toBe(addDays(result.horizon.from, 7));
      days.push(result.horizon.from);
    }
    expect(days[0] && days[1] && days[0] < days[1]).toBe(true);
  });

  it('leaves out rules that cannot fire, or not on spendable money', async () => {
    const user = await newUser();
    const bank = await user.account('Bank', 1_000_000);
    const fund = await user.account('Fund', 9_000_000, {
      exclude_from_safe_to_spend: true,
    });
    const closed = await user.account('Closed', 9_000_000, {
      archived_at: new Date().toISOString(),
    });
    await user.rule(bank, 'expense', 1, day(12), { is_active: false });
    await user.rule(bank, 'expense', 2, '2026-01-12', { end_on: ahead(-1) });
    await user.rule(bank, 'expense', 4, ahead(31));
    await user.rule(fund, 'expense', 8, day(12));
    await user.rule(closed, 'expense', 16, day(12));
    // Kept: the last occurrence falls on the end date.
    await user.rule(bank, 'expense', 32, '2026-01-12', { end_on: day(12) });

    const { result, events } = await read();
    expect(events.map((e) => e.amountMinor)).toEqual([32]);
    expect(result.openingBalanceMinor).toBe(1_000_000);
  });

  it('names an event by its description, else what it is', async () => {
    const user = await newUser();
    const bank = await user.account('Bank', 1_000_000);
    const category = await must(
      admin
        .from('categories')
        .select('id, name')
        .eq('user_id', user.id)
        .eq('type', 'expense')
        .limit(1)
        .single(),
    );
    await user.rule(bank, 'expense', 4, day(20), { category_id: category.id });
    await user.rule(bank, 'expense', 3, day(20));
    await user.rule(bank, 'income', 2, day(20));
    await user.transaction(bank, 'expense', 1, day(20));
    const { events } = await read();
    expect(events.map((e) => e.label)).toEqual([
      'Recurring income',
      category.name,
      'Recurring expense',
      'Scheduled expense',
    ]);
    expect(events[1]?.categoryId).toBe(category.id);
  });

  describe('a scheduled transfer', () => {
    async function accounts() {
      const user = await newUser();
      return {
        user,
        bank: await user.account('Bank', 5_000_000),
        wallet: await user.account('Wallet', 0, { type: 'ewallet' }),
        fund: await user.account('Fund', 0, {
          exclude_from_safe_to_spend: true,
        }),
      };
    }

    it('TIMELINE_FIXTURE_TRANSFER: between spendable accounts is no event', async () => {
      const { user, bank, wallet } = await accounts();
      await user.transfer(bank, wallet, 70_000);
      expect((await read()).result).toMatchObject({
        days: [],
        endingBalanceMinor: 5_000_000,
      });
    });

    it('TIMELINE_FIXTURE_TRANSFER_TO_EXCLUDED: is money leaving', async () => {
      const { user, bank, fund } = await accounts();
      await user.transfer(bank, fund, 70_000);
      const { events, result } = await read();
      expect(events).toMatchObject([
        { label: 'Transfer to Fund', direction: 'out', accountId: bank },
      ]);
      expect(result.endingBalanceMinor).toBe(4_930_000);
    });

    it('back from an excluded account is left out until it happens', async () => {
      const { user, bank, fund } = await accounts();
      await user.transfer(fund, bank, 70_000);
      expect((await read()).events).toEqual([]);
    });
  });

  describe('a payment recorded against a rule', () => {
    async function rent() {
      const user = await newUser();
      const bank = await user.account('Bank', 5_000_000);
      const rule = await user.rule(bank, 'expense', 1_500_000, '2026-01-12', {
        description: 'Rent',
      });
      const pay = (occurredOn: string, occurrenceOn: string, on = bank) =>
        user.transaction(on, 'expense', 1_500_000, occurredOn, {
          recurring_transaction_id: rule,
          recurring_occurrence_on: occurrenceOn,
        });
      return { user, bank, rule, pay };
    }
    const next = `${ahead(30).slice(0, 8)}12`;

    it('paid early, the bill is gone and the next one stays', async () => {
      const { pay } = await rent();
      expect((await read(60)).dates.slice(0, 2)).toEqual([day(12), next]);
      await pay(TODAY, day(12));
      expect((await read(60)).dates[0]).toBe(next);
    });

    it('paid in the month before, it settles the bill it names', async () => {
      const { pay } = await rent();
      await pay(ahead(-9), day(12)); // the last day of last month
      expect((await read(30)).dates).toEqual([]);
    });

    it('scheduled, it counts once, on the day it will be paid', async () => {
      const { pay, rule } = await rent();
      const id = await pay(day(11), day(12));
      expect((await read(30)).events).toMatchObject([
        {
          sourceId: id,
          sourceKind: 'scheduled',
          date: day(11),
          recurringTransactionId: rule,
        },
      ]);
    });

    it('from an excluded account still settles it', async () => {
      const { user, pay } = await rent();
      const fund = await user.account('Fund', 0, {
        exclude_from_safe_to_spend: true,
      });
      await pay(TODAY, day(12), fund);
      expect((await read(30)).dates).toEqual([]);
    });

    it.each([
      ['before today', -8],
      ['after the horizon', 10],
    ])(
      'naming a date %s that is not an occurrence settles its month',
      async (_, offset) => {
        const { pay } = await rent();
        expect((await read(7)).dates).toEqual([day(12)]);
        await pay(TODAY, ahead(offset));
        expect((await read(7)).dates).toEqual([]);
      },
    );

    it('an unlinked payment settles nothing', async () => {
      const { user, bank } = await rent();
      await user.transaction(bank, 'expense', 1_500_000, TODAY);
      expect((await read(30)).dates).toEqual([day(12)]);
    });
  });

  it('agrees with Safe to Spend to the end of the month', async () => {
    const user = await newUser();
    const { bank } = await specS10(user);
    const fund = await user.account('Fund', 0, {
      exclude_from_safe_to_spend: true,
    });
    await user.transfer(bank, fund, 70_000);
    // Every way a rule reaches, or must not reach, both figures.
    const card = await user.account('Visa', 0, { type: 'credit_card' });
    await user.rule(card, 'expense', 25_000, '2026-01-21');
    await user.rule(bank, 'expense', 1_000, day(9), { frequency: 'weekly' });
    await user.rule(fund, 'expense', 999_999, day(14));
    await user.rule(bank, 'expense', 999_999, day(14), { is_active: false });
    const gym = await user.rule(bank, 'expense', 200_000, '2026-01-18');
    await user.transaction(bank, 'expense', 210_000, day(10), {
      recurring_transaction_id: gym,
      recurring_occurrence_on: day(18),
    });

    const view = await getSafeToSpendInput();
    if (!view) throw new Error('no view');
    const sts = computeSafeToSpend(view.input);
    const term = (key: string) =>
      sts.terms.find((t) => t.key === key)?.totalMinor ?? NaN;
    const { events, result } = await read(30);
    const inMonth = events.filter((e) => e.date <= endOfMonth(TODAY));
    const total = (direction: 'in' | 'out') =>
      inMonth
        .filter((e) => e.direction === direction)
        .reduce((sum, e) => sum + e.amountMinor, 0);

    expect(result.openingBalanceMinor).toBe(term('currentBalance'));
    expect(total('in')).toBe(term('expectedIncome'));
    expect(total('out')).toBe(term('upcomingExpenses') + term('debtPayments'));

    // Salary by rule, and one freelance payment.
    expect(total('in')).toBe(3_500_000 + 1_200_000);
    // The scheduled card payment and the rule on a card.
    expect(term('debtPayments')).toBe(850_000 + 25_000);
    const weeks = Array.from({ length: 4 }, (_, k) => ahead(7 * k)).filter(
      (date) => date <= endOfMonth(TODAY),
    ).length;
    // Rent, internet, the transfer to the fund, the gym as it was paid.
    expect(term('upcomingExpenses')).toBe(
      1_500_000 + 180_000 + 70_000 + 210_000 + weeks * 1_000,
    );
  });

  describe('what a payment can be recorded for (M8-F06)', () => {
    it('gives each recurring event its rule’s own terms, and a one-off none', async () => {
      const user = await newUser();
      const bank = await user.account('Bank', 5_000_000);
      const id = await user.rule(bank, 'income', 3_500_000, day(12));
      await user.transaction(bank, 'expense', 100, day(13));
      const view = await getTimeline(7);
      expect(view?.recordable).toEqual({
        [`${id}:${day(12)}`]: {
          ruleId: id,
          occurrenceOn: day(12),
          label: 'Recurring income',
          type: 'income',
          accountId: bank,
          amountMinor: 3_500_000,
          currency: 'PHP',
          categoryName: null,
          description: null,
        },
      });
    });

    it('lists the last 31 days’ unpaid ones, and moves no balance', async () => {
      const user = await newUser();
      const bank = await user.account('Bank', 5_000_000);
      const fund = await user.account('Fund', 0, {
        exclude_from_safe_to_spend: true,
      });
      const yearly = (description: string, startOn: string, more = {}) =>
        user.rule(bank, 'expense', 100, startOn, {
          frequency: 'yearly',
          description,
          ...more,
        });
      await yearly('Today', TODAY);
      await yearly('Yesterday', ahead(-1));
      await yearly('Oldest', ahead(-31));
      await yearly('Too old', ahead(-32));
      await yearly('Ended since', ahead(-3), { end_on: ahead(-2) });
      await yearly('Paused', ahead(-3), { is_active: false });
      await user.rule(fund, 'expense', 100, ahead(-3));
      const paid = await yearly('Paid', ahead(-3));
      await user.transaction(bank, 'expense', 100, ahead(-20), {
        recurring_transaction_id: paid,
        recurring_occurrence_on: ahead(-3),
      });

      expect(
        (await getUnrecorded())?.map((o) => [o.label, o.occurrenceOn]),
      ).toEqual([
        ['Yesterday', ahead(-1)],
        ['Ended since', ahead(-3)],
        ['Oldest', ahead(-31)],
      ]);
      expect((await read(7)).events.map((e) => e.label)).toEqual(['Today']);
    });

    it('is never another user’s', async () => {
      const other = await newUser();
      const bank = await other.account('Bank', 0);
      await other.rule(bank, 'expense', 100, ahead(-3));
      expect(await getUnrecorded()).toHaveLength(1);
      await newUser();
      expect(await getUnrecorded()).toEqual([]);
    });
  });

  it('takes the same number of round trips however much the user owns', async () => {
    const user = await newUser();
    const { bank } = await specS10(user);
    const before = await restCalls(() => read(90));
    for (let i = 0; i < 5; i++) {
      await user.account(`Extra ${String(i)}`, 1_000);
      await user.rule(bank, 'expense', 1, TODAY, { frequency: 'weekly' });
    }
    expect(await restCalls(() => read(90))).toBe(before);
    // The profile, the accounts, the schedule.
    expect(before).toBe(3);
  });

  it('past the cap, keeps whole early days and says it stopped', async () => {
    const user = await newUser();
    const bank = await user.account('Bank', 5_000_000);
    const wallet = await user.account('Wallet', 0);
    const other = await user.account('Other', 0);
    const rows = (accountId: string, date: string, count: number) =>
      Array.from({ length: count }, () => ({
        user_id: user.id,
        account_id: accountId,
        type: 'expense' as const,
        amount_minor: 1,
        currency: 'PHP',
        occurred_on: date,
      }));
    await must(
      admin
        .from('transactions')
        .insert([
          ...rows(wallet, ahead(1), 1),
          ...rows(other, ahead(2), 400),
          ...rows(bank, ahead(3), 300),
          ...rows(wallet, ahead(5), 1),
        ])
        .select('id')
        .limit(1),
    );
    await user.rule(wallet, 'expense', 9, ahead(3));
    await user.rule(wallet, 'expense', 7, ahead(4));

    const all = await read();
    expect(all.result.truncated).toBe(true);
    expect(all.result.days.map((d) => [d.date, d.events.length])).toEqual([
      [ahead(1), 1],
      [ahead(2), 400],
    ]);
    // Filtered below the cap, what was never read still has to be disclosed,
    // and a rule after the gap must not look like the next thing due.
    const wallets = await read(30, { accountIds: [wallet] });
    expect(wallets.dates).toEqual([ahead(1), ahead(3)]);
    expect(wallets.result).toMatchObject({ truncated: true, isFiltered: true });
    // The day the read stopped on is whole.
    expect((await read(30, { accountIds: [bank] })).events).toHaveLength(300);
  });

  it("never includes a second user's data", async () => {
    await specS10(await newUser());
    const stranger = await newUser();
    const wallet = await stranger.account('Mine', 1_000);
    await stranger.rule(wallet, 'expense', 100, day(12));
    const { events, result } = await read();
    expect(events.map((e) => e.accountId)).toEqual([wallet]);
    expect(result.openingBalanceMinor).toBe(1_000);
  });

  describe('in another currency', () => {
    // Far ahead, so a rate the local job fetches mid-run is never the latest.
    const rateDate = '2099-01-03';
    afterEach(async () => {
      await admin.from('exchange_rates').delete().eq('rate_date', rateDate);
    });

    beforeEach(async () => {
      const { error } = await admin.from('exchange_rates').upsert([
        { rate_date: rateDate, currency: 'PHP', per_eur: 69.292 },
        { rate_date: rateDate, currency: 'USD', per_eur: 1.082 },
        { rate_date: rateDate, currency: 'JPY', per_eur: 174.42 },
      ]);
      if (error) throw error;
    });

    it('an excluded account in one needs no rates', async () => {
      const user = await newUser();
      await user.account('Bank', 1_000);
      await user.account('Dollars', 10_000, {
        currency: 'USD',
        exclude_from_safe_to_spend: true,
      });
      const { result, convertedAt } = await read();
      expect(result.openingBalanceMinor).toBe(1_000);
      expect(convertedAt).toBeNull();
    });

    it('drops an event worth less than the smallest unit', async () => {
      const user = await newUser();
      await must(
        admin
          .from('profiles')
          .update({ currency: 'JPY' })
          .eq('id', user.id)
          .select('id'),
      );
      const bank = await user.account('Bank', 1_000_000);
      await user.rule(bank, 'expense', 1, day(12)); // ₱0.01 is ¥0.03
      await user.transaction(bank, 'expense', 1, day(13));
      await user.transaction(bank, 'expense', 1_000, day(14));
      expect((await read()).events.map((e) => e.amountMinor)).toEqual([25]);
    });

    it('converts each event the same at every horizon', async () => {
      const user = await newUser();
      const usd = await user.account('Dollars', 10_000, { currency: 'USD' });
      await user.rule(usd, 'expense', 1_000, TODAY, {
        currency: 'USD',
        frequency: 'weekly',
      });
      await user.transaction(usd, 'income', 2_000, day(20), {
        currency: 'USD',
      });
      const { events, result, convertedAt } = await read(7);
      // $10.00 × 69.292 / 1.082 = ₱640.4066… → ₱640.41, on every occurrence.
      expect(events.map((e) => [e.amountMinor, e.currency])).toEqual([
        [64_041, 'PHP'],
        [64_041, 'PHP'],
      ]);
      expect(result.openingBalanceMinor).toBe(640_407);
      // What is paid is the rule's own amount, never the converted one.
      const view = await getTimeline(7);
      expect(
        Object.values(view?.recordable ?? {}).map((o) => [
          o.amountMinor,
          o.currency,
        ]),
      ).toEqual([
        [1_000, 'USD'],
        [1_000, 'USD'],
      ]);
      expect(convertedAt).toBe(rateDate);
      expect((await read(30)).events.map((e) => e.amountMinor)).toContain(
        128_081,
      );
    });
  });

  it('matches the demo seed (M4-B04), summed independently', async () => {
    clock.today = null;
    const data = generateDemoData(realToday);
    const user = await newUser();
    const ids = new Map<string, string>();
    for (const a of data.accounts) {
      ids.set(
        a.key,
        await user.account(a.name, a.openingBalanceMinor, {
          type: a.type,
          exclude_from_safe_to_spend: a.excludeFromSafeToSpend ?? false,
        }),
      );
    }
    const ruleRows = await must(
      admin
        .from('recurring_transactions')
        .insert(demoRuleRows(data, user.id, ids))
        .select('id, description, start_on'),
    );
    const ruleIds = demoRuleIds(data, ruleRows);
    const { error } = await admin.from('transactions').insert(
      data.transactions.map((t) => ({
        user_id: user.id,
        account_id: ids.get(t.account) ?? '',
        type: t.type,
        amount_minor: t.amountMinor,
        currency: 'PHP',
        description: t.description,
        occurred_on: t.occurredOn,
        transfer_group_id: t.transferGroupId,
        transfer_direction: t.transferDirection,
        recurring_transaction_id: ruleIds.get(t.rule ?? '') ?? null,
        recurring_occurrence_on: t.occurrenceOn,
      })),
    );
    if (error) throw error;

    // The generator's rows, added up here without any of the app's code.
    const spendable = data.accounts.filter((a) => !a.excludeFromSafeToSpend);
    const keys = new Set(spendable.map((a) => a.key));
    let balance = spendable.reduce((sum, a) => sum + a.openingBalanceMinor, 0);
    for (const t of data.transactions) {
      if (!keys.has(t.account) || t.occurredOn > realToday) continue;
      const incoming = t.type === 'income' || t.transferDirection === 'in';
      balance += incoming ? t.amountMinor : -t.amountMinor;
    }

    const { result, events } = await read(30);
    expect(result.openingBalanceMinor).toBe(balance);
    // The seed schedules a ₱3,150 bill in 5 days and a ₱15,000 invoice in 10;
    // the rest is its rules', without next month's rent, which is paid early.
    const coming = [
      { date: addDays(realToday, 5), signedMinor: -315_000 },
      { date: addDays(realToday, 10), signedMinor: 1_500_000 },
      ...demoDue(data, realToday, addDays(realToday, 30)),
    ].sort(
      (a, b) =>
        a.date.localeCompare(b.date) ||
        // Money in first, then the larger of two bills.
        Number(b.signedMinor > 0) - Number(a.signedMinor > 0) ||
        Math.abs(b.signedMinor) - Math.abs(a.signedMinor),
    );
    let running = balance;
    expect(
      events.map((e) => [
        e.date,
        e.signedAmountMinor,
        e.projectedBalanceAfterMinor,
      ]),
    ).toEqual(
      coming.map(({ date, signedMinor }) => {
        running += signedMinor;
        return [date, signedMinor, running];
      }),
    );
    // Every payment so far is linked, so nothing is missing.
    expect(await getUnrecorded()).toEqual([]);
  });
});
