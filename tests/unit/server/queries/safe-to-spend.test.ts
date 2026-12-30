import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ExchangeRates } from '@/lib/core/money/convert';
import { MixedCurrencyError } from '@/lib/core/money/arithmetic';
import { computeSafeToSpend } from '@/lib/core/safe-to-spend';

/**
 * M7-B04: the parts of getSafeToSpendInput no database is needed for — whose
 * calendar the horizon follows, conversion (ADR-0008), and failure. What SQL
 * selects is tests/integration/safe-to-spend-queries.test.ts's.
 */

const getProfile = vi.hoisted(() => vi.fn());
const listAccounts = vi.hoisted(() => vi.fn());
const readGoals = vi.hoisted(() => vi.fn());
const ratesFor = vi.hoisted(() => vi.fn());
const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/lib/server/queries/profile', () => ({ getProfile }));
vi.mock('@/lib/server/queries/accounts', () => ({ listAccounts }));
vi.mock('@/lib/server/queries/goals', () => ({ readGoals }));
vi.mock('@/lib/server/queries/exchange-rates', () => ({ ratesFor }));
vi.mock('@/lib/server/supabase/server', () => ({
  createServerSupabaseClient: () => Promise.resolve({ rpc }),
}));

const { getSafeToSpendInput } =
  await import('@/lib/server/queries/safe-to-spend');

const ID = '00000000-0000-4000-8000-00000000000';
/** One dollar is ₱50 and one euro is ₱60. */
const RATES: ExchangeRates = {
  rateDate: '2026-09-08',
  perEur: { PHP: '60', USD: '1.2', JPY: '160' },
};
/** What both schedule functions return, in one: each reads its own part. */
const EMPTY = {
  scheduled: [],
  received_income: [],
  contributions: [],
  complete_through: null,
  rules: [],
  payments: [],
};

const account = (over: Record<string, unknown>) => ({
  id: 'a',
  name: 'Cash',
  type: 'cash',
  currency: 'PHP',
  balanceMinor: 0,
  excludeFromSafeToSpend: false,
  archivedAt: null,
  ...over,
});
const item = (over: Record<string, unknown>) => ({
  id: `${ID}1`,
  occurred_on: '2026-09-20',
  amount_minor: 100,
  currency: 'PHP',
  description: null,
  category_name: null,
  to_account_name: null,
  direction: 'out',
  is_debt_payment: false,
  account_id: `${ID}7`,
  category_id: null,
  recurring_transaction_id: null,
  ...over,
});

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-09-09T04:00:00Z') });
  getProfile.mockResolvedValue({ currency: 'PHP', timezone: 'Asia/Manila' });
  listAccounts.mockResolvedValue([]);
  readGoals.mockResolvedValue(null);
  ratesFor.mockResolvedValue(null);
  rpc.mockResolvedValue({ data: EMPTY, error: null });
});
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe('which accounts there are', () => {
  it.each([
    ['none', []],
    ['none', [account({ archivedAt: '2026-09-01T00:00:00Z' })]],
    ['all_excluded', [account({ excludeFromSafeToSpend: true })]],
    ['counted', [account({}), account({ excludeFromSafeToSpend: true })]],
  ])('reports %s', async (expected, accounts) => {
    listAccounts.mockResolvedValue(accounts);
    expect((await getSafeToSpendInput())?.accounts).toBe(expected);
  });
});

describe('the horizon follows the user’s calendar, not UTC’s', () => {
  // 17:00 UTC on September 30 is already October 1 in Manila.
  it.each([
    ['Asia/Manila', '2026-10-01', '2026-10-01', '2026-10-31'],
    ['UTC', '2026-09-30', '2026-09-01', '2026-09-30'],
    ['America/Los_Angeles', '2026-09-30', '2026-09-01', '2026-09-30'],
  ])('%s: today is %s', async (timezone, today, start, end) => {
    vi.setSystemTime(new Date('2026-09-30T17:00:00Z'));
    getProfile.mockResolvedValue({ currency: 'PHP', timezone });
    const view = await getSafeToSpendInput();
    expect(view?.input.today).toBe(today);
    expect(view?.input.horizon).toEqual({ from: today, to: end });
    expect(rpc).toHaveBeenCalledWith('timeline_schedule', {
      p_today: today,
      p_until: end,
    });
    expect(rpc).toHaveBeenCalledWith('safe_to_spend_schedule', {
      p_today: today,
      p_period_start: start,
      p_period_end: end,
    });
  });
});

describe('labels', () => {
  it.each([
    [{ description: ' Rent ', category_name: 'Housing' }, 'Rent'],
    [{ description: '  ', category_name: 'Housing' }, 'Housing'],
    [{ to_account_name: 'Fund' }, 'Transfer to Fund'],
    [{}, 'Scheduled expense'],
    [{ direction: 'in' }, 'Scheduled income'],
  ])('%j reads %s', async (over, label) => {
    rpc.mockResolvedValue({
      data: { ...EMPTY, scheduled: [item(over)] },
      error: null,
    });
    const view = await getSafeToSpendInput();
    expect(view?.input.scheduled[0]?.label).toBe(label);
  });
});

