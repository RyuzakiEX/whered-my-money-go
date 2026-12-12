// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import BudgetPage from '@/app/(app)/budget/page';
import { parsePeriodParam } from '@/app/(app)/budget/period-param';
import { MixedCurrencyError } from '@/lib/core/money/arithmetic';
import type {
  BudgetListItem,
  BudgetProgress,
  BudgetStatus,
} from '@/lib/core/types';
import type { BudgetPeriodView } from '@/lib/server/queries/budgets';

/**
 * M5-F01, the budget page. An async Server Component: called for its JSX,
 * then rendered, with listBudgets mocked. Every figure is one the query
 * computed; the page only formats and lays it out.
 */

vi.mock('next/navigation', () => ({
  // The budget dialog refreshes after a save it cannot confirm (M5-F02).
  useRouter: () => ({ refresh: vi.fn() }),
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
const list = vi.fn<(period?: string) => Promise<BudgetPeriodView | null>>();
vi.mock('@/lib/server/queries/budgets', () => ({
  listBudgets: (period?: string) => list(period),
}));
vi.mock('@/app/(app)/budget/actions', () => ({
  copyBudgets: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
}));
const categoryRow = (id: string, name: string, type = 'expense') => ({
  id,
  name,
  type,
  color: '#e11d48',
  icon: 'tag',
  isDefault: false,
  archivedAt: null,
  createdAt: '2026-11-01T00:00:00Z',
  transactionCount: 0,
});
vi.mock('@/lib/server/queries/categories', () => ({
  listCategories: () =>
    Promise.resolve([
      categoryRow('c-Food', 'Food'),
      categoryRow('c-Pets', 'Pets'),
      categoryRow('c-Salary', 'Salary', 'income'),
    ]),
}));

afterEach(cleanup);
beforeEach(() => {
  list.mockReset();
});

const plain = (text: string | null) => (text ?? '').replace(/[  ]/g, ' ');

function progress(
  budgetMinor: number,
  spentMinor: number,
  status: BudgetStatus,
): BudgetProgress {
  return {
    budgetMinor,
    spentMinor,
    remainingMinor: budgetMinor - spentMinor,
    // Unrounded, as lib/core returns it: 1/3 spent is 33.333…
    percentUsed: (spentMinor * 100) / budgetMinor,
    status,
    daysElapsed: 12,
    daysRemaining: 19,
    daysInPeriod: 31,
  };
}

function item(
  name: string,
  budgetMinor: number,
  spentMinor: number,
  status: BudgetStatus,
): BudgetListItem {
  return {
    budget: {
      id: `b-${name}`,
      categoryId: `c-${name}`,
      amountMinor: budgetMinor,
      currency: 'PHP',
      period: 'monthly',
      periodStart: '2026-12-01',
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-01T00:00:00Z',
    },
    category: {
      id: `c-${name}`,
      name,
      color: '#e11d48',
      icon: 'tag',
      archivedAt: null,
    },
    progress: progress(budgetMinor, spentMinor, status),
  };
}

/** Spec §11's four rows: two of them over budget. */
const SPEC_S11 = [
  item('Food', 1_000_000, 720_000, 'on_track'),
  item('Transportation', 400_000, 480_000, 'exceeded'),
  item('Entertainment', 300_000, 210_000, 'on_track'),
  item('Shopping', 500_000, 540_000, 'exceeded'),
];

function view(overrides: Partial<BudgetPeriodView> = {}): BudgetPeriodView {
  return {
    today: '2026-12-12',
    currency: 'PHP',
    periodStart: '2026-12-01',
    periodEnd: '2026-12-31',
    access: 'current',
    readOnly: false,
    items: SPEC_S11,
    unbudgeted: [],
    otherCurrency: [],
    totals: {
      budgetMinor: 2_200_000,
      spentMinor: 1_950_000,
      remainingMinor: 250_000,
    },
    convertedAt: null,
    ...overrides,
  };
}

async function renderPage(params: Record<string, string> = {}) {
  render(await BudgetPage({ searchParams: Promise.resolve(params) }));
}

const row = (name: string) => screen.getByRole('listitem', { name });

describe('converted spend (M9-B12)', () => {
  it('says at which rate when spend in another currency was converted', async () => {
    list.mockResolvedValue(view({ convertedAt: '2026-12-11' }));
    await renderPage();
    expect(plain(screen.getByTestId('converted-note').textContent)).toBe(
      'Includes other currencies, converted to PHP at ECB rates of Fri, Dec 11, 2026.',
    );
  });

  it('says nothing when all spend was in the profile currency', async () => {
    list.mockResolvedValue(view());
    await renderPage();
    expect(screen.queryByTestId('converted-note')).toBeNull();
  });
});

describe('budget rows', () => {
  it('renders spec §11 faithfully: spent over budget, per row', async () => {
    list.mockResolvedValue(view());
    await renderPage();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      'Budget',
    );
    const figures = (name: string) =>
      plain(within(row(name)).getByTestId('budget-figures').textContent);
    expect(figures('Food')).toBe('₱7,200.00 / ₱10,000.00');
    expect(figures('Transportation')).toBe('₱4,800.00 / ₱4,000.00');
    expect(figures('Entertainment')).toBe('₱2,100.00 / ₱3,000.00');
    expect(figures('Shopping')).toBe('₱5,400.00 / ₱5,000.00');
  });

  it('says the status in words, not only in colour', async () => {
    list.mockResolvedValue(view());
    await renderPage();
    expect(within(row('Food')).getByText('On track')).toBeTruthy();
    expect(within(row('Transportation')).getByText('Over budget')).toBeTruthy();
  });

  it('caps the bar at full but shows the true overspend and a negative remaining', async () => {
    list.mockResolvedValue(view());
    await renderPage();
    const over = row('Transportation');
    const bar = within(over).getByRole('progressbar');
    expect(bar.getAttribute('aria-valuenow')).toBe('100');
    expect(bar.getAttribute('aria-valuetext')).toBe('120% used');
    expect(
      plain(within(over).getByTestId('budget-remaining').textContent),
    ).toBe('-₱800.00 left');
    expect(
      plain(within(row('Food')).getByTestId('budget-remaining').textContent),
    ).toBe('₱2,800.00 left');
  });

  it('speaks a whole percentage, rounded down, never a float', async () => {
    list.mockResolvedValue(
      view({ items: [item('Food', 300_000, 100_000, 'on_track')] }),
    );
    await renderPage();
    const bar = within(row('Food')).getByRole('progressbar');
    expect(bar.getAttribute('aria-valuetext')).toBe('33% used');
    expect(bar.getAttribute('aria-valuenow')).toBe('33');
  });

  it('marks an at-risk row in words', async () => {
    list.mockResolvedValue(
      view({ items: [item('Food', 1_000_000, 920_000, 'at_risk')] }),
    );
    await renderPage();
    expect(within(row('Food')).getByText('Getting close')).toBeTruthy();
  });

  it('totals the budgets and spend from the query, doing no sums itself', async () => {
    list.mockResolvedValue(view());
    await renderPage();
    const total = screen.getByTestId('budget-total');
    expect(plain(within(total).getByTestId('budget-figures').textContent)).toBe(
      '₱19,500.00 / ₱22,000.00',
    );
    expect(
      plain(within(total).getByTestId('budget-remaining').textContent),
    ).toBe('₱2,500.00 left');
  });
});

describe('spending the page must not hide', () => {
  it('lists spending with no budget, biggest first, with a prompt', async () => {
    list.mockResolvedValue(
      view({
        unbudgeted: [
          {
            category: {
              id: 'c-pets',
              name: 'Pets',
              color: '#2563eb',
              icon: 'tag',
              archivedAt: null,
            },
            spentMinor: 150_000,
          },
        ],
      }),
    );
    await renderPage();
    const section = screen.getByRole('region', {
      name: 'Spending without a budget',
    });
    expect(plain(within(section).getByText(/Pets/).textContent)).toContain(
      'Pets',
    );
    expect(plain(section.textContent)).toContain('₱1,500.00');
    expect(section.textContent).toMatch(/give it a budget/i);
  });

  it('keeps a budget in another currency reachable, uncompared', async () => {
    const usd = item('Travel', 50_000, 0, 'on_track');
    list.mockResolvedValue(
      view({
        otherCurrency: [
          {
            budget: { ...usd.budget, currency: 'USD' },
            category: usd.category,
          },
        ],
      }),
    );
    await renderPage();
    const section = screen.getByRole('region', {
      name: 'Budgets in another currency',
    });
    expect(plain(section.textContent)).toContain('Travel');
    expect(plain(section.textContent)).toContain('$500.00');
    expect(within(section).queryByRole('progressbar')).toBeNull();
  });
});

describe('periods', () => {
  it('reads ?period=YYYY-MM as the 1st, and anything else as the current month', () => {
    expect(parsePeriodParam('2026-11')).toBe('2026-11-01');
    expect(parsePeriodParam(undefined)).toBeUndefined();
    for (const bad of [
      '2026-13',
      '2026-1',
      'nope',
      '2026-11-05',
      '0000-01',
      '1999-12',
      ['2026-11'],
    ])
      expect(parsePeriodParam(bad)).toBeUndefined();
  });

  it('asks for the period in the URL', async () => {
    list.mockResolvedValue(view());
    await renderPage({ period: '2026-11' });
    expect(list).toHaveBeenCalledWith('2026-11-01');
  });

  it('names the month and links to the months around it', async () => {
    list.mockResolvedValue(view());
    await renderPage();
    const nav = screen.getByRole('navigation', { name: 'Budget month' });
    expect(nav.textContent).toContain('December 2026');
    expect(
      within(nav)
        .getByRole('link', { name: 'Previous month' })
        .getAttribute('href'),
    ).toBe('/budget?period=2026-11');
    expect(
      within(nav)
        .getByRole('link', { name: 'Next month' })
        .getAttribute('href'),
    ).toBe('/budget?period=2027-01');
  });

  it('offers no month past next, which takes no budgets yet', async () => {
    list.mockResolvedValue(
      view({
        periodStart: '2027-01-01',
        periodEnd: '2027-01-31',
        access: 'next',
      }),
    );
    await renderPage();
    const nav = screen.getByRole('navigation', { name: 'Budget month' });
    expect(within(nav).queryByRole('link', { name: 'Next month' })).toBeNull();
  });

  it('shows a past month read-only, without the copy button', async () => {
    list.mockResolvedValue(
      view({
        periodStart: '2026-11-01',
        periodEnd: '2026-11-30',
        access: 'past',
        readOnly: true,
      }),
    );
    await renderPage();
    expect(screen.getByText(/read-only/i)).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: /copy last month/i }),
    ).toBeNull();
  });

  it('offers to copy last month into a writable month', async () => {
    list.mockResolvedValue(view());
    await renderPage();
    expect(
      screen.getByRole('button', { name: "Copy last month's budgets" }),
    ).toBeTruthy();
  });
});

