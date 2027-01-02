// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { projectGoal } from '@/lib/core/goals';
import type { DashboardGoals, Goal, GoalListItem } from '@/lib/core/types';

import DashboardPage from '@/app/(app)/dashboard/page';
import { MixedCurrencyError } from '@/lib/core/money/arithmetic';
import type { DashboardSafeToSpend } from '@/lib/core/safe-to-spend';
import {
  buildMoneyTimeline,
  type DashboardUpcoming,
  type TimelineInput,
} from '@/lib/core/timeline';
import type { Account } from '@/lib/core/types';
import type { DashboardSummary } from '@/lib/server/queries/dashboard';

import {
  event,
  input,
  TIMELINE_FIXTURE_ALL_INCOME,
  TIMELINE_FIXTURE_OPENING_NEGATIVE,
  TIMELINE_FIXTURE_SHORTFALL,
  TIMELINE_FIXTURE_SPEC_S10,
} from '../core/timeline/fixtures';

/**
 * M4-F01, the metric tiles. The page is an async Server Component: called
 * for its JSX, then rendered, with the summary mocked. Every figure here is
 * one the summary computed; the page only formats it.
 */

const cookieNames = new Set<string>();
vi.mock('next/headers', () => ({
  cookies: () =>
    Promise.resolve({ has: (name: string) => cookieNames.has(name) }),
}));
vi.mock('next/navigation', () => ({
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
const summary =
  vi.fn<(options?: { range?: string }) => Promise<DashboardSummary | null>>();
vi.mock('@/lib/server/queries/dashboard', () => ({
  getDashboardSummary: (options?: { range?: string }) => summary(options),
}));

const progress = vi.fn(() =>
  Promise.resolve({ hasAccount: true, hasIncome: true, hasExpense: true }),
);
vi.mock('@/lib/server/queries/onboarding', () => ({
  getOnboardingProgress: () => progress(),
}));

// M5-F03: the budget-health widget reads this month's budgets.
const budgets = vi.fn(() => Promise.resolve(null as unknown));
vi.mock('@/lib/server/queries/budgets', () => ({
  listBudgets: () => budgets(),
}));

// M6-F03: the goals widget reads the user's goals.
const goals = vi.fn(() =>
  Promise.resolve({ kind: 'goals', items: [] } as DashboardGoals),
);
vi.mock('@/lib/server/queries/goals-overview', () => ({
  getDashboardGoals: () => goals(),
}));

// M7-F01: the Safe to Spend card.
const safeToSpend = vi.fn(() =>
  Promise.resolve<DashboardSafeToSpend>({ kind: 'no_accounts' }),
);
vi.mock('@/lib/server/queries/safe-to-spend-overview', () => ({
  getDashboardSafeToSpend: () => safeToSpend(),
}));

// M8-F05: what is coming up.
const upcoming = vi.fn(() =>
  Promise.resolve<DashboardUpcoming>({ kind: 'no_accounts' }),
);
vi.mock('@/lib/server/queries/upcoming-overview', () => ({
  getDashboardUpcoming: () => upcoming(),
}));

// M8-F06: the sheet lives in the (app) layout; the page only opens it.
vi.mock(
  '@/components/transactions/add-transaction-provider',
  async (original) => ({
    ...(await original<object>()),
    useAddTransaction: () => ({ open: vi.fn(), record: vi.fn() }),
  }),
);

// Recharts' ResponsiveContainer measures its parent; jsdom has no layout
// and no ResizeObserver.
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe = vi.fn();
    unobserve = vi.fn();
    disconnect = vi.fn();
  },
);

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
    cashFlow: {
      granularity: 'day',
      buckets: [],
      totals: { incomeMinor: 0, expensesMinor: 0, netMinor: 0 },
    },
    breakdown: { totalMinor: 0, slices: [] },
    recent: [],
    convertedAt: null,
    ...overrides,
  };
}

const tile = (name: string) => screen.getByRole('region', { name });
const plain = (text: string | null) => (text ?? '').replace(/[  ]/g, ' ');

beforeEach(() => {
  summary.mockReset();
});

