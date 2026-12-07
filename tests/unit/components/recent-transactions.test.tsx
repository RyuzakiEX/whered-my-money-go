// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { RecentTransactions } from '@/components/dashboard/recent-transactions';
import type { TransactionListItem } from '@/lib/core/types';

/** M4-F04: the dashboard's latest transactions, through the list's own row. */

const sheet = { open: vi.fn(), edit: vi.fn(), remove: vi.fn(), optimistic: [] };
vi.mock('@/components/transactions/add-transaction-provider', () => ({
  useAddTransaction: () => sheet,
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

let seq = 0;
function item(
  overrides: Partial<TransactionListItem> = {},
): TransactionListItem {
  seq += 1;
  return {
    id: `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
    accountId: 'a1',
    amountMinor: 25_050,
    currency: 'PHP',
    occurredOn: '2026-12-08',
    description: `Row ${String(seq)}`,
    createdAt: '2026-12-08T00:00:00Z',
    updatedAt: '2026-12-08T00:00:00Z',
    type: 'expense',
    categoryId: 'c1',
    transferGroupId: null,
    transferDirection: null,
    account: { id: 'a1', name: 'Wallet' },
    category: { id: 'c1', name: 'Food', color: '#EA580C', icon: 'utensils' },
    ...overrides,
  } as TransactionListItem;
}

describe('RecentTransactions', () => {
  it('lists rows under a heading per day, with an actions menu each', () => {
    render(
      <RecentTransactions
        today="2026-12-08"
        items={[
          item({ description: 'Lunch' }),
          item({
            description: 'Salary',
            type: 'income',
            amountMinor: 4_700_000,
            category: null,
            categoryId: null,
          }),
          item({ description: 'Coffee', occurredOn: '2026-12-07' }),
        ]}
      />,
    );
    const days = screen.getAllByRole('heading', { level: 3 });
    expect(days).toHaveLength(2);
    const firstDay = days[0]?.closest('section');
    expect(firstDay).not.toBeNull();
    expect(within(firstDay!).getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByText('Lunch')).toBeTruthy();
    expect(screen.getAllByText(/−₱250\.50/)).toHaveLength(2);
    expect(
      screen.getByRole('button', { name: 'Actions for Coffee' }),
    ).toBeTruthy();
  });

  it('links to the full list', () => {
    render(<RecentTransactions today="2026-12-08" items={[item()]} />);
    expect(
      screen
        .getByRole('link', { name: 'View all transactions' })
        .getAttribute('href'),
    ).toBe('/transactions');
  });

  it('prompts the first transaction when there are none', () => {
    render(<RecentTransactions today="2026-12-08" items={[]} />);
    expect(screen.getByText(/Nothing here yet/)).toBeTruthy();
    expect(
      screen.queryByRole('link', { name: 'View all transactions' }),
    ).toBeNull();
    fireEvent.click(
      screen.getByRole('button', { name: 'Add your first transaction' }),
    );
    expect(sheet.open).toHaveBeenCalledOnce();
  });
});
