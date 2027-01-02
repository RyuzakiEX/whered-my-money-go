import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * M8-F04: listRecurring without a database: what it asks for, how rows become
 * items, and their order. tests/integration/recurring-actions.test.ts runs it
 * against the real one, where RLS would hide a missing user filter.
 */

const getProfile = vi.hoisted(() => vi.fn());
vi.mock('@/lib/server/queries/profile', () => ({ getProfile }));
vi.mock('@/lib/utils/today', () => ({ todayIn: () => '2027-01-15' }));
const sessionUserId = vi.hoisted(() => vi.fn());
vi.mock('@/lib/server/auth/session', () => ({ sessionUserId }));
const query = vi.hoisted(() => ({
  from: vi.fn(),
  select: vi.fn(),
  eq: vi.fn(),
  gte: vi.fn(),
}));
vi.mock('@/lib/server/supabase/server', () => ({
  createServerSupabaseClient: () => Promise.resolve({ from: query.from }),
}));

const { countRecurringByAccount, listRecurring } =
  await import('@/lib/server/queries/recurring');

const row = (over: Record<string, unknown> = {}) => ({
  id: 'r-1',
  account_id: 'a-1',
  category_id: 'c-1',
  type: 'expense',
  amount_minor: 1_500_000,
  currency: 'PHP',
  description: 'Rent',
  frequency: 'monthly',
  start_on: '2026-08-31',
  end_on: null,
  // Stale on purpose: a cache, never shown.
  next_on: '2026-09-30',
  is_active: true,
  created_at: '2026-08-01T00:00:00Z',
  updated_at: '2026-08-01T00:00:00Z',
  account: {
    name: 'Wallet',
    currency: 'PHP',
    archived_at: null,
    exclude_from_safe_to_spend: false,
  },
  category: { id: 'c-1', name: 'Housing' },
  paid: [{ count: 0 }],
  settled: [],
  ...over,
});
const answer = (...data: unknown[]) =>
  query.gte.mockResolvedValue({ data, error: null });
const items = async () => (await listRecurring())?.items ?? [];

beforeEach(() => {
  vi.resetAllMocks();
  getProfile.mockResolvedValue({ id: 'u-1', timezone: 'Asia/Manila' });
  query.from.mockReturnValue(query);
  query.select.mockReturnValue(query);
  query.eq.mockReturnValue(query);
  answer(row());
});

describe('listRecurring', () => {
  it('asks for the session user’s rules, whatever RLS would hide', async () => {
    await listRecurring();
    expect(query.from).toHaveBeenCalledWith('recurring_transactions');
    expect(query.eq).toHaveBeenCalledWith('user_id', 'u-1');
    // As far back as timeline_schedule: 366 days.
    expect(query.gte).toHaveBeenCalledWith(
      'settled.recurring_occurrence_on',
      '2026-01-14',
    );
  });

  it('puts the soonest first, whatever its name, and no date last', async () => {
    answer(
      row({ id: 'late', description: 'Aaa', start_on: '2027-03-01' }),
      row({ id: 'none', description: 'Aab', is_active: false }),
      row({ id: 'tie', description: 'Zzz', start_on: '2027-01-20' }),
      row({ id: 'soon', description: 'Mmm', start_on: '2027-01-20' }),
    );
    expect((await items()).map((i) => i.rule.id)).toEqual([
      'soon',
      'tie',
      'late',
      'none',
    ]);
  });

  it('computes the next date, never showing the cached one', async () => {
    expect((await items())[0]?.nextUnpaidOn).toBe('2027-01-31');
  });

  it('matches a payment by the date it settles, not the day it was made', async () => {
    answer(
      row({
        paid: [{ count: 1 }],
        settled: [
          {
            id: 't-1',
            recurring_occurrence_on: '2027-01-31',
            occurred_on: '2026-12-20',
            amount_minor: 1,
          },
        ],
      }),
    );
    expect((await items())[0]).toMatchObject({
      nextUnpaidOn: '2027-02-28',
      hasPayments: true,
    });
  });

  it('a payment from long ago still counts as one', async () => {
    answer(row({ paid: [{ count: 3 }], settled: [] }));
    expect((await items())[0]?.hasPayments).toBe(true);
    answer(row());
    expect((await items())[0]?.hasPayments).toBe(false);
  });

  it('keeps the amount and category as they are', async () => {
    expect((await items())[0]).toMatchObject({
      category: { id: 'c-1', name: 'Housing' },
      rule: {
        amountMinor: 1_500_000,
        currency: 'PHP',
        type: 'expense',
        categoryId: 'c-1',
      },
    });
  });

  it.each([
    [{ type: 'transfer' }, /is a transfer/],
    [{ currency: 'XXX' }, /unsupported currency/],
    [{ account: null }, /no account/],
  ])('stops at a row that cannot be: %o', async (over, words) => {
    answer(row(over));
    await expect(listRecurring()).rejects.toThrow(words);
  });

  it('stops at the end date', async () => {
    answer(row({ end_on: '2027-01-20' }));
    expect((await items())[0]).toMatchObject({
      nextUnpaidOn: null,
      rule: { endOn: '2027-01-20' },
    });
  });

  it('is named by its words, else its category, else what it is', async () => {
    answer(row({ description: null }));
    expect((await items())[0]?.label).toBe('Housing');
    answer(row({ description: null, category: null, type: 'income' }));
    expect((await items())[0]?.label).toBe('Recurring income');
  });

  it('says when its account is archived or left out', async () => {
    const { account } = row();
    answer(
      row({
        account: {
          ...account,
          archived_at: '2026-12-01T00:00:00Z',
          exclude_from_safe_to_spend: true,
        },
      }),
    );
    expect((await items())[0]?.account).toMatchObject({
      archived: true,
      excludeFromSafeToSpend: true,
    });
    answer(row());
    expect((await items())[0]?.account).toMatchObject({
      archived: false,
      excludeFromSafeToSpend: false,
    });
  });

  it('throws on a failed read rather than showing an empty list', async () => {
    query.gte.mockResolvedValue({ data: null, error: { code: '57014' } });
    await expect(listRecurring()).rejects.toThrow('57014');
  });

  it('is null without a profile', async () => {
    getProfile.mockResolvedValue(null);
    expect(await listRecurring()).toBeNull();
    expect(query.from).not.toHaveBeenCalled();
  });
});

describe('countRecurringByAccount', () => {
  it('counts the session user’s rules by account', async () => {
    sessionUserId.mockResolvedValue('u-1');
    query.eq.mockResolvedValue({
      data: [{ account_id: 'a' }, { account_id: 'b' }, { account_id: 'a' }],
      error: null,
    });
    expect([...(await countRecurringByAccount())]).toEqual([
      ['a', 2],
      ['b', 1],
    ]);
    expect(query.from).toHaveBeenCalledWith('recurring_transactions');
    expect(query.eq).toHaveBeenCalledWith('user_id', 'u-1');
  });

  it('throws on a failed read rather than saying none', async () => {
    sessionUserId.mockResolvedValue('u-1');
    query.eq.mockResolvedValue({ data: null, error: { code: '57014' } });
    await expect(countRecurringByAccount()).rejects.toThrow('57014');
  });

  it('asks for nothing without a session', async () => {
    sessionUserId.mockResolvedValue(null);
    expect((await countRecurringByAccount()).size).toBe(0);
    expect(query.from).not.toHaveBeenCalled();
  });
});