describe('converted figures (M9-B12)', () => {
  it('says at which rate when a figure includes another currency', async () => {
    summary.mockResolvedValue(base({ convertedAt: '2026-12-11' }));
    render(await DashboardPage({ searchParams: Promise.resolve({}) }));
    expect(plain(screen.getByTestId('converted-note').textContent)).toBe(
      'Includes other currencies, converted to PHP at ECB rates of Fri, Dec 11, 2026.',
    );
  });

  it('says nothing when every figure was already in the profile currency', async () => {
    summary.mockResolvedValue(base());
    render(await DashboardPage({ searchParams: Promise.resolve({}) }));
    expect(screen.queryByTestId('converted-note')).toBeNull();
  });
});

describe('dashboard metric tiles', () => {
  it('shows the four figures, formatted in the profile currency', async () => {
    summary.mockResolvedValue(base());
    render(await DashboardPage({ searchParams: Promise.resolve({}) }));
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
    render(await DashboardPage({ searchParams: Promise.resolve({}) }));
    const income = plain(tile('Monthly income').textContent);
    expect(income).toContain('+₱10,000.00');
    expect(income).toContain('Up ₱10,000.00 from last month');
    const expenses = plain(tile('Monthly expenses').textContent);
    expect(expenses).toContain('-₱449.50');
    expect(expenses).toContain('Down ₱449.50 from last month');
  });

  it('says which accounts the balance counts, and offers no balance delta', async () => {
    summary.mockResolvedValue(base());
    render(await DashboardPage({ searchParams: Promise.resolve({}) }));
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
    render(await DashboardPage({ searchParams: Promise.resolve({}) }));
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
    render(await DashboardPage({ searchParams: Promise.resolve({}) }));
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
    render(await DashboardPage({ searchParams: Promise.resolve({}) }));
    expect(plain(tile('Current balance').textContent)).toContain(
      'Add an account to see your balance.',
    );
  });

  it('refuses to show figures when a row is in another currency', async () => {
    summary.mockRejectedValue(
      new MixedCurrencyError('PHP', 'USD', 'monthly aggregates'),
    );
    render(await DashboardPage({ searchParams: Promise.resolve({}) }));
    expect(
      screen.getByRole('heading', { name: 'Figures unavailable' }),
    ).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Monthly income' })).toBeNull();
  });
});

describe('dashboard cash-flow chart', () => {
  const withFlow = () =>
    base({
      cashFlow: {
        granularity: 'day',
        buckets: [
          {
            start: '2026-12-01',
            end: '2026-12-01',
            incomeMinor: 5_000_000,
            expensesMinor: 125_050,
            netMinor: 4_874_950,
          },
          {
            start: '2026-12-02',
            end: '2026-12-02',
            incomeMinor: 0,
            expensesMinor: 0,
            netMinor: 0,
          },
        ],
        totals: {
          incomeMinor: 5_000_000,
          expensesMinor: 125_050,
          netMinor: 4_874_950,
        },
      },
    });

  it('is one image with a summarising label, and its numbers are a table', async () => {
    summary.mockResolvedValue(withFlow());
    render(await DashboardPage({ searchParams: Promise.resolve({}) }));
    const chart = screen.getByRole('img', { name: /^Cash flow, this month:/ });
    expect(plain(chart.getAttribute('aria-label'))).toBe(
      'Cash flow, this month: income ₱50,000.00, expenses ₱1,250.50',
    );
    const table = screen.getByRole('table');
    const rows = within(table)
      .getAllByRole('row')
      .map((r) => plain(r.textContent));
    expect(rows).toEqual([
      'PeriodIncomeExpensesNet',
      'Dec 1₱50,000.00₱1,250.50₱48,749.50',
      'Dec 2₱0.00₱0.00₱0.00',
      'Total₱50,000.00₱1,250.50₱48,749.50',
    ]);
  });

  it('hides the table visually until "View as table" is pressed', async () => {
    summary.mockResolvedValue(withFlow());
    render(await DashboardPage({ searchParams: Promise.resolve({}) }));
    const toggle = screen.getByRole('button', { name: 'View as table' });
    const holder = screen.getByRole('table').parentElement;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(holder?.className).toContain('sr-only');
    fireEvent.click(toggle);
    expect(
      screen
        .getByRole('button', { name: 'Hide table' })
        .getAttribute('aria-expanded'),
    ).toBe('true');
    expect(holder?.className).not.toContain('sr-only');
  });

  it('explains an empty range instead of drawing empty axes', async () => {
    summary.mockResolvedValue(base());
    render(await DashboardPage({ searchParams: Promise.resolve({}) }));
    expect(screen.queryByRole('img')).toBeNull();
    expect(
      screen.getByText(/No income or expenses recorded for this month yet/),
    ).toBeTruthy();
  });

  it('reads the range from the URL, and falls back on anything unknown', async () => {
    summary.mockResolvedValue(withFlow());
    render(
      await DashboardPage({
        searchParams: Promise.resolve({ range: 'last-3-months' }),
      }),
    );
    expect(summary).toHaveBeenLastCalledWith({ range: 'last-3-months' });
    const nav = screen.getByRole('navigation', { name: 'Cash flow range' });
    const current = within(nav).getByRole('link', { current: true });
    expect(current.textContent).toBe('Last 3 months');
    expect(
      within(nav)
        .getByRole('link', { name: 'This month' })
        .getAttribute('href'),
    ).toBe('/dashboard');
    cleanup();

    render(
      await DashboardPage({
        searchParams: Promise.resolve({ range: 'forever' }),
      }),
    );
    expect(summary).toHaveBeenLastCalledWith({ range: 'this-month' });
  });
});

