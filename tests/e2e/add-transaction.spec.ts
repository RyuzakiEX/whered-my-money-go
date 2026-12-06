import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

import { signInWithClient } from './session';

/**
 * M3-F01: the Add Transaction sheet against the real stack: opened from the
 * shell on any page, saved through the Server Action, and kept filled in
 * when the server refuses. Accounts are seeded as the user through RLS.
 */

const BASE = 'http://localhost:3000';

async function seedAccounts(
  client: Awaited<ReturnType<typeof signInWithClient>>['client'],
  userId: string,
) {
  const { data, error } = await client
    .from('accounts')
    .insert([
      { user_id: userId, name: 'Wallet', type: 'cash', currency: 'PHP' },
      { user_id: userId, name: 'Bank', type: 'bank', currency: 'PHP' },
    ])
    .select('id, name');
  if (error) throw new Error(error.message);
  return {
    wallet: data.find((a) => a.name === 'Wallet')!.id,
    bank: data.find((a) => a.name === 'Bank')!.id,
  };
}

async function openSheet(page: Page) {
  // Desktop shows the sidebar CTA; mobile the bottom bar's. One is visible.
  await page
    .getByRole('button', { name: 'Add Transaction' })
    .filter({ visible: true })
    .first()
    .click();
  return page.getByRole('dialog', { name: 'Add a transaction' });
}

test.describe('Add Transaction sheet', () => {
  test('records an expense from the dashboard and lists it', async ({
    page,
    context,
    baseURL,
  }) => {
    const { client, userId } = await signInWithClient(context, baseURL ?? BASE);
    await seedAccounts(client, userId);
    await page.goto('/dashboard');

    const sheet = await openSheet(page);
    await sheet.getByLabel('Amount').fill('1,234.56');
    await sheet.getByLabel('Account').selectOption({ label: 'Wallet (PHP)' });
    await sheet.getByLabel('Category').selectOption({ label: 'Food' });
    await sheet.getByLabel(/note/i).fill('Groceries');
    await sheet.getByRole('button', { name: 'Add transaction' }).click();

    await expect(sheet).toBeHidden();
    await expect(page.getByText('Transaction added.')).toBeVisible();

    // Stored as integer minor units, not as the string typed.
    const stored = await client
      .from('transactions')
      .select('amount_minor, type, description')
      .single();
    expect(stored.data).toEqual({
      amount_minor: 123_456,
      type: 'expense',
      description: 'Groceries',
    });

    await page.goto('/transactions');
    const main = page.getByRole('main');
    await expect(main.getByText('Groceries')).toBeVisible();
    await expect(main.getByText('−₱1,234.56')).toBeVisible();
  });

  test('records a transfer as one entry per account', async ({
    page,
    context,
    baseURL,
  }) => {
    const { client, userId } = await signInWithClient(context, baseURL ?? BASE);
    await seedAccounts(client, userId);
    await page.goto('/transactions');

    const sheet = await openSheet(page);
    // The visible segment, as a user clicks it; the radio itself is sr-only.
    await sheet.locator('label', { hasText: 'Transfer' }).click();
    await expect(sheet.getByRole('radio', { name: 'Transfer' })).toBeChecked();
    await sheet.getByLabel('Amount').fill('500');
    await sheet.getByLabel('From').selectOption({ label: 'Bank (PHP)' });
    await sheet.getByLabel('To').selectOption({ label: 'Wallet (PHP)' });
    await sheet.getByRole('button', { name: 'Record transfer' }).click();

    await expect(page.getByText('Transfer recorded.')).toBeVisible();
    await expect(page.getByRole('main').getByRole('listitem')).toHaveCount(2);
  });

  test('notes a future date as scheduled', async ({
    page,
    context,
    baseURL,
  }) => {
    const { client, userId } = await signInWithClient(context, baseURL ?? BASE);
    await seedAccounts(client, userId);
    await page.goto('/transactions');
    const sheet = await openSheet(page);
    await sheet.getByLabel('Date').fill('2099-01-01');
    await expect(sheet.getByText(/^Scheduled:/)).toBeVisible();
  });

  test('keeps the input when the server refuses', async ({
    page,
    context,
    baseURL,
  }) => {
    const { client, userId } = await signInWithClient(context, baseURL ?? BASE);
    const { wallet } = await seedAccounts(client, userId);
    await page.goto('/transactions');

    const sheet = await openSheet(page);
    await sheet.getByLabel('Amount').fill('75');
    await sheet.getByLabel('Account').selectOption({ label: 'Wallet (PHP)' });
    await sheet.getByLabel(/note/i).fill('Taxi');
    // The account is archived in another tab while the sheet is open.
    const archived = await client
      .from('accounts')
      .update({ archived_at: new Date().toISOString() })
      .eq('id', wallet);
    if (archived.error) throw new Error(archived.error.message);
    await sheet.getByRole('button', { name: 'Add transaction' }).click();

    await expect(sheet).toBeVisible();
    await expect(sheet.getByLabel('Amount')).toHaveValue('75');
    await expect(sheet.getByLabel(/note/i)).toHaveValue('Taxi');
    const count = await client
      .from('transactions')
      .select('id', { count: 'exact', head: true });
    expect(count.count).toBe(0);
  });

  test('is axe-clean open, and fits a 360px screen as a bottom sheet', async ({
    page,
    context,
    baseURL,
  }) => {
    const { client, userId } = await signInWithClient(context, baseURL ?? BASE);
    await seedAccounts(client, userId);
    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto('/transactions');
    const sheet = await openSheet(page);
    await expect(sheet.getByLabel('Amount')).toBeVisible();
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
    const box = await sheet.boundingBox();
    expect(box && box.x + box.width).toBeLessThanOrEqual(360);

    // Escape closes it and returns focus to the button that opened it.
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
    await expect(
      page.getByRole('button', { name: 'Add Transaction' }).filter({
        visible: true,
      }),
    ).toBeFocused();
  });
});
