// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { TransactionFilterBar } from '@/components/transactions/transaction-filter-bar';
import type { TransactionFilters } from '@/lib/validation/transaction-filters';

/** M3-F03: every filter change is a navigation; nothing filters locally. */

const push = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({
  usePathname: () => '/transactions',
  useRouter: () => ({ push }),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const WALLET = '1c7a4b5f-9a2d-4d3b-8e4f-6b8c9d0e1f2a';
const FOOD = '3e9c6d7b-1c4f-4f5d-8a6b-8d0e1f2a3b4c';

function bar(filters: TransactionFilters = {}) {
  return (
    <TransactionFilterBar
      filters={filters}
      accounts={[{ id: WALLET, name: 'Wallet' }]}
      categories={[{ id: FOOD, name: 'Food', type: 'expense' }]}
    />
  );
}

const urls = () => push.mock.calls.map(([url]) => url as string);

describe('TransactionFilterBar', () => {
  it('debounces the search into one navigation', async () => {
    const user = userEvent.setup();
    render(bar());
    await user.type(screen.getByRole('searchbox'), 'lunch');
    await waitFor(() => {
      expect(urls()).toEqual(['/transactions?q=lunch']);
    });
    // And no stragglers after the pause.
    await new Promise((r) => setTimeout(r, 400));
    expect(push).toHaveBeenCalledTimes(1);
  });

  it('applies a type from the Filters popover, keeping the search', async () => {
    const user = userEvent.setup();
    render(bar({ q: 'rent' }));
    await user.click(screen.getByRole('button', { name: /filters/i }));
    // A named dialog: axe flags an unnamed one (aria-dialog-name).
    expect(screen.getByRole('dialog', { name: 'Filters' })).toBeTruthy();
    await user.selectOptions(screen.getByLabelText('Type'), 'expense');
    expect(urls()).toEqual(['/transactions?q=rent&type=expense']);
  });

  it('picking a preset drops custom dates; custom waits for a date', async () => {
    const user = userEvent.setup();
    render(bar({ range: 'custom', from: '2026-01-01' }));
    await user.click(screen.getByRole('button', { name: /filters/i }));
    await user.selectOptions(screen.getByLabelText('Date'), 'last-month');
    expect(urls()).toEqual(['/transactions?range=last-month']);

    cleanup();
    push.mockClear();
    render(bar());
    await user.click(screen.getByRole('button', { name: /filters/i }));
    await user.selectOptions(screen.getByLabelText('Date'), 'custom');
    expect(push).not.toHaveBeenCalled();
    await user.type(screen.getByLabelText('From'), '2026-09-01');
    expect(urls().at(-1)).toBe('/transactions?range=custom&from=2026-09-01');
  });

  it('shows each applied filter with a remove button, and Clear all', async () => {
    const user = userEvent.setup();
    render(bar({ type: 'income', account: WALLET, range: 'this-year' }));
    expect(
      screen.getByRole('button', { name: /^Filters\s*,\s*3\s*applied$/ }),
    ).toBeTruthy();
    await user.click(
      screen.getByRole('button', { name: 'Remove filter: Wallet' }),
    );
    expect(urls()).toEqual(['/transactions?type=income&range=this-year']);
    expect(
      screen.getByRole('link', { name: 'Clear all' }).getAttribute('href'),
    ).toBe('/transactions');
  });

  it('shows nothing applied for the default view', () => {
    render(bar());
    expect(screen.queryByRole('link', { name: 'Clear all' })).toBeNull();
  });

  it('a late URL from an earlier push never overwrites further typing', async () => {
    const user = userEvent.setup();
    const { rerender } = render(bar());
    const box = screen.getByRole<HTMLInputElement>('searchbox');
    await user.type(box, 'gro');
    await waitFor(() => {
      expect(urls()).toEqual(['/transactions?q=gro']);
    });
    // A second push goes out before the first one's URL has landed.
    await user.type(box, 'c');
    await waitFor(() => {
      expect(urls().at(-1)).toBe('/transactions?q=groc');
    });
    await user.type(box, 'eries');
    // Now the first push's URL lands, mid-typing.
    rerender(bar({ q: 'gro' }));
    expect(box.value).toBe('groceries');
    await waitFor(() => {
      expect(urls().at(-1)).toBe('/transactions?q=groceries');
    });
  });

  it('follows the URL when Back changes the search from outside', () => {
    const { rerender } = render(bar({ q: 'rent' }));
    expect(screen.getByRole<HTMLInputElement>('searchbox').value).toBe('rent');
    rerender(bar({}));
    expect(screen.getByRole<HTMLInputElement>('searchbox').value).toBe('');
  });
});