describe('dashboard layout and first run', () => {
  it('has one h1, then h2 sections in reading order', async () => {
    summary.mockResolvedValue(base());
    render(await DashboardPage({ searchParams: Promise.resolve({}) }));
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    const sections = screen
      .getAllByRole('heading', { level: 2 })
      .map((h) => h.textContent)
      .filter((t) => !t.startsWith('Monthly') && t !== 'Current balance');
    expect(sections).toEqual([
      'Safe to Spend',
      'Budget health',
      'Where did my money go?',
      'Cash flow',
      'Savings goals',
      'Upcoming expenses',
      'Recent transactions',
    ]);
  });

  it('shows the checklist with the next step until all three are done', async () => {
    summary.mockResolvedValue(base({ accounts: [] }));
    progress.mockResolvedValueOnce({
      hasAccount: false,
      hasIncome: false,
      hasExpense: false,
    });
    render(await DashboardPage({ searchParams: Promise.resolve({}) }));
    const checklist = screen.getByRole('region', {
      name: 'Let’s get you set up',
    });
    expect(checklist.textContent).toContain('0 of 3 done');
    expect(
      within(checklist)
        .getByRole('link', { name: 'Create an account' })
        .getAttribute('href'),
    ).toBe('/accounts');
    cleanup();

    progress.mockResolvedValueOnce({
      hasAccount: true,
      hasIncome: true,
      hasExpense: false,
    });
    render(await DashboardPage({ searchParams: Promise.resolve({}) }));
    const later = screen.getByRole('region', { name: 'Let’s get you set up' });
    expect(later.textContent).toContain('2 of 3 done');
    expect(later.textContent).toContain('Add your income, done');
    expect(
      within(later).getByRole('button', { name: 'Add an expense' }),
    ).toBeTruthy();
  });

  it('hides the checklist once every step is done', async () => {
    summary.mockResolvedValue(base());
    render(await DashboardPage({ searchParams: Promise.resolve({}) }));
    expect(
      screen.queryByRole('region', { name: 'Let’s get you set up' }),
    ).toBeNull();
  });
});

describe('Safe to Spend on the dashboard (M7-F01)', () => {
  const ready = {
    kind: 'ready',
    convertedAt: '2026-12-11',
    result: {
      totalMinor: 2_350_000,
      status: 'green',
      terms: [],
      currency: 'PHP',
      horizon: { from: '2026-12-08', to: '2026-12-31' },
    },
  } as const;

  it('keeps its figure when the month’s other figures cannot be shown', async () => {
    summary.mockRejectedValue(new MixedCurrencyError('PHP', 'USD', 'x'));
    safeToSpend.mockResolvedValueOnce(ready);
    render(await DashboardPage({ searchParams: Promise.resolve({}) }));
    expect(
      plain(
        within(tile('Safe to Spend')).getByTestId('safe-to-spend-figure')
          .textContent,
      ),
    ).toBe('₱23,500.00');
  });

  it('explains the figure until the browser says it was explained', async () => {
    for (const [seen, notes] of [
      [false, 1],
      [true, 0],
    ] as const) {
      if (seen) cookieNames.add('sts-explained');
      summary.mockResolvedValue(base());
      safeToSpend.mockResolvedValueOnce(ready);
      render(await DashboardPage({ searchParams: Promise.resolve({}) }));
      expect(screen.queryAllByRole('note')).toHaveLength(notes);
      cleanup();
    }
    cookieNames.clear();
  });

  it('keeps the rest of the page when it did not load', async () => {
    summary.mockResolvedValue(base());
    safeToSpend.mockResolvedValueOnce({ kind: 'error' });
    render(await DashboardPage({ searchParams: Promise.resolve({}) }));
    expect(tile('Safe to Spend').textContent).toMatch(/didn’t load/);
    expect(tile('Monthly income')).toBeTruthy();
  });
});

