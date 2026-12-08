import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

import { signInWithClient } from './session';

/**
 * M4-F03: "Where did my money go?" against the real stack — a labelled
 * donut, a legend whose percentages come from the server, each category a
 * link to its filtered transactions, and axe-clean in both themes and at
 * 360px.
 */

function manilaToday(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

async function expectNoAxeViolations(page: Page) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

async function signedInWithSpending(
  page: Page,
  context: Parameters<typeof signInWithClient>[0],
  baseURL: string | undefined,
) {
  const { client, userId } = await signInWithClient(
    context,
    baseURL ?? 'http://localhost:3000',
  );
  const account = await client
    .from('accounts')
    .insert({ user_id: userId, name: 'Wallet', type: 'cash', currency: 'PHP' })
    .select('id')
    .single();
  if (account.error) throw new Error(account.error.message);
  const food = await client
    .from('categories')
    .select('id')
    .eq('name', 'Food')
    .single<{ id: string }>();
  if (food.error) throw new Error(food.error.message);
  const base = {
    user_id: userId,
    account_id: account.data.id,
    currency: 'PHP',
    occurred_on: manilaToday(),
    type: 'expense' as const,
  };
  const rows = await client.from('transactions').insert([
    { ...base, category_id: food.data.id, amount_minor: 30_000 },
    { ...base, amount_minor: 10_000, description: 'Mystery' },
  ]);
  if (rows.error) throw new Error(rows.error.message);
  await page.goto('/dashboard');
  return { food: food.data.id };
}

const donut = (page: Page) =>
  page.getByRole('img', { name: /^Spending by category,/ });

test.describe('dashboard spending breakdown', () => {
  test('labels the donut and links a category to its transactions', async ({
    page,
    context,
    baseURL,
  }) => {
    const { food } = await signedInWithSpending(page, context, baseURL);
    await expect(donut(page)).toHaveAttribute(
      'aria-label',
      'Spending by category, this month: ₱400.00 in total; the largest is Food, 75.00%',
    );
    await expect(donut(page).locator('.recharts-sector').first()).toBeVisible();

    const legend = page.getByRole('list', { name: 'Categories' });
    await expect(legend.getByText('Uncategorised')).toBeVisible();
    await expect(legend.getByRole('link')).toHaveCount(1);
    await expectNoAxeViolations(page);

    await legend.getByRole('link', { name: /Food/ }).click();
    await expect(page).toHaveURL(
      new RegExp(`/transactions\\?category=${food}&range=this-month$`),
    );
    await expect(page.getByText('Mystery')).toHaveCount(0);
  });

  test('is axe-clean in the dark theme', async ({ page, context, baseURL }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await signedInWithSpending(page, context, baseURL);
    await expect(donut(page).locator('.recharts-sector').first()).toBeVisible();
    await expect(page.locator('html')).toHaveClass(/dark/);
    await expectNoAxeViolations(page);
  });

  test.describe('at 360px', () => {
    test.use({ viewport: { width: 360, height: 740 } });

    test('fits without horizontal scroll', async ({
      page,
      context,
      baseURL,
    }) => {
      await signedInWithSpending(page, context, baseURL);
      await expect(donut(page)).toBeVisible();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
      await expectNoAxeViolations(page);
    });
  });
});
