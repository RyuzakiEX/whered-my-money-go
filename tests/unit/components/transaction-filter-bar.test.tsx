// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Suspense, use, useState } from 'react';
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

  it('names the search apart from the filters it counts', async () => {
    const user = userEvent.setup();
    render(bar({ q: 'rent', type: 'expense' }));
    expect(
      screen.getByRole('button', { name: /^Filters,\s*1\s*applied$/ }),
    ).toBeTruthy();
    await user.click(
      screen.getByRole('button', { name: 'Remove filter: “rent”' }),
    );
    expect(urls()).toEqual(['/transactions?type=expense']);
  });

  it.each([
    [{ from: '2026-09-01' }, 'From Tue, Sep 1, 2026'],
    [{ to: '2026-09-30' }, 'Until Wed, Sep 30, 2026'],
    [
      { from: '2026-09-01', to: '2026-09-30' },
      'Tue, Sep 1, 2026 – Wed, Sep 30, 2026',
    ],
  ])('a custom range %o is named %s', (dates, label) => {
    render(bar({ range: 'custom', ...dates }));
    expect(
      screen.getByRole('button', { name: `Remove filter: ${label}` }),
    ).toBeTruthy();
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

  it('keeps a date being typed, and applies it only once it is whole', async () => {
    const user = userEvent.setup();
    const { rerender } = render(bar());
    await user.click(screen.getByRole('button', { name: /filters/i }));
    await user.selectOptions(screen.getByLabelText('Date'), 'custom');
    const from = screen.getByLabelText<HTMLInputElement>('From');
    // What a browser reports while the year is typed: 2, 20, 202, 2026.
    for (const year of ['0002', '0020', '0202']) {
      fireEvent.change(from, { target: { value: `${year}-11-20` } });
      expect(from.value).toBe(`${year}-11-20`);
    }
    expect(push).not.toHaveBeenCalled();
    fireEvent.change(from, { target: { value: '2026-11-20' } });
    expect(urls()).toEqual(['/transactions?range=custom&from=2026-11-20']);
    // The URL catching up keeps the same input, so focus stays put.
    rerender(bar({ range: 'custom', from: '2026-11-20' }));
    expect(screen.getByLabelText('From')).toBe(from);
    rerender(bar({ range: 'custom', from: '2026-01-01' }));
    expect(from.value).toBe('2026-01-01');
  });

  it('a date from an earlier push never overwrites further typing', async () => {
    const user = userEvent.setup();
    const { rerender } = render(bar({ range: 'custom', from: '2026-01-01' }));
    await user.click(screen.getByRole('button', { name: /filters/i }));
    const from = screen.getByLabelText<HTMLInputElement>('From');
    fireEvent.change(from, { target: { value: '2026-02-01' } });
    fireEvent.change(from, { target: { value: '0002-02-01' } });
    rerender(bar({ range: 'custom', from: '2026-02-01' }));
    expect(from.value).toBe('0002-02-01');
    fireEvent.blur(from);
    expect(screen.getByRole('alert').textContent).toContain("isn't applied");
  });

  it('says a reversed range is not applied, then applies both once fixed', async () => {
    const user = userEvent.setup();
    render(bar({ range: 'custom', to: '2026-01-31' }));
    await user.click(screen.getByRole('button', { name: /filters/i }));
    fireEvent.change(screen.getByLabelText('From'), {
      target: { value: '2026-06-01' },
    });
    expect(push).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toContain('From is after To');
    fireEvent.change(screen.getByLabelText('To'), {
      target: { value: '2026-12-31' },
    });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(urls()).toEqual([
      '/transactions?range=custom&from=2026-06-01&to=2026-12-31',
    ]);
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
    await user.click(screen.getByRole('button', { name: 'Clear all' }));
    expect(urls().at(-1)).toBe('/transactions');
  });

  it('shows nothing applied for the default view', () => {
    render(bar());
    expect(screen.queryByRole('button', { name: 'Clear all' })).toBeNull();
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

  describe('while a navigation is on its way', () => {
    // As the router does it: push suspends the transition until the page for
    // the new URL arrives.
    let land: (filters: TransactionFilters) => void = () => undefined;
    async function openPage(filters: TransactionFilters) {
      const start = Promise.resolve(filters);
      function Page() {
        const [url, setUrl] = useState(start);
        push.mockImplementation(() => {
          setUrl(
            new Promise((resolve) => {
              land = resolve;
            }),
          );
        });
        return bar(use(url));
      }
      await act(async () => {
        render(
          <Suspense>
            <Page />
          </Suspense>,
        );
        await start;
      });
    }
    afterEach(() => {
      push.mockReset();
    });

    it('a second filter keeps the first', async () => {
      const user = userEvent.setup();
      await openPage({});
      await user.click(screen.getByRole('button', { name: /filters/i }));
      await user.selectOptions(screen.getByLabelText('Type'), 'expense');
      await user.selectOptions(screen.getByLabelText('Account'), WALLET);
      expect(urls()).toEqual([
        '/transactions?type=expense',
        `/transactions?account=${WALLET}&type=expense`,
      ]);
      await act(async () => {
        land({ type: 'expense', account: WALLET });
        await Promise.resolve();
      });
      expect(screen.getByLabelText<HTMLSelectElement>('Type').value).toBe(
        'expense',
      );
      expect(screen.getByLabelText<HTMLSelectElement>('Account').value).toBe(
        WALLET,
      );
    });

    it('a filter picked after Clear all does not bring the old ones back', async () => {
      const user = userEvent.setup();
      await openPage({ type: 'expense' });
      await user.click(screen.getByRole('button', { name: 'Clear all' }));
      await user.click(screen.getByRole('button', { name: /filters/i }));
      await user.selectOptions(screen.getByLabelText('Account'), WALLET);
      expect(urls()).toEqual([
        '/transactions',
        `/transactions?account=${WALLET}`,
      ]);
    });
  });
});