describe('budget health on the dashboard (M5-F03)', () => {
  const emptyView = {
    items: [],
    otherCurrency: [],
  };

  it('prompts for a budget when there is none this month', async () => {
    summary.mockResolvedValue(base());
    budgets.mockResolvedValueOnce(emptyView);
    render(await DashboardPage({ searchParams: Promise.resolve({}) }));
    const widget = screen.getByRole('region', { name: 'Budget health' });
    expect(
      within(widget).getByRole('link', { name: 'Set up a budget' }),
    ).toBeTruthy();
  });

  it('does not call budgets in another currency "none"', async () => {
    summary.mockResolvedValue(base());
    budgets.mockResolvedValueOnce({
      ...emptyView,
      otherCurrency: [{ budget: {}, category: {} }],
    });
    render(await DashboardPage({ searchParams: Promise.resolve({}) }));
    expect(
      screen.getByRole('region', { name: 'Budget health' }).textContent,
    ).toMatch(/set in another currency/);
  });

  it('keeps the dashboard up when the budgets cannot be read', async () => {
    // Code review of M5-F03: any failure but mixed currency used to reject
    // the page's Promise.all and blank the whole dashboard.
    const stderr = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    summary.mockResolvedValue(base());
    budgets.mockRejectedValueOnce(new Error('budget spend read failed: 500'));
    render(await DashboardPage({ searchParams: Promise.resolve({}) }));
    expect(
      screen.getByRole('region', { name: 'Budget health' }).textContent,
    ).toMatch(/didn’t load/);
    expect(screen.getByRole('region', { name: 'Monthly income' })).toBeTruthy();
    // The code only: never the driver's words, never an amount.
    expect(String(stderr.mock.calls[0]?.[0])).toContain(
      'dashboard.budget_health_failed',
    );
    expect(String(stderr.mock.calls[0]?.[0])).not.toContain('failed: 500');
    stderr.mockRestore();
  });

  it('says so, rather than guessing, for spend in another currency', async () => {
    summary.mockResolvedValue(base());
    budgets.mockRejectedValueOnce(
      new MixedCurrencyError('PHP', 'USD', 'budget spend'),
    );
    render(await DashboardPage({ searchParams: Promise.resolve({}) }));
    expect(
      screen.getByRole('region', { name: 'Budget health' }).textContent,
    ).toMatch(/unavailable/);
  });
});

