import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

import { DEMO_BUDGETS } from '../../scripts/seed-demo/generate.mjs';

import { expectedFigures, peso, signInAsDemo } from './demo';

/**
 * M5-F01, spec §31 Q7 ("Am I staying within my budget?"), against the demo
 * seed: each budget row shows the exact spend worked out independently in
 * demo.ts against its limit, Housing over budget with a negative remaining
 * and the status in words; spending without a budget is listed; last month
 * is read-only; the page is axe-clean and fits 360px in both themes.
 * Read-only: the demo user is shared, so nothing here writes.
 */

const expected = expectedFigures();
const plain = (text: string | null) => (text ?? '').replace(/[  ]/g, ' ');
const limits = new Map(DEMO_BUDGETS.map((b) => [b.category[0], b.amountMinor]));

async function expectNoAxeViolations(page: Page) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

const row = (page: Page, name: string) =>
  page.getByRole('listitem', { name, exact: true });

test.describe('budget page on the demo seed', () => {
  test.beforeEach(async ({ context, baseURL }) => {
    await signInAsDemo(context, baseURL);
  });

  test('shows each budget as spent / limit, with the true remaining', async ({
    page,
  }) => {
    await page.goto('/budget');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Budget');
    for (const [name, limit] of limits) {
      const spent = expected.byCategory.get(name) ?? 0;
      const item = row(page, name);
      expect(
        plain(await item.getByTestId('budget-figures').textContent()),
      ).toBe(`${peso(spent)} / ${peso(limit)}`);
      expect(
        plain(await item.getByTestId('budget-remaining').textContent()),
      ).toBe(`${peso(limit - spent)} left`);
      if (spent > limit) await expect(item).toContainText('Over budget');
    }
  });

  test('Housing is over budget: the bar is full, the figures are not capped', async ({
    page,
  }) => {
    const spent = expected.byCategory.get('Housing') ?? 0;
    const limit = limits.get('Housing') ?? 0;
    // The seed makes Housing always over (M5-B01); if it is not, the seed changed.
    expect(spent).toBeGreaterThan(limit);
    await page.goto('/budget');
    const housing = row(page, 'Housing');
    await expect(housing).toContainText('Over budget');
    await expect(housing.getByRole('progressbar')).toHaveAttribute(
      'aria-valuenow',
      '100',
    );
    expect(
      plain(await housing.getByTestId('budget-remaining').textContent()),
    ).toMatch(/^-₱/);
  });

  test('lists spending that has no budget', async ({ page }) => {
    const unbudgeted = [...expected.byCategory.keys()].filter(
      (name) => !limits.has(name) && name !== 'Uncategorised',
    );
    test.skip(unbudgeted.length === 0, 'no unbudgeted spend this month yet');
    await page.goto('/budget');
    const section = page.getByRole('region', {
      name: 'Spending without a budget',
    });
    for (const name of unbudgeted) await expect(section).toContainText(name);
  });

  test('last month is read-only, and next month takes budgets', async ({
    page,
  }) => {
    await page.goto('/budget');
    const nav = page.getByRole('navigation', { name: 'Budget month' });
    await nav.getByRole('link', { name: 'Previous month' }).click();
    await expect(page).toHaveURL(/\/budget\?period=\d{4}-\d{2}$/);
    await expect(
      page.getByText(/is over, so its budgets are read-only/),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: "Copy last month's budgets" }),
    ).toHaveCount(0);

    await page.goto('/budget');
    await nav.getByRole('link', { name: 'Next month' }).click();
    await expect(
      page.getByRole('button', { name: "Copy last month's budgets" }),
    ).toBeVisible();
    await expect(
      page
        .getByRole('navigation', { name: 'Budget month' })
        .getByRole('link', { name: 'Next month' }),
    ).toHaveCount(0);
  });

  test.describe('at 360px', () => {
    test.use({ viewport: { width: 360, height: 740 } });

    test('fits without horizontal scroll and is axe-clean, in both themes', async ({
      page,
    }) => {
      await page.goto('/budget');
      await expect(row(page, 'Housing')).toBeVisible();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
      await expectNoAxeViolations(page);

      await page.emulateMedia({ colorScheme: 'dark' });
      await page.reload();
      await expect(page.locator('html')).toHaveClass(/dark/);
      await expect(row(page, 'Housing')).toBeVisible();
      await expectNoAxeViolations(page);
    });
  });
});
