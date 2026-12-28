// @vitest-environment jsdom
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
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
  MAX_PAGE_SIZE: 100,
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

  it('reads the later pages again after a refresh: no stale, lost or deleted row', async () => {
    const [a, b, c, d] = [item(), item(), item(), item()];
    const added = item({ occurredOn: '2026-11-25' });
    const page = (items: TransactionListItem[], nextCursor: string | null) => ({
      items,
      nextCursor,
    });
    const loadMore = vi
      .fn<(cursor: string) => Promise<ReturnType<typeof page>>>()
      .mockResolvedValueOnce(page([c, d], null))
      // After the refresh: `b` was pushed off page one, and `d` deleted.
      .mockResolvedValueOnce(page([b, c], null));
    const feed = (initial: ReturnType<typeof page>) => (
      <TransactionFeed
        initial={initial}
        today="2026-11-25"
        loadMore={loadMore}
        empty={null}
      />
    );
    const { rerender } = render(feed(page([a, b], 'after-b')));
    await userEvent.click(screen.getByRole('button', { name: 'Load more' }));
    await screen.findByText(d.description ?? '');

    rerender(feed(page([added, a], 'after-a')));
    await waitFor(() => {
      expect(screen.queryByText(d.description ?? '')).toBeNull();
    });
    expect(loadMore).toHaveBeenLastCalledWith('after-a');
    for (const row of [added, a, b, c]) {
      expect(screen.getByText(row.description ?? '')).toBeTruthy();
    }
  });

  it('marks the row a link points at, and only that one', () => {
    const [a, b] = [item(), item()];
    window.location.hash = `#transaction-${b.id}`;
    render(
      <TransactionFeed
        initial={{ items: [a, b], nextCursor: null }}
        today="2026-11-25"
        loadMore={vi.fn()}
        empty={null}
      />,
    );
    const marked = document.querySelectorAll('li[aria-current]');
    window.location.hash = '';
    expect([...marked].map((row) => row.id)).toEqual([`transaction-${b.id}`]);
  });

  it('stops an old re-read as soon as a newer refresh replaces it', async () => {
    const [a, b, c] = [item(), item(), item()];
    let answerOld: (p: unknown) => void = () => undefined;
    const loadMore = vi
      .fn()
      .mockResolvedValueOnce({ items: [b], nextCursor: 'p2' })
      .mockResolvedValueOnce({ items: [c], nextCursor: null })
      .mockImplementationOnce(() => new Promise((r) => (answerOld = r)))
      .mockResolvedValue({ items: [c], nextCursor: null });
    const feed = (cursor: string) => (
      <TransactionFeed
        initial={{ items: [a], nextCursor: cursor }}
        today="2026-11-25"
        loadMore={loadMore}
        empty={null}
      />
    );
    const { rerender } = render(feed('one'));
    await userEvent.click(screen.getByRole('button', { name: 'Load more' }));
    await screen.findByText(b.description ?? '');
    // The row lands a render before the button stops saying it is loading.
    await userEvent.click(
      await screen.findByRole('button', { name: 'Load more' }),
    );
    await screen.findByText(c.description ?? '');
    rerender(feed('old'));
    rerender(feed('new'));
    await waitFor(() => {
      expect(loadMore).toHaveBeenCalledWith('new');
    });
    await act(async () => {
      answerOld({ items: [b], nextCursor: 'old-2' });
      await Promise.resolve();
    });
    expect(loadMore).not.toHaveBeenCalledWith('old-2');
  });

  it('falls back to the first page when the later pages cannot be read again', async () => {
    const [a, b] = [item(), item()];
    const loadMore = vi
      .fn()
      .mockResolvedValueOnce({ items: [b], nextCursor: null })
      .mockRejectedValueOnce(new Error('offline'));
    const feed = (cursor: string) => (
      <TransactionFeed
        initial={{ items: [a], nextCursor: cursor }}
        today="2026-11-25"
        loadMore={loadMore}
        empty={null}
      />
    );
    const { rerender } = render(feed('one'));
    await userEvent.click(screen.getByRole('button', { name: 'Load more' }));
    await screen.findByText(b.description ?? '');
    rerender(feed('two'));
    await waitFor(() => {
      expect(screen.queryByText(b.description ?? '')).toBeNull();
    });
    // The row goes a render before the button stops saying it is loading.
    expect(
      await screen.findByRole('button', { name: 'Load more' }),
    ).toBeTruthy();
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
    expect(screen.getByRole('button', { name: 'Clear all' })).toBeTruthy();
  });

  it('asks for the largest page for a single day, where a link must find its row', async () => {
    listTransactions.mockResolvedValue({ items: [item()], nextCursor: null });
    const day = { range: 'custom', from: '2026-11-20', to: '2026-11-20' };
    await renderPage(day);
    expect(listTransactions).toHaveBeenCalledWith({
      from: '2026-11-20',
      to: '2026-11-20',
      limit: 100,
    });
  });

  it('treats ?type=nonsense as no filter instead of failing', async () => {
    listTransactions.mockResolvedValue({ items: [item()], nextCursor: null });
    await renderPage({ type: 'nonsense' });
    expect(listTransactions).toHaveBeenCalledWith({});
    expect(screen.queryByRole('button', { name: 'Clear all' })).toBeNull();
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
