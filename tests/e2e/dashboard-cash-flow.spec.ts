import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

import { signInWithClient } from './session';

/**
 * M4-F02: the cash-flow chart against the real stack — one labelled image,
 * its numbers in a table behind "View as table", a range selector that
 * lives in the URL, and axe-clean with the chart drawn, in both themes and
 * at 360px.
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
  const account = await client
    .from('accounts')
    .insert({ user_id: userId, name: 'Wallet', type: 'cash', currency: 'PHP' })
    .select('id')
    .single();
  if (account.error) throw new Error(account.error.message);
  const base = {
    user_id: userId,
    account_id: account.data.id,
    currency: 'PHP',
    occurred_on: manilaToday(),
  };
  const rows = await client.from('transactions').insert([
    { ...base, type: 'income' as const, amount_minor: 4_700_000 },
    { ...base, type: 'expense' as const, amount_minor: 25_050 },
  ]);
  if (rows.error) throw new Error(rows.error.message);
}

const cashFlow = (page: Page) =>
  page.getByRole('region', { name: 'Cash flow', exact: true });
const chart = (page: Page) => page.getByRole('img', { name: /^Cash flow,/ });

async function signedInWithData(
  page: Page,
  context: Parameters<typeof signInWithClient>[0],
  baseURL: string | undefined,
) {
  const { client, userId } = await signInWithClient(
    context,
    baseURL ?? 'http://localhost:3000',
  );
  await seed(client, userId);
  await page.goto('/dashboard');
}

test.describe('dashboard cash-flow chart', () => {
  test('draws a labelled chart whose numbers are a table', async ({
    page,
    context,
    baseURL,
  }) => {
    await signedInWithData(page, context, baseURL);
    await expect(chart(page)).toHaveAttribute(
      'aria-label',
      'Cash flow, this month: income ₱47,000.00, expenses ₱250.50',
    );
    // Recharts drew bars: the chart is not an empty frame.
    await expect(
      chart(page).locator('.recharts-bar-rectangle').first(),
    ).toBeVisible();

    const table = cashFlow(page).getByRole('table');
    await expect(table).not.toBeInViewport();
    await cashFlow(page).getByRole('button', { name: 'View as table' }).click();
    await expect(table).toBeVisible();
    await expect(table.getByRole('row', { name: /^Total/ })).toHaveText(
      /Total\s*₱47,000\.00\s*₱250\.50\s*₱46,749\.50/,
    );
    await expectNoAxeViolations(page);
  });

  test('changes range through the URL', async ({ page, context, baseURL }) => {
    await signedInWithData(page, context, baseURL);
    const nav = page.getByRole('navigation', { name: 'Cash flow range' });
    await nav.getByRole('link', { name: 'Last 3 months' }).click();
    await expect(page).toHaveURL(/\/dashboard\?range=last-3-months$/);
    await expect(chart(page)).toHaveAttribute(
      'aria-label',
      'Cash flow, last 3 months: income ₱47,000.00, expenses ₱250.50',
    );
    await expect(
      nav.getByRole('link', { name: 'Last 3 months' }),
    ).toHaveAttribute('aria-current', 'true');
    await page.reload();
    await expect(chart(page)).toHaveAttribute('aria-label', /last 3 months/);
  });

  test('is axe-clean with the chart drawn in the dark theme', async ({
    page,
    context,
    baseURL,
  }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await signedInWithData(page, context, baseURL);
    await expect(
      chart(page).locator('.recharts-bar-rectangle').first(),
    ).toBeVisible();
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
      await signedInWithData(page, context, baseURL);
      await expect(chart(page)).toBeVisible();
      await cashFlow(page)
        .getByRole('button', { name: 'View as table' })
        .click();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
      await expectNoAxeViolations(page);
    });
  });
});
