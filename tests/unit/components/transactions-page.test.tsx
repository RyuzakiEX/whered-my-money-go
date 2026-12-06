// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import TransactionsPage from '@/app/(app)/transactions/page';
import { TransactionFeed } from '@/components/transactions/transaction-feed';
import type { TransactionListItem } from '@/lib/core/types';

/**
 * M3-F02, the transactions list. The page is an async Server Component:
 * called for its JSX, then rendered, with the reads mocked.
 */

vi.mock('next/navigation', () => ({
  usePathname: () => '/transactions',
  useRouter: () => ({ push: vi.fn() }),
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
const listTransactions =
  vi.fn<
    (
      options?: Record<string, unknown>,
    ) => Promise<{ items: TransactionListItem[]; nextCursor: string | null }>
  >();
vi.mock('@/lib/server/queries/transactions', () => ({
  listTransactions: (options?: Record<string, unknown>) =>
    listTransactions(options),
  isTransactionCursor: () => true,
}));
vi.mock('@/lib/server/queries/accounts', () => ({
  listAccounts: () =>
    Promise.resolve([
      { id: 'a1', name: 'Wallet', archivedAt: null },
      { id: 'a2', name: 'Old card', archivedAt: '2026-01-01T00:00:00Z' },
    ]),
}));
vi.mock('@/lib/server/queries/categories', () => ({
  listCategories: () =>
    Promise.resolve([{ id: 'c1', name: 'Food', type: 'expense' }]),
}));
// Today, fixed, so "scheduled" does not depend on when the suite runs.
vi.mock('@/lib/utils/today', () => ({ todayIn: () => '2026-11-25' }));

afterEach(cleanup);
beforeEach(() => {
  listTransactions.mockReset();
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
    occurredOn: '2026-11-20',
    description: `Row ${String(seq)}`,
    createdAt: '2026-11-20T00:00:00Z',
    updatedAt: '2026-11-20T00:00:00Z',
    type: 'expense',
    categoryId: 'c1',
    transferGroupId: null,
    transferDirection: null,
    account: { id: 'a1', name: 'Wallet' },
    category: { id: 'c1', name: 'Food', color: '#EA580C', icon: 'utensils' },
    ...overrides,
  } as TransactionListItem;
}

async function renderPage(
  params: Record<string, string | string[] | undefined> = {},
) {
  render(await TransactionsPage({ searchParams: Promise.resolve(params) }));
}

describe('TransactionsPage', () => {
  it('shows an empty state that says how to add the first transaction', async () => {
    listTransactions.mockResolvedValue({ items: [], nextCursor: null });
    await renderPage();
    expect(
      screen.getByRole('heading', { name: 'Nothing here yet' }),
    ).toBeTruthy();
    expect(screen.getByText(/Add Transaction/)).toBeTruthy();
  });

  it('groups rows under a heading per day, newest first', async () => {
    listTransactions.mockResolvedValue({
      items: [
        item({ occurredOn: '2026-11-20' }),
        item({ occurredOn: '2026-11-20' }),
        item({ occurredOn: '2026-11-18' }),
      ],
      nextCursor: null,
    });
    await renderPage();
    const headings = screen
      .getAllByRole('heading', { level: 2 })
      .map((h) => h.textContent);
    expect(headings).toEqual(['Fri, Nov 20, 2026', 'Wed, Nov 18, 2026']);
    const first = screen.getByRole('region', { name: 'Fri, Nov 20, 2026' });
    expect(within(first).getAllByRole('listitem')).toHaveLength(2);
  });

  it('signs every amount and names the direction for screen readers', async () => {
    listTransactions.mockResolvedValue({
      items: [
        item({
          type: 'income',
          description: 'Salary',
          category: null,
          categoryId: null,
        }),
        item({ description: 'Lunch' }),
      ],
      nextCursor: null,
    });
    await renderPage();
    const salary = screen.getByText('Salary').closest('li')!;
    const lunch = screen.getByText('Lunch').closest('li')!;
    expect(salary.textContent).toContain('+₱250.50, income');
    expect(lunch.textContent).toContain('−₱250.50, expense');
    expect(within(salary).getByText(/\+₱250\.50/).className).toContain(
      'text-income',
    );
    expect(within(lunch).getByText(/−₱250\.50/).className).toContain(
      'text-expense',
    );
  });

  it('shows the category chip, the account, or Uncategorised', async () => {
    listTransactions.mockResolvedValue({
      items: [
        item({ description: 'Groceries' }),
        item({ description: 'Mystery', category: null, categoryId: null }),
      ],
      nextCursor: null,
    });
    await renderPage();
    const groceries = screen.getByText('Groceries').closest('li')!;
    expect(within(groceries).getByText('Food')).toBeTruthy();
    expect(within(groceries).getByText('Wallet')).toBeTruthy();
    const mystery = screen.getByText('Mystery').closest('li')!;
    expect(within(mystery).getByText('Uncategorised')).toBeTruthy();
  });

  it('labels a transfer leg by its direction, in a neutral colour', async () => {
    listTransactions.mockResolvedValue({
      items: [
        item({
          type: 'transfer',
          description: null,
          category: null,
          categoryId: null,
          transferGroupId: 'g1',
          transferDirection: 'out',
        }),
      ],
      nextCursor: null,
    });
    await renderPage();
    const row = screen.getByText('Transfer out').closest('li')!;
    expect(row.textContent).toContain('−₱250.50, transferred out');
    expect(within(row).getByText(/−₱250\.50/).className).toContain(
      'text-muted-foreground',
    );
  });

  it('marks days after today as scheduled, above today’s', async () => {
    listTransactions.mockResolvedValue({
      items: [
        item({ occurredOn: '2026-12-01', description: 'Rent' }),
        item({ occurredOn: '2026-11-25', description: 'Coffee' }),
      ],
      nextCursor: null,
    });
    await renderPage();
    const future = screen.getByRole('region', { name: /Dec 1, 2026/ });
    expect(within(future).getByText('Scheduled')).toBeTruthy();
    const todays = screen.getByRole('region', { name: /Nov 25, 2026/ });
    expect(within(todays).queryByText('Scheduled')).toBeNull();
  });
});

describe('TransactionFeed load more', () => {
  it('appends the next page, announces it, and hides the button at the end', async () => {
    const loadMore = vi.fn().mockResolvedValue({
      items: [item({ description: 'Older' })],
      nextCursor: null,
    });
    render(
      <TransactionFeed
        empty={null}
        initial={{ items: [item({ description: 'Newer' })], nextCursor: 'c1' }}
        today="2026-11-25"
        loadMore={loadMore}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Load more' }));
    expect(loadMore).toHaveBeenCalledWith('c1');
    expect(await screen.findByText('Older')).toBeTruthy();
    expect(screen.getByText('Newer')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe(
      'Loaded 1 more transaction.',
    );
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  });

  it('keeps the rows and offers a retry when loading fails', async () => {
    const loadMore = vi.fn().mockRejectedValue(new Error('offline'));
    render(
      <TransactionFeed
        empty={null}
        initial={{ items: [item({ description: 'Kept' })], nextCursor: 'c1' }}
        today="2026-11-25"
        loadMore={loadMore}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Load more' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(
      /couldn't load more/,
    );
    expect(screen.getByText('Kept')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Load more' })).toBeTruthy();
  });

  it('never shows a row twice when the same page arrives again', async () => {
    const repeat = item({ description: 'Twice' });
    const loadMore = vi
      .fn()
      .mockResolvedValue({ items: [repeat], nextCursor: 'c2' });
    render(
      <TransactionFeed
        empty={null}
        initial={{ items: [repeat], nextCursor: 'c1' }}
        today="2026-11-25"
        loadMore={loadMore}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Load more' }));
    await screen.findByText('Loaded 0 more transactions.');
    expect(screen.getAllByText('Twice')).toHaveLength(1);
  });
});

describe('TransactionsPage filters (M3-F03)', () => {
  const CATEGORY = '3e9c6d7b-1c4f-4f5d-8a6b-8d0e1f2a3b4c';

  it("queries with the URL filters, a preset resolved on the user's today", async () => {
    listTransactions.mockResolvedValue({ items: [item()], nextCursor: null });
    await renderPage({ category: CATEGORY, range: 'this-month', q: 'food' });
    expect(listTransactions).toHaveBeenCalledWith({
      categoryId: CATEGORY,
      search: 'food',
      from: '2026-11-01',
      to: '2026-11-30',
    });
    expect(
      screen.getByRole('button', { name: 'Remove filter: This month' }),
    ).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Clear all' })).toBeTruthy();
  });

  it('treats ?type=nonsense as no filter instead of failing', async () => {
    listTransactions.mockResolvedValue({ items: [item()], nextCursor: null });
    await renderPage({ type: 'nonsense' });
    expect(listTransactions).toHaveBeenCalledWith({});
    expect(screen.queryByRole('link', { name: 'Clear all' })).toBeNull();
    expect(screen.getByRole('search')).toBeTruthy();
  });

  it('says when nothing matches, with a way back to everything', async () => {
    listTransactions.mockResolvedValue({ items: [], nextCursor: null });
    await renderPage({ type: 'income' });
    expect(screen.getByRole('heading', { name: 'No matches' })).toBeTruthy();
    expect(
      screen.getByRole('link', { name: 'clear them all' }).getAttribute('href'),
    ).toBe('/transactions');
  });

  it('hides the filter bar for a user with no transactions at all', async () => {
    listTransactions.mockResolvedValue({ items: [], nextCursor: null });
    await renderPage();
    expect(screen.queryByRole('search')).toBeNull();
  });
});
