import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { addDays, toCalendarDate } from '@/lib/core/dates/calendar-date';
import { computeSafeToSpend } from '@/lib/core/safe-to-spend';

/**
 * M8-B11: what a demo visitor is shown, whatever day of the month they come.
 * One demo user, emptied and filled again for each day.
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

const clock = { today: '2027-01-01' };
vi.mock('@/lib/utils/today', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  todayIn: () => clock.today,
}));

const { createAdminClient } = await import('@/lib/server/supabase/admin');
const { createServerSupabaseClient } =
  await import('@/lib/server/supabase/server');
const { getSafeToSpendInput } =
  await import('@/lib/server/queries/safe-to-spend');
const { getTimeline, getUnrecorded } =
  await import('@/lib/server/queries/timeline');

const admin = createAdminClient();
let userId = '';

beforeAll(async () => {
  const client = await createServerSupabaseClient();
  const { data, error } = await client.auth.signInAnonymously();
  if (error) throw error;
  userId = data.user?.id ?? '';
});
afterAll(async () => {
  await admin.auth.admin.deleteUser(userId);
});

async function seed(today: string) {
  clock.today = today;
  // In this order: an account with transactions cannot be deleted.
  for (const table of [
    'goals',
    'budgets',
    'transactions',
    'accounts',
  ] as const) {
    const { error } = await admin.from(table).delete().eq('user_id', userId);
    if (error) throw new Error(`${table}: ${error.message}`);
  }
  const client = await createServerSupabaseClient();
  const { error } = await client.rpc('seed_demo_data', { p_today: today });
  if (error) throw new Error(error.message);
  const { data: transactions, error: read } = await client
    .from('transactions')
    .select(
      'account_id, type, amount_minor, occurred_on, description, transfer_direction, recurring_transaction_id, recurring_occurrence_on',
    );
  if (read) throw new Error(read.message);
  const { data: rules, error: unread } = await client
    .from('recurring_transactions')
    .select('id, description, start_on, next_on');
  if (unread) throw new Error(unread.message);
  return { transactions, rules };
}

/** What each rule is called, and its day; 31 is a month's last. */
const DAYS = [
  ['Rent', '01'],
  ['Home internet', '05'],
  ['Video streaming', '08'],
  ['Payroll', '15'],
  ['Payroll', '31'],
] as const;

/** The first of the month five before this one: where the history starts. */
function firstMonth(today: string): string {
  const index = Number(today.slice(0, 4)) * 12 + Number(today.slice(5, 7)) - 6;
  return `${String(Math.floor(index / 12))}-${String((index % 12) + 1).padStart(2, '0')}-01`;
}

describe.each([
  '2027-01-01',
  '2027-01-07',
  '2027-01-08',
  '2027-01-14',
  '2027-01-15',
  '2027-01-30',
  '2027-01-31',
  '2027-02-28',
  '2028-02-29',
  '2027-04-30',
  '2027-07-08',
])('a demo started on %s', (today) => {
  it('has money safe to spend, and each bill once', async () => {
    const { transactions, rules } = await seed(today);
    const view = await getSafeToSpendInput();
    if (!view) throw new Error('no input');
    // account_balances counts to the database's own today, not this one.
    const accounts = await admin
      .from('accounts')
      .select('id, opening_balance_minor')
      .eq('user_id', userId);
    const balanceOf = (id: string) =>
      transactions
        .filter((t) => t.account_id === id && t.occurred_on <= today)
        .reduce(
          (sum, t) =>
            sum +
            (t.type === 'income' || t.transfer_direction === 'in' ? 1 : -1) *
              t.amount_minor,
          accounts.data?.find((a) => a.id === id)?.opening_balance_minor ?? NaN,
        );
    const result = computeSafeToSpend({
      ...view.input,
      accounts: view.input.accounts.map((a) => ({
        ...a,
        balanceMinor: balanceOf(a.id),
      })),
    });
    expect(result.totalMinor).toBeGreaterThan(0);

    // Five rules, and no row scheduled ahead for a bill one of them projects.
    expect(rules).toHaveLength(5);
    const named = new Set(rules.map((r) => r.description));
    expect(
      transactions.filter(
        (t) => t.occurred_on > today && named.has(t.description),
      ),
    ).toEqual([]);

    // Nothing so far is unrecorded, and the bill paid early is not to come.
    expect(await getUnrecorded()).toEqual([]);
    const early = transactions.filter((t) =>
      t.description?.endsWith('(paid early)'),
    );
    expect(early).toHaveLength(1);
    const [paid] = early;
    expect(paid?.occurred_on).toBe(addDays(toCalendarDate(today), -1));
    expect((paid?.recurring_occurrence_on ?? '') > today).toBe(true);
    const timeline = await getTimeline(60);
    const streaming = timeline?.result.days
      .flatMap((d) => d.events)
      .filter((e) => e.label === 'Video streaming');
    // Every other 8th in those 60 days: none, one or two of them.
    const eighths = Array.from({ length: 60 }, (_, i) =>
      addDays(toCalendarDate(today), i + 1),
    ).filter((date) => date.endsWith('-08'));
    expect(eighths).toContain(paid?.recurring_occurrence_on);
    expect(streaming?.map((e) => e.date)).toEqual(
      eighths.filter((date) => date !== paid?.recurring_occurrence_on),
    );

    // Each rule starts on its own day, 31 being the month's last, and is paid
    // on that day every month. Worked out here by day of the month: payments
    // checked against the rule would agree with a wrong one.
    const from = rules.map((r) => r.start_on).sort()[0] ?? '';
    const dates = Array.from({ length: 300 }, (_, i) =>
      addDays(toCalendarDate(from), i),
    );
    const fallsOn = (date: (typeof dates)[number], day: number) =>
      day === 31
        ? addDays(date, 1).endsWith('-01')
        : Number(date.slice(8)) === day;
    expect(
      rules.map((r) => `${r.description ?? ''} ${r.start_on.slice(8)}`).sort(),
    ).toEqual(DAYS.map(([name, day]) => `${name} ${day}`).sort());
    for (const rule of rules) {
      const day = Number(rule.start_on.slice(8));
      const due = dates.filter((d) => d >= rule.start_on && fallsOn(d, day));
      expect(
        transactions
          .filter(
            (t) =>
              t.recurring_transaction_id === rule.id &&
              (t.recurring_occurrence_on ?? '') <= today,
          )
          .map((t) => [t.recurring_occurrence_on, t.occurred_on])
          .sort(),
        // A start before the first month seeded is an anchor, not a payment.
      ).toEqual(
        due
          .filter((d) => d <= today && d >= firstMonth(today))
          .map((d) => [d, d]),
      );
      // The cache the app would have: today counts.
      expect(rule.next_on).toBe(due.find((d) => d >= today));
    }
  });
});
