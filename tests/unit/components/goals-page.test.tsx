// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import GoalsPage from '@/app/(app)/goals/page';
import { projectGoal, type ProjectionContribution } from '@/lib/core/goals';
import type { Account, Goal, GoalListItem } from '@/lib/core/types';
import type { GoalsView } from '@/lib/server/queries/goals';

/**
 * M6-F01, the goals page. An async Server Component: called for its JSX,
 * then rendered, with listGoals mocked. The projections are lib/core's own
 * (projectGoal), so the page is shown real figures; it only formats them.
 */

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));
const list = vi.fn<() => Promise<GoalsView | null>>();
vi.mock('@/lib/server/queries/goals', () => ({
  listGoals: () => list(),
}));
// M6-F03: the contribution sheet offers the user's accounts.
const accounts = vi.fn(() => Promise.resolve([] as Account[]));
vi.mock('@/lib/server/queries/accounts', () => ({
  listAccounts: () => accounts(),
}));
// The page's adapters, so the server actions never load here.
vi.mock('@/app/(app)/goals/actions', () => ({
  contribute: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
}));

afterEach(cleanup);
beforeEach(() => {
  list.mockReset();
});

const TODAY = '2026-09-09';

function goal(overrides: Partial<Goal>): Goal {
  return {
    id: 'g-1',
    name: 'Goal',
    targetAmountMinor: 10_000_000,
    currentAmountMinor: 0,
    currency: 'PHP',
    targetDate: null,
    monthlyTargetMinor: null,
    status: 'active',
    accountId: null,
    achievedAt: null,
    displayOrder: 0,
    createdAt: '2026-06-01T00:00:00Z',
    updatedAt: '2026-06-01T00:00:00Z',
    ...overrides,
  };
}

function item(
  g: Goal,
  contributions: ProjectionContribution[] = [],
): GoalListItem {
  return {
    goal: g,
    projection: projectGoal({ today: TODAY, goal: g, contributions }),
    contributionCount: contributions.length,
  };
}

const monthly = (id: string, month: string): ProjectionContribution => ({
  id,
  amountMinor: 600_000,
  currency: 'PHP',
  occurredOn: `2026-${month}-10`,
});

const japan = item(
  goal({
    id: 'g-japan',
    name: 'Japan Trip',
    targetAmountMinor: 12_000_000,
    currentAmountMinor: 4_200_000,
    targetDate: '2027-03-31',
  }),
  [monthly('a', '06'), monthly('b', '07'), monthly('c', '08')],
);
const fund = item(
  goal({ id: 'g-fund', name: 'Emergency Fund', displayOrder: 1 }),
);
const laptop = item(
  goal({
    id: 'g-laptop',
    name: 'Laptop',
    targetAmountMinor: 500_000,
    currentAmountMinor: 500_000,
    status: 'achieved',
    achievedAt: '2026-08-20T00:00:00Z',
  }),
  [
    {
      id: 'l',
      amountMinor: 500_000,
      currency: 'PHP',
      occurredOn: '2026-08-20',
    },
  ],
);

async function renderPage(view: Omit<GoalsView, 'timeZone'> | null) {
  list.mockResolvedValue(view && { ...view, timeZone: 'Asia/Manila' });
  render(await GoalsPage());
}

function card(name: string) {
  return screen.getByRole('listitem', { name });
}