describe('amounts in another currency (ADR-0008)', () => {
  const goal = {
    id: `${ID}9`,
    name: 'Trip',
    targetAmountMinor: 100_000,
    currentAmountMinor: 0,
    currency: 'USD',
    targetDate: null,
    monthlyTargetMinor: 10_000,
    status: 'active',
  };
  beforeEach(() => {
    listAccounts.mockResolvedValue([
      account({ id: 'php', balanceMinor: 1_000_000 }),
      account({ id: 'usd', currency: 'USD', balanceMinor: 20_000 }),
    ]);
    readGoals.mockResolvedValue({
      goals: [goal],
      contributionsByGoal: new Map(),
    });
    rpc.mockResolvedValue({
      data: {
        ...EMPTY,
        scheduled: [item({ currency: 'USD', amount_minor: 1_000 })],
        received_income: [
          { currency: 'PHP', amount_minor: 500 },
          { currency: 'USD', amount_minor: 100 },
        ],
      },
      error: null,
    });
  });

  it('converts every term into the profile currency, and says so', async () => {
    ratesFor.mockResolvedValue(RATES);
    const view = await getSafeToSpendInput();
    if (!view) throw new Error('no view');
    // ₱10,000 + $200 (₱10,000) − $10 (₱500) − $100 (₱5,000) = ₱14,500.
    expect(computeSafeToSpend(view.input).totalMinor).toBe(1_450_000);
    expect(view.input.receivedIncomeThisPeriodMinor).toBe(500 + 5_000);
    expect(view.convertedAt).toBe('2026-09-08');
  });

  it('converts a recurring bill with the rest of its term', async () => {
    ratesFor.mockResolvedValue(RATES);
    const rule = {
      id: `${ID}2`,
      account_id: `${ID}8`,
      category_id: null,
      type: 'expense',
      amount_minor: 2_000,
      currency: 'USD',
      description: null,
      frequency: 'monthly',
      start_on: '2026-01-15',
      end_on: null,
      category_name: null,
    };
    rpc.mockResolvedValue({
      data: { ...EMPTY, rules: [rule] },
      error: null,
    });
    const view = await getSafeToSpendInput();
    // $20 is ₱1,000.
    expect(view?.input.scheduled).toEqual([
      {
        id: `${ID}2`,
        label: 'Recurring expense',
        date: '2026-09-15',
        amountMinor: 100_000,
        currency: 'PHP',
        direction: 'out',
        isDebtPayment: false,
        sourceKind: 'recurring',
      },
    ]);
  });

  // ₱0.20 is a third of a US cent: nothing to show, and no reason to fail.
  it('drops a line that converts to nothing', async () => {
    getProfile.mockResolvedValue({ currency: 'USD', timezone: 'Asia/Manila' });
    ratesFor.mockResolvedValue(RATES);
    rpc.mockResolvedValue({
      data: { ...EMPTY, scheduled: [item({ amount_minor: 20 })] },
      error: null,
    });
    const view = await getSafeToSpendInput();
    if (!view) throw new Error('no view');
    expect(view.input.scheduled).toEqual([]);
    expect(() => computeSafeToSpend(view.input)).not.toThrow();
  });

  it('refuses rather than adds dollars to pesos when no rate is stored', async () => {
    await expect(getSafeToSpendInput()).rejects.toThrow(MixedCurrencyError);
  });

  it('never looks at what does not count', async () => {
    listAccounts.mockResolvedValue([
      account({ currency: 'USD', excludeFromSafeToSpend: true }),
    ]);
    readGoals.mockResolvedValue({
      goals: [{ ...goal, status: 'paused' }],
      contributionsByGoal: new Map(),
    });
    rpc.mockResolvedValue({ data: EMPTY, error: null });
    const view = await getSafeToSpendInput();
    expect(view?.input.accounts).toEqual([]);
    expect(ratesFor).toHaveBeenCalledWith('PHP', [], [], [], []);
    expect(view?.convertedAt).toBeNull();
  });
});

describe('failure', () => {
  it('is null without a profile, and reads nothing', async () => {
    getProfile.mockResolvedValue(null);
    expect(await getSafeToSpendInput()).toBeNull();
    expect(rpc).not.toHaveBeenCalled();
  });

  it('throws on a failed read', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: '57014' } });
    await expect(getSafeToSpendInput()).rejects.toThrow(/57014/);
  });

  // Without its rules the figure would be too high, and look like an answer.
  it('throws when only the recurring rules cannot be read', async () => {
    rpc.mockImplementation((name: string) =>
      Promise.resolve(
        name === 'timeline_schedule'
          ? { data: null, error: { code: '57014' } }
          : { data: EMPTY, error: null },
      ),
    );
    await expect(getSafeToSpendInput()).rejects.toThrow(/57014/);
  });

  it('throws on a shape it does not expect', async () => {
    rpc.mockResolvedValue({
      data: { ...EMPTY, scheduled: [item({ amount_minor: 10.5 })] },
      error: null,
    });
    await expect(getSafeToSpendInput()).rejects.toThrow();
  });
});
