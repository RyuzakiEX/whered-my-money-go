// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { BudgetHealthWidget } from '@/components/dashboard/budget-health';
import type { BudgetAlert } from '@/lib/core/budgets/alerts';

/**
 * M5-F03: the dashboard's budget-health widget. Quiet when there is no news,
 * a prompt when there are no budgets, and for each budget needing attention
 * spec §32's voice per band: at-risk warns, exceeded is factual and never
 * scolding. Every item links to the budget page.
 */

afterEach(cleanup);

const plain = (text: string | null) => (text ?? '').replace(/[  ]/g, ' ');

const alert = (overrides: Partial<BudgetAlert>): BudgetAlert => ({
  budgetId: 'b-1',
  categoryId: 'c-1',
  categoryName: 'Shopping',
  status: 'exceeded',
  spentMinor: 540_000,
  budgetMinor: 500_000,
  overMinor: 40_000,
  ...overrides,
});

const region = () => screen.getByRole('region', { name: 'Budget health' });

describe('BudgetHealthWidget', () => {
  it('says exceeded plainly, with the facts and no scolding', () => {
    render(
      <BudgetHealthWidget
        currency="PHP"
        health={{ kind: 'budgets', alerts: [alert({})] }}
      />,
    );
    const text = plain(region().textContent);
    expect(text).toContain('Over budget');
    expect(text).toContain('You spent ₱5,400.00 on Shopping. We won’t judge.');
    expect(text).toContain('₱400.00 over the ₱5,000.00 limit');
  });

  it("uses the spec's own at-risk line", () => {
    render(
      <BudgetHealthWidget
        currency="PHP"
        health={{
          kind: 'budgets',
          alerts: [
            alert({
              categoryName: 'Food',
              status: 'at_risk',
              spentMinor: 920_000,
              budgetMinor: 1_000_000,
              overMinor: 0,
            }),
          ],
        }}
      />,
    );
    const text = plain(region().textContent);
    expect(text).toContain('Getting close');
    expect(text).toContain('Hala. You’re getting close to your Food budget.');
    expect(text).toContain('₱9,200.00 of ₱10,000.00 spent');
  });

  it('lists them in the order given, each with a named link to the budget page', () => {
    render(
      <BudgetHealthWidget
        currency="PHP"
        health={{
          kind: 'budgets',
          alerts: [
            alert({ budgetId: 'b-1', categoryName: 'Shopping' }),
            alert({ budgetId: 'b-2', categoryName: 'Food', status: 'at_risk' }),
          ],
        }}
      />,
    );
    const items = within(region()).getAllByRole('listitem');
    expect(items[0]?.textContent).toContain('Shopping');
    expect(items[1]?.textContent).toContain('Food');
    // A short name that says where it goes, not three lines run together.
    for (const name of ['Shopping', 'Food']) {
      expect(
        within(region())
          .getByRole('link', { name: `See the ${name} budget` })
          .getAttribute('href'),
      ).toBe('/budget');
    }
  });

  it('is one quiet line when every budget is on track', () => {
    render(
      <BudgetHealthWidget
        currency="PHP"
        health={{ kind: 'budgets', alerts: [] }}
      />,
    );
    expect(within(region()).getByText('All budgets on track.')).toBeTruthy();
    expect(within(region()).queryByRole('list')).toBeNull();
  });

  it('prompts to create a budget when there is none', () => {
    render(<BudgetHealthWidget currency="PHP" health={{ kind: 'none' }} />);
    expect(
      within(region())
        .getByRole('link', { name: 'Set up a budget' })
        .getAttribute('href'),
    ).toBe('/budget');
  });

  it('says budgets in another currency are there, not that there are none', () => {
    render(
      <BudgetHealthWidget currency="USD" health={{ kind: 'other_currency' }} />,
    );
    expect(region().textContent).toMatch(/set in another currency/);
    expect(region().textContent).not.toMatch(/No budgets/);
  });

  it('says it did not load, and still offers the budget page', () => {
    render(<BudgetHealthWidget currency="PHP" health={{ kind: 'error' }} />);
    expect(region().textContent).toMatch(/didn’t load/);
    expect(
      within(region()).getByRole('link', { name: 'See your budgets' }),
    ).toBeTruthy();
  });

  it('shows no figures when spending is in another currency', () => {
    render(
      <BudgetHealthWidget currency="PHP" health={{ kind: 'unavailable' }} />,
    );
    expect(region().textContent).toMatch(/unavailable/);
    expect(within(region()).queryByRole('list')).toBeNull();
  });
});