describe('empty and unavailable', () => {
  it('greets a month with no budgets warmly, with the way in', async () => {
    list.mockResolvedValue(
      view({
        items: [],
        totals: { budgetMinor: 0, spentMinor: 0, remainingMinor: 0 },
      }),
    );
    await renderPage();
    expect(screen.getByText(/no budgets/i)).toBeTruthy();
    expect(screen.queryByTestId('budget-total')).toBeNull();
    expect(
      screen.getByRole('button', { name: "Copy last month's budgets" }),
    ).toBeTruthy();
  });

  it('shows no figures, rather than wrong ones, for spend in another currency', async () => {
    list.mockImplementation(() =>
      Promise.reject(new MixedCurrencyError('PHP', 'USD', 'budget spend')),
    );
    await renderPage();
    expect(
      screen.getByRole('heading', { name: 'Figures unavailable' }),
    ).toBeTruthy();
    expect(screen.queryByRole('progressbar')).toBeNull();
  });

  it('signs out a session with no profile', async () => {
    list.mockResolvedValue(null);
    await expect(renderPage()).rejects.toThrow('redirect /auth/signout');
  });
});

describe('editing from the page (M5-F02)', () => {
  it('offers Add, and Edit and Delete per row, in a writable month', async () => {
    list.mockResolvedValue(view());
    await renderPage();
    expect(screen.getByRole('button', { name: 'Add budget' })).toBeTruthy();
    expect(
      within(row('Food')).getByRole('button', { name: 'Edit the Food budget' }),
    ).toBeTruthy();
    expect(
      within(row('Food')).getByRole('button', {
        name: 'Delete the Food budget',
      }),
    ).toBeTruthy();
  });

  it('offers none of them in a past month', async () => {
    list.mockResolvedValue(
      view({ periodStart: '2026-11-01', access: 'past', readOnly: true }),
    );
    await renderPage();
    expect(screen.queryByRole('button', { name: 'Add budget' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Edit the/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Delete the/ })).toBeNull();
  });

  it('turns unbudgeted spending into a "Set a budget" for that category', async () => {
    list.mockResolvedValue(
      view({
        unbudgeted: [
          {
            category: {
              id: 'c-Pets',
              name: 'Pets',
              color: '#2563eb',
              icon: 'tag',
              archivedAt: null,
            },
            spentMinor: 150_000,
          },
        ],
      }),
    );
    await renderPage();
    const section = screen.getByRole('region', {
      name: 'Spending without a budget',
    });
    expect(
      within(section).getByRole('button', { name: 'Set a budget for Pets' }),
    ).toBeTruthy();
  });
});
