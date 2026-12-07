// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import DashboardPage from '@/app/(app)/dashboard/page';
import { MixedCurrencyError } from '@/lib/core/money/arithmetic';
import type { Account } from '@/lib/core/types';
import type { DashboardSummary } from '@/lib/server/queries/dashboard';

/**
 * M4-F01, the metric tiles. The page is an async Server Component: called
 * for its JSX, then rendered, with the summary mocked. Every figure here is
 * one the summary computed; the page only formats it.
 */

vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));
vi.mock('@/lib/server/queries/profile', () => ({
  getProfile: () =>
    Promise.resolve({
      id: 'u-1',
      email: 'ana@example.test',
      displayName: 'Ana',
      currency: 'PHP',
      timezone: 'Asia/Manila',
    }),
}));
const summary = vi.fn<() => Promise<DashboardSummary | null>>();
vi.mock('@/lib/server/queries/dashboard', () => ({
  getDashboardSummary: () => summary(),
}));

afterEach(cleanup);

const account = (overrides: Partial<Account> = {}): Account => ({
  id: 'a-1',
  name: 'Wallet',
  type: 'cash',
  currency: 'PHP',
  openingBalanceMinor: 0,
  balanceMinor: 0,
  excludeFromSafeToSpend: false,
  archivedAt: null,
  createdAt: '2026-11-01T00:00:00Z',
  ...overrides,
});

const zero = { incomeMinor: 0, expensesMinor: 0, savingsMinor: 0, netMinor: 0 };

function base(overrides: Partial<DashboardSummary> = {}): DashboardSummary {
  return {
    today: '2026-12-08',
    currency: 'PHP',
    period: { from: '2026-12-01', to: '2026-12-31' },
    accounts: [account(), account({ id: 'a-2', excludeFromSafeToSpend: true })],
    balanceMinor: 10_744_950,
    current: {
      incomeMinor: 5_000_000,
      expensesMinor: 155_050,
      savingsMinor: 4_844_950,
      netMinor: 4_844_950,
    },
    prior: zero,
    delta: {
      incomeMinor: 1_000_000,
      expensesMinor: -44_950,
      savingsMinor: 1_044_950,
      netMinor: 1_044_950,
    },
    activity: { current: true, prior: true },
    range: { from: '2026-12-01', to: '2026-12-31' },
    cashFlow: { granularity: 'day', buckets: [] },
    breakdown: { totalMinor: 0, slices: [] },
    recent: [],
    ...overrides,
  };
}

const tile = (name: string) => screen.getByRole('region', { name });
const plain = (text: string | null) => (text ?? '').replace(/[  ]/g, ' ');

beforeEach(() => {
  summary.mockReset();
});

describe('dashboard metric tiles', () => {
  it('shows the four figures, formatted in the profile currency', async () => {
    summary.mockResolvedValue(base());
    render(await DashboardPage());
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      'Dashboard',
    );
    expect(
      plain(
        within(tile('Current balance')).getByTestId('balance-figure')
          .textContent,
      ),
    ).toBe('₱107,449.50');
    expect(
      plain(
        within(tile('Monthly income')).getByTestId('income-figure').textContent,
      ),
    ).toBe('₱50,000.00');
    expect(
      plain(
        within(tile('Monthly expenses')).getByTestId('expenses-figure')
          .textContent,
      ),
    ).toBe('₱1,550.50');
    expect(
      plain(
        within(tile('Monthly savings')).getByTestId('savings-figure')
          .textContent,
      ),
    ).toBe('₱48,449.50');
  });

  it('states each delta with a sign and words, never colour alone', async () => {
    summary.mockResolvedValue(base());
    render(await DashboardPage());
    const income = plain(tile('Monthly income').textContent);
    expect(income).toContain('+₱10,000.00');
    expect(income).toContain('Up ₱10,000.00 from last month');
    const expenses = plain(tile('Monthly expenses').textContent);
    expect(expenses).toContain('-₱449.50');
    expect(expenses).toContain('Down ₱449.50 from last month');
  });

  it('says which accounts the balance counts, and offers no balance delta', async () => {
    summary.mockResolvedValue(base());
    render(await DashboardPage());
    const balance = plain(tile('Current balance').textContent);
    expect(balance).toContain('Across 1 spendable account');
    expect(balance).not.toContain('last month');
  });

  it('shows a dash and why, not a zero, for a month with nothing recorded', async () => {
    summary.mockResolvedValue(
      base({
        current: zero,
        delta: zero,
        activity: { current: false, prior: false },
      }),
    );
    render(await DashboardPage());
    for (const name of [
      'Monthly income',
      'Monthly expenses',
      'Monthly savings',
    ]) {
      const text = plain(tile(name).textContent);
      expect(text).toContain('—');
      expect(text).toContain('Nothing recorded this month yet.');
      expect(text).not.toContain('₱0.00');
    }
  });

  it('shows a real zero when the month had activity that nets to nothing', async () => {
    summary.mockResolvedValue(
      base({
        current: {
          incomeMinor: 1_00,
          expensesMinor: 1_00,
          savingsMinor: 0,
          netMinor: 0,
        },
        activity: { current: true, prior: false },
      }),
    );
    render(await DashboardPage());
    expect(
      plain(
        within(tile('Monthly savings')).getByTestId('savings-figure')
          .textContent,
      ),
    ).toBe('₱0.00');
    expect(plain(tile('Monthly savings').textContent)).toContain(
      'Nothing last month to compare.',
    );
  });

  it('asks for an account when there is none', async () => {
    summary.mockResolvedValue(base({ accounts: [], balanceMinor: 0 }));
    render(await DashboardPage());
    expect(plain(tile('Current balance').textContent)).toContain(
      'Add an account to see your balance.',
    );
  });

  it('refuses to show figures when a row is in another currency', async () => {
    summary.mockRejectedValue(
      new MixedCurrencyError('PHP', 'USD', 'monthly aggregates'),
    );
    render(await DashboardPage());
    expect(
      screen.getByRole('heading', { name: 'Figures unavailable' }),
    ).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Monthly income' })).toBeNull();
  });
});
