import { expect, test, type Page } from '@playwright/test';

import { expectedFigures, peso, signInAsDemo } from './demo';

/**
 * M4-B05, spec §31 Q2 and Q3: against the deterministic demo seed, every
 * metric tile shows the exact figure worked out independently in demo.ts;
 * the balance tile agrees with the Accounts page; the seed's transfers and
 * scheduled rows change nothing.
 */

const expected = expectedFigures();
const plain = (text: string | null) => (text ?? '').replace(/[  ]/g, ' ');

async function figure(page: Page, id: string) {
  return plain(await page.getByTestId(`${id}-figure`).textContent());
}

function deltaWords(current: number, prior: number): string {
  const delta = current - prior;
  if (delta === 0) return 'No change from last month';
  return `${delta > 0 ? 'Up' : 'Down'} ${peso(Math.abs(delta))} from last month`;
}

test.describe('dashboard metrics on the demo seed', () => {
  test.beforeEach(async ({ page, context, baseURL }) => {
    await signInAsDemo(context, baseURL);
    await page.goto('/dashboard');
  });

  test('shows the exact monthly figures and their deltas', async ({ page }) => {
    expect(await figure(page, 'income')).toBe(peso(expected.incomeMinor));
    expect(await figure(page, 'expenses')).toBe(peso(expected.expensesMinor));
    expect(await figure(page, 'savings')).toBe(peso(expected.savingsMinor));

    const tile = (name: string) => page.getByRole('region', { name });
    await expect(tile('Monthly income')).toContainText(
      deltaWords(expected.incomeMinor, expected.prior.incomeMinor),
    );
    await expect(tile('Monthly expenses')).toContainText(
      deltaWords(expected.expensesMinor, expected.prior.expensesMinor),
    );
  });

  test('the balance tile equals the Accounts page total', async ({ page }) => {
    const balance = await figure(page, 'balance');
    await page.goto('/accounts');
    const total = plain(
      await page.getByTestId('spendable-total').textContent(),
    );
    expect(balance).toBe(total);
  });

  test('transfers are neither income nor spending', async ({ page }) => {
    // The seed moves money between its own accounts this month; were a leg
    // counted, the exact figures above could not match.
    expect(expected.transfersThisMonth).toBeGreaterThan(0);
    expect(await figure(page, 'income')).toBe(peso(expected.incomeMinor));
    expect(await figure(page, 'expenses')).toBe(peso(expected.expensesMinor));
  });

  test('scheduled transactions are not in this month', async ({ page }) => {
    expect(expected.scheduled.length).toBeGreaterThan(0);
    expect(await figure(page, 'expenses')).toBe(peso(expected.expensesMinor));
    const recent = page.getByRole('region', { name: 'Recent transactions' });
    for (const row of expected.scheduled) {
      if (row.description) {
        await expect(recent.getByText(row.description)).toHaveCount(0);
      }
    }
  });
});