describe('the goals widget (M6-F03)', () => {
  const TODAY = '2026-12-14';
  function goalItem(
    name: string,
    savedMinor: number,
    targetMinor: number,
    status: Goal['status'] = 'active',
  ): GoalListItem {
    const goal: Goal = {
      id: `00000000-0000-4000-8000-${String(savedMinor).padStart(12, '0')}`,
      name,
      targetAmountMinor: targetMinor,
      currentAmountMinor: savedMinor,
      currency: 'PHP',
      targetDate: null,
      monthlyTargetMinor: null,
      status,
      accountId: null,
      achievedAt: null,
      displayOrder: 0,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    };
    return {
      goal,
      projection: projectGoal({ today: TODAY, goal, contributions: [] }),
      contributionCount: 0,
    };
  }
  const widget = () => screen.getByRole('region', { name: 'Savings goals' });

  it('lists the active goals as saved / target with the percent, linking to the goals page', async () => {
    summary.mockResolvedValue(base());
    goals.mockResolvedValueOnce({
      kind: 'goals',
      items: [
        goalItem('Japan Trip', 4_200_000, 12_000_000),
        goalItem('Laptop', 7_000_000, 7_000_000, 'achieved'),
      ],
    });
    render(await DashboardPage({ searchParams: Promise.resolve({}) }));
    const japan = within(widget()).getByRole('listitem', {
      name: 'Japan Trip',
    });
    expect(
      plain(within(japan).getByTestId('goal-widget-figures').textContent),
    ).toBe('₱42,000.00 / ₱120,000.00');
    expect(within(japan).getByTestId('goal-widget-percent').textContent).toBe(
      '35%',
    );
    expect(
      within(japan).getByRole('progressbar').getAttribute('aria-valuenow'),
    ).toBe('35');
    // A reached goal is history: the goals page has it.
    expect(
      within(widget()).queryByRole('listitem', { name: 'Laptop' }),
    ).toBeNull();
    expect(
      within(widget())
        .getByRole('link', { name: 'See all goals' })
        .getAttribute('href'),
    ).toBe('/goals');
  });

  it('shows three, and says how many more', async () => {
    summary.mockResolvedValue(base());
    goals.mockResolvedValueOnce({
      kind: 'goals',
      items: [1, 2, 3, 4, 5].map((n) =>
        goalItem(`Goal ${String(n)}`, n * 100, 10_000),
      ),
    });
    render(await DashboardPage({ searchParams: Promise.resolve({}) }));
    expect(within(widget()).getAllByRole('listitem')).toHaveLength(3);
    expect(widget().textContent).toContain('And 2 more on the goals page.');
  });

  it('invites the first goal when there are none', async () => {
    summary.mockResolvedValue(base());
    render(await DashboardPage({ searchParams: Promise.resolve({}) }));
    expect(
      within(widget())
        .getByRole('link', { name: 'Set a goal' })
        .getAttribute('href'),
    ).toBe('/goals');
  });

  it('cheers when every goal is reached', async () => {
    summary.mockResolvedValue(base());
    goals.mockResolvedValueOnce({
      kind: 'goals',
      items: [goalItem('Laptop', 7_000_000, 7_000_000, 'achieved')],
    });
    render(await DashboardPage({ searchParams: Promise.resolve({}) }));
    expect(widget().textContent).toContain(
      'Every goal you’re working on is reached.',
    );
  });

  it('says so when the goals did not load, and the page still renders', async () => {
    summary.mockResolvedValue(base());
    goals.mockResolvedValueOnce({ kind: 'error' });
    render(await DashboardPage({ searchParams: Promise.resolve({}) }));
    expect(widget().textContent).toMatch(/didn’t load this time/);
    expect(screen.getByRole('region', { name: 'Monthly income' })).toBeTruthy();
  });
});

