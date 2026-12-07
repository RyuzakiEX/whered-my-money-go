import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

import { signInWithClient } from './session';

/**
 * M4-F01: the metric tiles against the real stack — the figures render, the
 * balance tile agrees with the Accounts page total, and the page is
 * axe-clean in both themes and fits 360px. The full dashboard story is
 * M4-B05's, against the shared demo seed.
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

async function seed(
  client: Awaited<ReturnType<typeof signInWithClient>>['client'],
  userId: string,
) {
  const accounts = await client
    .from('accounts')
    .insert({
      user_id: userId,
      name: 'Wallet',
      type: 'cash',
      currency: 'PHP',
      opening_balance_minor: 100_000,
    })
    .select('id')
    .single();
  if (accounts.error) throw new Error(accounts.error.message);
  const base = {
    user_id: userId,
    account_id: accounts.data.id,
    currency: 'PHP',
    occurred_on: manilaToday(),
  };
  const rows = await client.from('transactions').insert([
    {
      ...base,
      type: 'income' as const,
      amount_minor: 4_700_000,
      description: 'Salary',
    },
    {
      ...base,
      type: 'expense' as const,
      amount_minor: 25_050,
      description: 'Lunch',
    },
  ]);
  if (rows.error) throw new Error(rows.error.message);
}

const figure = (page: Page, id: string) => page.getByTestId(`${id}-figure`);

test.describe('dashboard metric tiles', () => {
  test('show the month’s figures, and the balance matches the Accounts total', async ({
    page,
    context,
    baseURL,
  }) => {
    const { client, userId } = await signInWithClient(
      context,
      baseURL ?? 'http://localhost:3000',
    );
    await seed(client, userId);

    await page.goto('/dashboard');
    await expect(figure(page, 'income')).toHaveText('₱47,000.00');
    await expect(figure(page, 'expenses')).toHaveText('₱250.50');
    await expect(figure(page, 'savings')).toHaveText('₱46,749.50');
    // ₱1,000.00 opening + ₱47,000.00 − ₱250.50.
    await expect(figure(page, 'balance')).toHaveText('₱47,749.50');
    await expectNoAxeViolations(page);

    await page.goto('/accounts');
    await expect(page.getByTestId('spendable-total')).toHaveText('₱47,749.50');
  });

  test('is axe-clean in the dark theme', async ({ page, context, baseURL }) => {
    const { client, userId } = await signInWithClient(
      context,
      baseURL ?? 'http://localhost:3000',
    );
    await seed(client, userId);
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto('/dashboard');
    await expect(figure(page, 'income')).toBeVisible();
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
      const { client, userId } = await signInWithClient(
        context,
        baseURL ?? 'http://localhost:3000',
      );
      await seed(client, userId);
      await page.goto('/dashboard');
      await expect(figure(page, 'balance')).toBeVisible();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
      await expectNoAxeViolations(page);
    });
  });
});
