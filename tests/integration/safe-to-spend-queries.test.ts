import { randomUUID } from 'node:crypto';

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { addDays, endOfMonth } from '@/lib/core/dates/calendar-date';
import { computeSafeToSpend } from '@/lib/core/safe-to-spend';
import type { TablesInsert } from '@/types/database';

import { generateDemoData } from '../../scripts/seed-demo/generate.mjs';

import { demoDue, demoRuleIds, demoRuleRows } from './demo-rules';

/**
 * M7-B04: getSafeToSpendInput against the local stack — spec §9's scenario
 * from real rows, what does and does not count, a constant number of round
 * trips, and nothing of a second user's.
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

// The app's today, when a test sets it. On the real one, a test run on the
// 31st would have no day left in the horizon to schedule a bill on.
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
const ahead = (days: number) => addDays(TODAY, days);
const day = (n: number) => `${TODAY.slice(0, 8)}${String(n).padStart(2, '0')}`;
const PERIOD_END = endOfMonth(TODAY);

async function must<T>(
  query: PromiseLike<{ data: T; error: { message: string } | null }>,
): Promise<NonNullable<T>> {
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return data as NonNullable<T>;
}

/** A new signed-in user, with helpers that write as the admin. */
async function newUser() {
  const email = `m7-b04-${randomUUID()}@example.test`;
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (error) throw error;
  const id = data.user.id;
  users.push(id);

  const signIn = async () => {
    jar.clear();
    const client = await createServerSupabaseClient();
    const { error: failed } = await client.auth.signInWithPassword({
      email,
      password,
    });
    if (failed) throw failed;
  };
  await signIn();

  return {
    id,
    signIn,
    account: async (
      name: string,
      openingMinor: number,
      extra: Partial<TablesInsert<'accounts'>> = {},
    ) =>
      (
        await must(
          admin
            .from('accounts')
            .insert({
              user_id: id,
              name,
              type: 'bank',
              currency: 'PHP',
              opening_balance_minor: openingMinor,
              ...extra,
            })
            .select('id')
            .single(),
        )
      ).id,
    transaction: async (
      accountId: string,
      type: 'income' | 'expense',
      amountMinor: number,
      occurredOn: string,
      extra: Partial<TablesInsert<'transactions'>> = {},
    ) =>
      (
        await must(
          admin
            .from('transactions')
            .insert({
              user_id: id,
              account_id: accountId,
              type,
              amount_minor: amountMinor,
              currency: 'PHP',
              occurred_on: occurredOn,
              ...extra,
            })
            .select('id')
            .single(),
        )
      ).id,
    transfer: async (
      from: string,
      to: string,
      amountMinor: number,
      occurredOn: string,
      description: string | null = null,
    ) => {
      const group = randomUUID();
      const legs = await must(
        admin
          .from('transactions')
          .insert(
            (
              [
                [from, 'out'],
                [to, 'in'],
              ] as const
            ).map(([accountId, direction]) => ({
              user_id: id,
              account_id: accountId,
              type: 'transfer' as const,
              amount_minor: amountMinor,
              currency: 'PHP',
              occurred_on: occurredOn,
              description,
              transfer_group_id: group,
              transfer_direction: direction,
            })),
          )
          .select('id, transfer_direction'),
      );
      const leg = (direction: 'out' | 'in') => {
        const found = legs.find((l) => l.transfer_direction === direction);
        if (!found) throw new Error('leg missing');
        return found.id;
      };
      return { out: leg('out'), in: leg('in') };
    },
    goal: async (
      name: string,
      targetMinor: number,
      extra: Partial<TablesInsert<'goals'>> = {},
    ) =>
      (
        await must(
          admin
            .from('goals')
            .insert({
              user_id: id,
              name,
              target_amount_minor: targetMinor,
              currency: 'PHP',
              ...extra,
            })
            .select('id')
            .single(),
        )
      ).id,
    contribution: async (
      goalId: string,
      amountMinor: number,
      occurredOn: string,
      transactionId: string | null = null,
    ) => {
      const { error: failed } = await admin.from('goal_contributions').insert({
        user_id: id,
        goal_id: goalId,
        amount_minor: amountMinor,
        currency: 'PHP',
        occurred_on: occurredOn,
        transaction_id: transactionId,
      });
      if (failed) throw failed;
    },
  };
}