describe('the upcoming expenses widget (M8-F05)', () => {
  const widget = () =>
    screen.getByRole('region', { name: 'Upcoming expenses' });

  async function show(state: DashboardUpcoming) {
    summary.mockResolvedValue(base());
    upcoming.mockResolvedValueOnce(state);
    render(await DashboardPage({ searchParams: Promise.resolve({}) }));
    return plain(widget().textContent);
  }
  const ready = (i: TimelineInput, convertedAt: string | null = null) =>
    show({
      kind: 'ready',
      result: buildMoneyTimeline(i),
      recordable: {},
      convertedAt,
    });

  it('lists what goes out with its date and amount, never income, and links on', async () => {
    const text = await ready(TIMELINE_FIXTURE_SPEC_S10);
    expect(
      within(widget())
        .getAllByRole('listitem')
        .map((li) => plain(li.textContent)),
    ).toEqual([
      'RentSat, Sep 12, 2026−₱15,000.00, money out',
      'Credit CardTue, Sep 15, 2026−₱8,500.00, money out',
      'InternetFri, Sep 25, 2026−₱1,800.00, money out',
    ]);
    expect(text).not.toContain('Salary');
    expect(text).not.toContain('below zero');
    expect(text).not.toContain('more');
    expect(
      within(widget())
        .getByRole('link', { name: 'See the timeline' })
        .getAttribute('href'),
    ).toBe('/timeline');
  });

  const seven = (rest: Partial<TimelineInput> = {}) =>
    input(
      [10, 11, 12, 13, 14, 15, 16].map((day) =>
        event(`2026-09-${String(day)}`, `Bill ${String(day)}`, 'out', 100),
      ),
      rest,
    );

  it('shows five, and says how many more', async () => {
    const text = await ready(seven());
    expect(within(widget()).getAllByRole('listitem')).toHaveLength(5);
    expect(text).toContain('And 2 more on the timeline.');
  });

  it('says both how many more it knows of and where a cut list ends', async () => {
    const text = await ready(seven({ maxEvents: 6 }));
    expect(text).toContain(
      'only the days up to Tue, Sep 15, 2026 are counted.',
    );
    expect(text).toContain('And 1 more on the timeline.');
  });

  it('says a shortfall is coming, when and by how much, before the list', async () => {
    const text = await ready(TIMELINE_FIXTURE_SHORTFALL);
    expect(text).toMatch(
      /Your balance is set to go below zero on Sat, Sep 12, 2026It would be ₱5,000\.00 short that day\..*Rent/,
    );
  });

  it('says a balance is below zero already, with or without bills', async () => {
    expect(await ready(TIMELINE_FIXTURE_OPENING_NEGATIVE)).toContain(
      'Your balance is below zero todayIt’s ₱2,000.00 short now.',
    );
    cleanup();
    const text = await ready(input([], { openingBalanceMinor: -200_000 }));
    expect(text).toContain(
      'No payments are due from your spendable accounts in the next 30 days.',
    );
    expect(text).not.toContain('Enjoy');
  });

  it('has a short positive line when nothing goes out', async () => {
    expect(await ready(TIMELINE_FIXTURE_ALL_INCOME)).toContain(
      'Nothing to pay from your spendable accounts in the next 30 days. Enjoy the quiet.',
    );
    expect(within(widget()).queryByRole('list')).toBeNull();
  });

  it('is not cheerful about a list cut before its first bill', async () => {
    const text = await ready({
      ...TIMELINE_FIXTURE_SPEC_S10,
      maxEvents: 1,
    });
    expect(text).toContain('There’s too much coming up to check all of it.');
    expect(text).not.toContain('Enjoy');
  });

  it('limits a cut shortfall to the days it counted', async () => {
    const text = await ready({ ...TIMELINE_FIXTURE_SHORTFALL, maxEvents: 1 });
    expect(text).toContain('It would be ₱5,000.00 short that day.');
    expect(text).toContain('only the days up to Sat, Sep 12, 2026 are counted');
  });

  it('still warns when the month’s other figures cannot be shown', async () => {
    summary.mockRejectedValue(new MixedCurrencyError('PHP', 'USD', 'x'));
    upcoming.mockResolvedValueOnce({
      kind: 'ready',
      result: buildMoneyTimeline(TIMELINE_FIXTURE_SHORTFALL),
      recordable: {},
      convertedAt: null,
    });
    render(await DashboardPage({ searchParams: Promise.resolve({}) }));
    expect(widget().textContent).toContain('set to go below zero');
  });

  it('offers to record a recurring payment, and not a one-off', async () => {
    const [, rent, card] = TIMELINE_FIXTURE_SPEC_S10.events;
    if (!rent || !card) throw new Error('fixture');
    await show({
      kind: 'ready',
      result: buildMoneyTimeline(input([rent, card])),
      recordable: {
        [rent.sourceId]: {
          ruleId: 'rule-rent',
          occurrenceOn: rent.date,
          label: 'Rent',
          type: 'expense',
          accountId: 'a-1',
          amountMinor: 1_500_000,
          currency: 'PHP',
          categoryName: null,
          description: null,
        },
      },
      convertedAt: null,
    });
    expect(
      within(widget())
        .getAllByRole('button')
        .map((b) => b.getAttribute('aria-label')),
    ).toEqual(['Record payment: Rent, Sat, Sep 12, 2026']);
  });

  it('says at which rate an amount was converted', async () => {
    expect(await ready(TIMELINE_FIXTURE_SPEC_S10, '2026-09-08')).toContain(
      'converted to PHP at ECB rates of Tue, Sep 8, 2026',
    );
  });

  it.each([
    ['no_accounts', /Add an account/],
    ['all_excluded', /left out of Safe to Spend/],
    ['unavailable', /no exchange rates yet/],
    ['error', /didn’t load this time/],
  ] as const)('explains %s, and the page still renders', async (kind, why) => {
    expect(await show({ kind })).toMatch(why);
    expect(within(widget()).queryByRole('link')).toBeNull();
    expect(tile('Monthly income')).toBeTruthy();
  });
});
