import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

import { signInWithClient } from './session';

/**
 * M3-F03: search and filters against the real stack. Filtering runs on the
 * server, so each assertion is about the rows the server sent for the URL.
 */

const BASE = 'http://localhost:3000';

async function seed(
  client: Awaited<ReturnType<typeof signInWithClient>>['client'],
  userId: string,
) {
  const accounts = await client
    .from('accounts')
    .insert([
      { user_id: userId, name: 'Wallet', type: 'cash', currency: 'PHP' },
      { user_id: userId, name: 'Bank', type: 'bank', currency: 'PHP' },
    ])
    .select('id, name');
  if (accounts.error) throw new Error(accounts.error.message);
  const wallet = accounts.data.find((a) => a.name === 'Wallet')!.id;
  const bank = accounts.data.find((a) => a.name === 'Bank')!.id;
  const food = await client
    .from('categories')
    .select('id')
    .eq('name', 'Food')
    .single<{ id: string }>();
  if (food.error) throw new Error(food.error.message);
  const base = { user_id: userId, currency: 'PHP', occurred_on: '2026-01-15' };
  const rows = await client.from('transactions').insert([
    {
      ...base,
      account_id: bank,
      type: 'income' as const,
      amount_minor: 4_700_000,
      description: 'Salary',
    },
    {
      ...base,
      account_id: wallet,
      category_id: food.data.id,
      type: 'expense' as const,
      amount_minor: 25_050,
      description: 'Lunch 50% off',
    },
    {
      ...base,
      account_id: wallet,
      type: 'expense' as const,
      amount_minor: 1_500_000,
      occurred_on: '2025-06-01',
      description: 'Rent',
    },
  ]);
  if (rows.error) throw new Error(rows.error.message);
  return { food: food.data.id };
}

test.describe('transaction filters', () => {
  test('search, filter, Back, reload, and Clear all', async ({
    page,
    context,
    baseURL,
  }) => {
    const { client, userId } = await signInWithClient(context, baseURL ?? BASE);
    const { food } = await seed(client, userId);
    await page.goto('/transactions');
    const main = page.getByRole('main');
    const rows = main.locator('section ul > li');
    await expect(rows).toHaveCount(3);

    // A literal % in the search, not a wildcard.
    await main.getByRole('searchbox').fill('50%');
    await expect(page).toHaveURL(/\?q=50%25$/);
    await expect(rows).toHaveCount(1);
    await expect(main.getByText('Lunch 50% off')).toBeVisible();

    // Back undoes the search.
    await page.goBack();
    await expect(page).toHaveURL(/\/transactions$/);
    await expect(rows).toHaveCount(3);
    await expect(main.getByRole('searchbox')).toHaveValue('');

    await main.getByRole('button', { name: /filters/i }).click();
    await page.getByLabel('Category').selectOption(food);
    await expect(page).toHaveURL(new RegExp(`\\?category=${food}$`));
    await expect(rows).toHaveCount(1);
    await page.keyboard.press('Escape');

    // The view is the URL: a reload keeps it.
    await page.reload();
    await expect(rows).toHaveCount(1);
    await expect(
      main.getByRole('button', { name: 'Remove filter: Food' }),
    ).toBeVisible();

    await main.getByRole('button', { name: 'Clear all' }).click();
    await expect(page).toHaveURL(/\/transactions$/);
    await expect(rows).toHaveCount(3);
  });

  test('a custom date can be typed, one key at a time', async ({
    page,
    context,
    baseURL,
  }) => {
    const { client, userId } = await signInWithClient(context, baseURL ?? BASE);
    await seed(client, userId);
    await page.goto('/transactions');
    const main = page.getByRole('main');
    await main.getByRole('button', { name: /filters/i }).click();
    await page.getByLabel('Date', { exact: true }).selectOption('custom');
    const from = page.getByLabel('From', { exact: true });
    // Focus, not a click: a click can land on the day or year segment.
    await from.focus();
    await from.pressSequentially('01012026', { delay: 60 });
    await expect(from).toHaveValue('2026-01-01');
    await expect(page).toHaveURL(/from=2026-01-01/);
    await expect(main.locator('section ul > li')).toHaveCount(2);
  });

  test('an account page lists that account’s transactions', async ({
    page,
    context,
    baseURL,
  }) => {
    const { client, userId } = await signInWithClient(context, baseURL ?? BASE);
    await seed(client, userId);
    const wallet = await client
      .from('accounts')
      .select('id')
      .eq('name', 'Wallet')
      .single<{ id: string }>();
    if (wallet.error) throw new Error(wallet.error.message);
    await page.goto(`/accounts/${wallet.data.id}`);
    const main = page.getByRole('main');
    await expect(main.getByText('Lunch 50% off')).toBeVisible();
    await expect(main.getByText('Rent', { exact: true })).toBeVisible();
    await expect(main.getByText('Salary')).toHaveCount(0);
    await expect(main.getByText('No transactions yet')).toHaveCount(0);
  });

  test('a hand-edited URL falls back instead of failing', async ({
    page,
    context,
    baseURL,
  }) => {
    const { client, userId } = await signInWithClient(context, baseURL ?? BASE);
    await seed(client, userId);
    const response = await page.goto(
      '/transactions?type=nonsense&account=nope&from=2026-02-30',
    );
    expect(response?.status()).toBe(200);
    await expect(page.getByRole('main').locator('section ul > li')).toHaveCount(
      3,
    );
  });

  test('a custom range and a type, combined', async ({
    page,
    context,
    baseURL,
  }) => {
    const { client, userId } = await signInWithClient(context, baseURL ?? BASE);
    await seed(client, userId);
    await page.goto(
      '/transactions?type=expense&range=custom&from=2026-01-01&to=2026-01-31',
    );
    const main = page.getByRole('main');
    await expect(main.locator('section ul > li')).toHaveCount(1);
    await expect(main.getByText('Lunch 50% off')).toBeVisible();

    await page.goto('/transactions?type=transfer');
    await expect(
      main.getByRole('heading', { name: 'No matches' }),
    ).toBeVisible();
  });

  test('is axe-clean with the popover open at 360px', async ({
    page,
    context,
    baseURL,
  }) => {
    const { client, userId } = await signInWithClient(context, baseURL ?? BASE);
    await seed(client, userId);
    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto('/transactions?range=this-year');
    await page
      .getByRole('main')
      .getByRole('button', { name: /filters/i })
      .click();
    await expect(page.getByLabel('Type')).toBeVisible();
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
    const width = await page.evaluate(
      () => document.documentElement.scrollWidth,
    );
    expect(width).toBeLessThanOrEqual(360);
  });
});