async function read() {
  const view = await getSafeToSpendInput();
  if (!view) throw new Error('no view');
  const result = computeSafeToSpend(view.input);
  const term = (key: string) =>
    result.terms.find((t) => t.key === key)?.totalMinor;
  return { ...view, result, term };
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

/** Spec §9, as rows. */
async function specS9(user: Awaited<ReturnType<typeof newUser>>) {
  const cash = await user.account('Cash', 500_000, { type: 'cash' });
  const bpi = await user.account('BPI', 3_700_000);
  const card = await user.account('Card', 0, { type: 'credit_card' });
  const rent = await user.transaction(bpi, 'expense', 1_500_000, day(12), {
    description: 'Rent',
  });
  await user.transaction(bpi, 'expense', 180_000, day(25), {
    description: 'Internet',
  });
  await user.transaction(bpi, 'expense', 170_000, day(28), {
    description: 'Electricity',
  });
  await user.transaction(bpi, 'income', 1_500_000, day(20), {
    description: 'Freelance invoice',
  });
  await user.transaction(card, 'expense', 500_000, day(15), {
    description: 'Card minimum',
  });
  const goal = await user.goal('Emergency Fund', 10_000_000, {
    monthly_target_minor: 1_000_000,
  });
  return { cash, bpi, card, rent, goal };
}

describe('getSafeToSpendInput', () => {
  it('is null without a session', async () => {
    jar.clear();
    expect(await getSafeToSpendInput()).toBeNull();
  });

  it('a new user has an empty input, not an error', async () => {
    await newUser();
    expect((await read()).input).toEqual({
      today: TODAY,
      horizon: { from: TODAY, to: PERIOD_END },
      currency: 'PHP',
      accounts: [],
      scheduled: [],
      plannedSavings: [],
      receivedIncomeThisPeriodMinor: 0,
    });
  });

  it("spec §9's scenario reads ₱23,500, term by term", async () => {
    const user = await newUser();
    const { rent } = await specS9(user);
    const { result, input, convertedAt } = await read();

    expect(result.totalMinor).toBe(2_350_000);
    expect(result.status).toBe('green');
    expect(result.terms.map((t) => [t.key, t.totalMinor])).toEqual([
      ['currentBalance', 4_200_000],
      ['expectedIncome', 1_500_000],
      ['upcomingExpenses', 1_850_000],
      ['plannedSavings', 1_000_000],
      ['debtPayments', 500_000],
    ]);
    expect(input.scheduled.find((s) => s.label === 'Rent')).toEqual({
      id: rent,
      label: 'Rent',
      date: day(12),
      amountMinor: 1_500_000,
      currency: 'PHP',
      direction: 'out',
      isDebtPayment: false,
      sourceKind: 'transaction',
    });
    expect(convertedAt).toBeNull();
  });

  it('counts (today, periodEnd] on spendable accounts, and nothing else', async () => {
    const user = await newUser();
    const bank = await user.account('Bank', 1_000_000);
    const fund = await user.account('Fund', 20_000_000, {
      type: 'savings',
      exclude_from_safe_to_spend: true,
    });
    const closed = await user.account('Closed', 9_000_000, {
      archived_at: new Date().toISOString(),
    });
    // Counted: the last day of the period.
    await user.transaction(bank, 'expense', 100, PERIOD_END);
    // Not counted: today (actual), the next period, and accounts outside
    // the headline, whose balance it does not include either.
    await user.transaction(bank, 'expense', 1_000, TODAY);
    await user.transaction(bank, 'expense', 2_000, addDays(PERIOD_END, 1));
    await user.transaction(fund, 'expense', 4_000, day(20));
    await user.transaction(fund, 'income', 8_000, day(20));
    await user.transaction(closed, 'expense', 16_000, day(20));
    // Received income: this period, to today, on spendable accounts.
    await user.transaction(bank, 'income', 500, day(1));
    await user.transaction(bank, 'income', 50, TODAY);
    await user.transaction(bank, 'income', 7_000, addDays(day(1), -1));
    await user.transaction(fund, 'income', 9_000, day(2));

    const { input, result } = await read();
    expect(input.scheduled.map((s) => s.amountMinor)).toEqual([100]);
    expect(input.receivedIncomeThisPeriodMinor).toBe(550);
    expect(input.accounts.map((a) => a.name)).toEqual(['Bank']);
    expect(result.totalMinor).toBe(1_000_000 - 100);
  });

  describe('a scheduled transfer', () => {
    async function accounts() {
      const user = await newUser();
      return {
        user,
        bank: await user.account('Bank', 5_000_000),
        wallet: await user.account('Wallet', 0, { type: 'ewallet' }),
        fund: await user.account('Fund', 0, {
          type: 'savings',
          exclude_from_safe_to_spend: true,
        }),
      };
    }

    it('between two spendable accounts changes nothing', async () => {
      const { user, bank, wallet } = await accounts();
      await user.transfer(bank, wallet, 70_000, day(20));
      const { input, result } = await read();
      expect(input.scheduled).toEqual([]);
      expect(result.totalMinor).toBe(5_000_000);
    });

    it('into an excluded account is money leaving', async () => {
      const { user, bank, fund } = await accounts();
      const { out } = await user.transfer(bank, fund, 70_000, day(20));
      const { input, result, term } = await read();
      expect(input.scheduled).toMatchObject([
        { id: out, label: 'Transfer to Fund', direction: 'out' },
      ]);
      expect(term('upcomingExpenses')).toBe(70_000);
      expect(result.totalMinor).toBe(4_930_000);
    });

    it('out of an excluded account is not counted until it happens', async () => {
      const { user, bank, fund } = await accounts();
      await user.transfer(fund, bank, 70_000, day(20));
      expect((await read()).result.totalMinor).toBe(5_000_000);
    });

    it('to a card left out of Safe to Spend is a debt payment', async () => {
      const { user, bank } = await accounts();
      const card = await user.account('Card', -900_000, {
        type: 'credit_card',
        exclude_from_safe_to_spend: true,
      });
      await user.transfer(bank, card, 70_000, day(20), 'Card payment');
      const { term, result } = await read();
      expect(term('debtPayments')).toBe(70_000);
      expect(term('upcomingExpenses')).toBe(0);
      expect(result.totalMinor).toBe(4_930_000);
    });

    // ₱10,000 a month toward the goal, and ₱10,000 scheduled for it: one
    // ₱10,000, whichever leg of the transfer the contribution links.
    it.each(['out', 'in'] as const)(
      'for a goal is charged once (contribution on the %s leg)',
      async (leg) => {
        const { user, bank, fund } = await accounts();
        const goal = await user.goal('Emergency Fund', 10_000_000, {
          monthly_target_minor: 1_000_000,
        });
        expect((await read()).result.totalMinor).toBe(4_000_000);

        const legs = await user.transfer(bank, fund, 1_000_000, day(25));
        await user.contribution(goal, 1_000_000, day(25), legs[leg]);
        const { result, term } = await read();
        expect(term('upcomingExpenses')).toBe(1_000_000);
        expect(term('plannedSavings')).toBe(0);
        expect(result.totalMinor).toBe(4_000_000);
      },
    );

    // A goal as the app makes one: dated, with no explicit commitment.
    it.each([400_000, 1_000_000])(
      'a later contribution of %i that moves no money changes nothing',
      async (amount) => {
        const { user } = await accounts();
        const goal = await user.goal('Trip', 1_000_000, {
          target_date: PERIOD_END,
        });
        const before = (await read()).result.totalMinor;
        expect(before).toBe(4_000_000);
        await user.contribution(goal, amount, day(25));
        expect((await read()).result.totalMinor).toBe(before);
      },
    );

    it('credits a contribution with no more than its transaction moves', async () => {
      const { user, bank } = await accounts();
      const goal = await user.goal('Trip', 1_000_000, {
        target_date: PERIOD_END,
      });
      const paid = await user.transaction(bank, 'expense', 100_000, day(25));
      await user.contribution(goal, 1_000_000, day(25), paid);
      const { term, result } = await read();
      expect(term('upcomingExpenses')).toBe(100_000);
      expect(term('plannedSavings')).toBe(900_000);
      expect(result.totalMinor).toBe(4_000_000);
    });

    it('credits one transfer once when both legs carry a contribution', async () => {
      const { user, bank, fund } = await accounts();
      const goal = await user.goal('Trip', 1_000_000, {
        target_date: PERIOD_END,
      });
      const legs = await user.transfer(bank, fund, 300_000, day(25));
      await user.contribution(goal, 300_000, day(25), legs.out);
      await user.contribution(goal, 300_000, day(25), legs.in);
      const { term, result } = await read();
      expect(term('upcomingExpenses')).toBe(300_000);
      expect(term('plannedSavings')).toBe(700_000);
      expect(result.totalMinor).toBe(4_000_000);
    });

    // "No, just log it", on a goal as the app makes one. TODAY, not later.
    it.each([400_000, 1_000_000])(
      'a contribution of %i logged today that moves no money changes nothing',
      async (amount) => {
        const { user } = await accounts();
        const goal = await user.goal('Trip', 1_000_000, {
          target_date: PERIOD_END,
        });
        await user.contribution(goal, amount, TODAY);
        expect((await read()).result.totalMinor).toBe(4_000_000);
      },
    );

    it('does not credit money an earlier month’s contribution used', async () => {
      const { user, bank, fund } = await accounts();
      const first = await user.goal('First', 5_000_000);
      const trip = await user.goal('Trip', 1_000_000, {
        target_date: PERIOD_END,
      });
      const lastMonth = addDays(day(1), -1);
      const legs = await user.transfer(bank, fund, 300_000, lastMonth);
      await user.contribution(first, 300_000, lastMonth, legs.out);
      await user.contribution(trip, 300_000, day(1), legs.in);
      expect((await read()).term('plannedSavings')).toBe(1_000_000);
    });

    it('ignores a transaction that leaves after the month ends', async () => {
      const { user, bank } = await accounts();
      const goal = await user.goal('Trip', 1_000_000, {
        target_date: PERIOD_END,
      });
      const next = addDays(PERIOD_END, 1);
      const later = await user.transaction(bank, 'expense', 300_000, next);
      await user.contribution(goal, 300_000, TODAY, later);
      expect((await read()).result.totalMinor).toBe(4_000_000);
    });

    it('counts only money that left the spendable accounts', async () => {
      const { user, bank, wallet, fund } = await accounts();
      const goal = await user.goal('Trip', 1_000_000, {
        target_date: PERIOD_END,
      });
      const planned = async () => (await read()).term('plannedSavings');

      // Between two accounts the headline counts, and out of one it does not.
      const inside = await user.transfer(bank, wallet, 100_000, TODAY);
      await user.contribution(goal, 100_000, TODAY, inside.out);
      const aside = await user.transaction(fund, 'expense', 100_000, TODAY);
      await user.contribution(goal, 100_000, TODAY, aside);
      const paidIn = await user.transaction(bank, 'income', 100_000, TODAY);
      await user.contribution(goal, 100_000, TODAY, paidIn);
      expect(await planned()).toBe(1_000_000);

      // Set aside, then spent: both left.
      const saved = await user.transfer(bank, fund, 200_000, TODAY);
      await user.contribution(goal, 200_000, TODAY, saved.in);
      expect(await planned()).toBe(800_000);
      const spent = await user.transaction(bank, 'expense', 100_000, TODAY);
      await user.contribution(goal, 300_000, TODAY, spent);
      expect(await planned()).toBe(700_000);

      // Archiving the account it came from does not undo it.
      await must(
        admin
          .from('accounts')
          .update({ archived_at: new Date().toISOString() })
          .eq('id', bank)
          .select('id'),
      );
      expect(await planned()).toBe(700_000);
    });

    it('a scheduled contribution with no money movement stays reserved', async () => {
      const { user } = await accounts();
      const goal = await user.goal('Emergency Fund', 10_000_000, {
        monthly_target_minor: 1_000_000,
      });
      await user.contribution(goal, 1_000_000, day(25));
      const { result, term } = await read();
      expect(term('plannedSavings')).toBe(1_000_000);
      expect(result.totalMinor).toBe(4_000_000);
    });
  });

  describe('recurring rules (M8-B10)', () => {
    const rule = async (
      userId: string,
      accountId: string,
      extra: Partial<TablesInsert<'recurring_transactions'>> = {},
    ) =>
      (
        await must(
          admin
            .from('recurring_transactions')
            .insert({
              user_id: userId,
              account_id: accountId,
              type: 'expense',
              amount_minor: 1_500_000,
              currency: 'PHP',
              description: 'Rent',
              frequency: 'monthly',
              start_on: '2026-01-12',
              ...extra,
            })
            .select('id')
            .single(),
        )
      ).id;

    it('counts what is still due this month, today and the last day included', async () => {
      const user = await newUser();
      const bank = await user.account('Bank', 10_000_000);
      const today = await rule(user.id, bank, {
        start_on: '2026-01-09',
        description: 'Today',
      });
      const last = await rule(user.id, bank, {
        start_on: '2026-01-31',
        description: 'Last',
      });
      await rule(user.id, bank, { start_on: '2026-01-08' });
      await rule(user.id, bank, { start_on: ahead(40) });

      const { input, term } = await read();
      expect(input.scheduled).toHaveLength(2);
      expect(input.scheduled).toEqual(
        expect.arrayContaining([
          {
            id: today,
            label: 'Today',
            date: TODAY,
            amountMinor: 1_500_000,
            currency: 'PHP',
            direction: 'out',
            isDebtPayment: false,
            sourceKind: 'recurring',
          },
          expect.objectContaining({ id: last, date: endOfMonth(TODAY) }),
        ]),
      );
      expect(term('upcomingExpenses')).toBe(3_000_000);
    });

    it('does not count a bill twice once it is paid early', async () => {
      const user = await newUser();
      const bank = await user.account('Bank', 10_000_000);
      const rent = await rule(user.id, bank);
      const before = await read();
      expect(before.term('upcomingExpenses')).toBe(1_500_000);

      await user.transaction(bank, 'expense', 1_500_000, realToday, {
        recurring_transaction_id: rent,
        recurring_occurrence_on: day(12),
      });
      const after = await read();
      expect(after.term('upcomingExpenses')).toBe(0);
      expect(after.term('currentBalance')).toBe(8_500_000);
      expect(after.result.totalMinor).toBe(before.result.totalMinor);
    });

    it('sends a rule on a card to debt payments, and skips what does not count', async () => {
      const user = await newUser();
      const bank = await user.account('Bank', 10_000_000);
      const card = await user.account('Card', 0, { type: 'credit_card' });
      const fund = await user.account('Fund', 0, {
        exclude_from_safe_to_spend: true,
      });
      await rule(user.id, card, { amount_minor: 850_000 });
      await rule(user.id, fund);
      await rule(user.id, bank, { is_active: false });
      await rule(user.id, bank, { type: 'income', amount_minor: 70_000 });

      const { term } = await read();
      expect(term('debtPayments')).toBe(850_000);
      expect(term('upcomingExpenses')).toBe(0);
      expect(term('expectedIncome')).toBe(70_000);
    });

    // A refund onto a card. As a debt payment it would fail the whole figure.
    it('counts recurring income on a card as income', async () => {
      const user = await newUser();
      const card = await user.account('Card', 0, { type: 'credit_card' });
      await rule(user.id, card, { type: 'income', amount_minor: 5_000 });

      const { term } = await read();
      expect(term('expectedIncome')).toBe(5_000);
      expect(term('debtPayments')).toBe(0);
    });

    it("never counts a second user's rule", async () => {
      const owner = await newUser();
      await rule(owner.id, await owner.account('Bank', 0));
      expect((await read()).term('upcomingExpenses')).toBe(1_500_000);

      const stranger = await newUser();
      await stranger.account('Mine', 100);
      const { input, result } = await read();
      expect(input.scheduled).toEqual([]);
      expect(result.totalMinor).toBe(100);
    });
  });

  it('takes the same number of round trips however much the user owns', async () => {
    const user = await newUser();
    const { bpi } = await specS9(user);
    const before = await restCalls(read);
    for (let i = 0; i < 3; i++) {
      await user.account(`Extra ${String(i)}`, 1_000);
      await user.goal(`Goal ${String(i)}`, 1_000_000, {
        monthly_target_minor: 100,
      });
      await must(
        admin
          .from('recurring_transactions')
          .insert({
            user_id: user.id,
            account_id: bpi,
            type: 'expense',
            amount_minor: 1,
            currency: 'PHP',
            frequency: 'monthly',
            start_on: '2026-01-25',
          })
          .select('id'),
      );
    }
    const { error } = await admin.from('transactions').insert(
      Array.from({ length: 1_200 }, () => ({
        user_id: user.id,
        account_id: bpi,
        type: 'expense' as const,
        amount_minor: 1,
        currency: 'PHP',
        occurred_on: day(20),
      })),
    );
    if (error) throw error;

    let after: Awaited<ReturnType<typeof read>> | undefined;
    expect(
      await restCalls(async () => {
        after = await read();
      }),
    ).toBe(before);
    // Past PostgREST's 1,000-row cap, every bill is still counted.
    expect(after?.term('upcomingExpenses')).toBe(1_850_000 + 1_200 + 3);
    expect(after?.result.totalMinor).toBe(2_350_000 + 3_000 - 1_200 - 300 - 3);
  });

  it("never includes a second user's data", async () => {
    const owner = await newUser();
    await specS9(owner);
    const stranger = await newUser();
    await stranger.account('Mine', 100);
    const { input, result } = await read();
    expect(input.accounts.map((a) => a.name)).toEqual(['Mine']);
    expect(input.scheduled).toEqual([]);
    expect(input.plannedSavings).toEqual([]);
    expect(result.totalMinor).toBe(100);

    await owner.signIn();
    expect((await read()).result.totalMinor).toBe(2_350_000);
  });

  it('matches the demo seed (M4-B04), summed independently', async () => {
    clock.today = null;
    const today = realToday;
    const data = generateDemoData(today);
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
    const rows = data.transactions.map((t) => ({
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
    }));
    const { error } = await admin.from('transactions').insert(rows);
    if (error) throw error;
    for (const g of data.goals) {
      const goal = await user.goal(g.name, g.targetAmountMinor, {
        target_date: g.targetDate,
      });
      for (const c of g.contributions) {
        await user.contribution(goal, c.amountMinor, c.occurredOn);
      }
    }

    // The generator's rows, added up here without any of the app's code.
    const spendable = new Set(
      data.accounts.filter((a) => !a.excludeFromSafeToSpend).map((a) => a.key),
    );
    let balance = 0;
    for (const a of data.accounts) {
      if (spendable.has(a.key)) balance += a.openingBalanceMinor;
    }
    let received = 0;
    for (const t of data.transactions) {
      if (!spendable.has(t.account) || t.occurredOn > today) continue;
      const incoming = t.type === 'income' || t.transferDirection === 'in';
      balance += incoming ? t.amountMinor : -t.amountMinor;
      if (
        t.type === 'income' &&
        t.occurredOn.slice(0, 7) === today.slice(0, 7)
      ) {
        received += t.amountMinor;
      }
    }
    // The seed schedules a ₱3,150 bill in 5 days and a ₱15,000 invoice in 10.
    const end = endOfMonth(today);
    const bill = addDays(today, 5) <= end ? 315_000 : 0;
    const invoice = addDays(today, 10) <= end ? 1_500_000 : 0;
    // Japan Trip: ₱78,000 left, due on the 1st six months on, which is seven
    // months counting both ends: ₱11,142.86. Emergency Fund has no date.
    const japan = 1_114_286;
    // And the rules' own: paydays, and two bills on the card.
    const due = demoDue(data, today, end);
    const total = (rows: typeof due) =>
      rows.reduce((sum, row) => sum + Math.abs(row.signedMinor), 0);
    const pay = total(due.filter((d) => d.signedMinor > 0));
    const card = total(due.filter((d) => d.onCard));
    expect(total(due)).toBe(pay + card);

    const { result, input, term } = await read();
    expect(term('currentBalance')).toBe(balance);
    expect(term('upcomingExpenses')).toBe(bill);
    expect(term('expectedIncome')).toBe(invoice + pay);
    expect(term('plannedSavings')).toBe(japan);
    expect(term('debtPayments')).toBe(card);
    expect(input.receivedIncomeThisPeriodMinor).toBe(received);
    expect(result.totalMinor).toBe(
      balance + invoice + pay - bill - card - japan,
    );
  });
});