describe('the goals page', () => {
  it('shows spec §13’s saved / target figures and the percent in numbers', async () => {
    await renderPage({ today: TODAY, currency: 'PHP', items: [japan, fund] });
    const c = within(card('Japan Trip'));
    expect(c.getByTestId('goal-figures').textContent).toBe(
      '₱42,000.00 / ₱120,000.00',
    );
    expect(c.getByTestId('goal-percent').textContent).toBe('35% saved');
    expect(c.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('35');
  });

  it('puts the target date beside the projected one, and says when behind', async () => {
    await renderPage({ today: TODAY, currency: 'PHP', items: [japan] });
    const c = within(card('Japan Trip'));
    expect(c.getByTestId('goal-target-date').textContent).toBe(
      'Wed, Mar 31, 2027',
    );
    // ₱78,000 left at ₱6,000/month: 13 months, October 2027 — behind March.
    expect(c.getByTestId('goal-projected').textContent).toBe(
      'October 2027 (behind the target date)',
    );
    expect(c.getByTestId('goal-projection').textContent).toBe(
      'Projected October 2027 at ₱6,000.00/month, later than your target date.',
    );
    expect(c.getByTestId('goal-required').textContent).toBe(
      '₱11,142.86 a month to reach it by Wed, Mar 31, 2027',
    );
  });

  it('gives "at this rate, never" its own words, never a date', async () => {
    await renderPage({ today: TODAY, currency: 'PHP', items: [fund] });
    const c = within(card('Emergency Fund'));
    expect(c.getByTestId('goal-projected').textContent).toBe('Not yet');
    expect(c.getByTestId('goal-projection').textContent).toMatch(
      /^Not moving right now\./,
    );
    expect(c.getByTestId('goal-target-date').textContent).toBe('No deadline');
    expect(c.queryByTestId('goal-required')).toBeNull();
  });

  it('folds reached goals away under their own heading', async () => {
    await renderPage({
      today: TODAY,
      currency: 'PHP',
      items: [japan, fund, laptop],
    });
    const inProgress = screen.getByRole('list', { name: 'In progress' });
    expect(
      within(inProgress)
        .getAllByRole('listitem')
        .map((li) => li.getAttribute('aria-labelledby')),
    ).toEqual(['goal-g-japan', 'goal-g-fund']);
    const summary = screen.getByText('Reached (1)');
    const details = summary.closest('details');
    expect(details?.open).toBe(false);
    const c = within(card('Laptop'));
    expect(c.getByTestId('goal-status').textContent).toBe('Reached');
    expect(c.getByTestId('goal-projection').textContent).toBe(
      'Done! You hit ₱5,000.00. 🎉',
    );
  });

  it('opens the folded section a link points into', async () => {
    Element.prototype.scrollIntoView = vi.fn();
    window.location.hash = '#goal-g-laptop';
    await renderPage({
      today: TODAY,
      currency: 'PHP',
      items: [japan, fund, laptop],
    });
    const details = screen.getByText('Reached (1)').closest('details');
    window.location.hash = '';
    expect(details?.open).toBe(true);
  });

  it('invites the first goal when there are none', async () => {
    await renderPage({ today: TODAY, currency: 'PHP', items: [] });
    expect(screen.getByRole('heading', { name: 'No goals yet' })).toBeTruthy();
    expect(screen.queryByRole('list')).toBeNull();
  });

  it('offers Add in the header, and Edit and Delete on every card (M6-F02)', async () => {
    await renderPage({
      today: TODAY,
      currency: 'PHP',
      items: [japan, fund, laptop],
    });
    expect(screen.getByRole('button', { name: 'Add goal' })).toBeTruthy();
    for (const name of ['Japan Trip', 'Emergency Fund', 'Laptop']) {
      expect(screen.getByRole('button', { name: `Edit ${name}` })).toBeTruthy();
      expect(
        screen.getByRole('button', { name: `Delete ${name}` }),
      ).toBeTruthy();
    }
  });

  it('offers Add on an empty page too', async () => {
    await renderPage({ today: TODAY, currency: 'PHP', items: [] });
    expect(screen.getByRole('button', { name: 'Add goal' })).toBeTruthy();
  });

  it('offers Add money on every goal still taking money, not on an archived one (M6-F03)', async () => {
    await renderPage({
      today: TODAY,
      currency: 'PHP',
      items: [
        japan,
        laptop,
        { ...fund, goal: { ...fund.goal, status: 'archived' } },
      ],
    });
    expect(
      screen.getByRole('button', { name: 'Add money to Japan Trip' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Add money to Laptop' }),
    ).toBeTruthy();
    expect(
      screen.queryByRole('button', { name: 'Add money to Emergency Fund' }),
    ).toBeNull();
  });

  it('signs out without a session or profile', async () => {
    await expect(renderPage(null)).rejects.toThrow('redirect /auth/signout');
  });
});
