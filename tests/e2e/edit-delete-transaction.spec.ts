import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

import { animationsDone } from './animations';
import { signInWithClient } from './session';

/**
 * M3-F04: edit and delete against the real stack. Rows are seeded as the
 * user through RLS; every change goes through the UI.
 */

const BASE = 'http://localhost:3000';
type Client = Awaited<ReturnType<typeof signInWithClient>>['client'];

async function seed(client: Client, userId: string) {
  const accounts = await client
    .from('accounts')
    .insert([
      {
        user_id: userId,
        name: 'Wallet',
        type: 'cash',
        currency: 'PHP',
        opening_balance_minor: 1_000_000,
      },
      // Every row names every column: a multi-row insert sends null for a
      // key one row leaves out.
      {
        user_id: userId,
        name: 'Bank',
        type: 'bank',
        currency: 'PHP',
        opening_balance_minor: 0,
      },
    ])
    .select('id, name');
  if (accounts.error) throw new Error(accounts.error.message);
  const wallet = accounts.data.find((a) => a.name === 'Wallet')!.id;
  const bank = accounts.data.find((a) => a.name === 'Bank')!.id;
  const base = { user_id: userId, currency: 'PHP', occurred_on: '2026-01-15' };
  const lunch = await client
    .from('transactions')
    .insert({
      ...base,
      account_id: wallet,
      type: 'expense' as const,
      amount_minor: 25_000,
      description: 'Lunch',
    })
    .select('id')
    .single<{ id: string }>();
  if (lunch.error) throw new Error(lunch.error.message);
  return { wallet, bank, lunch: lunch.data.id };
}

async function openRowMenu(page: Page, title: string) {
  await page
    .getByRole('main')
    .getByRole('button', { name: `Actions for ${title}` })
    .click();
}

/** The Wallet card shows exactly this balance on the Accounts page. */
async function expectWalletBalance(page: Page, amount: string) {
  await page.goto('/accounts');
  await expect(
    page.getByRole('main').getByText(`Balance: ${amount}`, { exact: true }),
  ).toBeVisible();
}

test.describe('edit and delete a transaction', () => {
  test('edit the amount: the list and the balance follow', async ({
    page,
    context,
    baseURL,
  }) => {
    const { client, userId } = await signInWithClient(context, baseURL ?? BASE);
    await seed(client, userId);
    await expectWalletBalance(page, '₱9,750.00');

    await page.goto('/transactions');
    await openRowMenu(page, 'Lunch');
    await page.getByRole('menuitem', { name: 'Edit' }).click();
    const sheet = page.getByRole('dialog', { name: 'Edit transaction' });
    await expect(sheet.getByLabel('Amount')).toHaveValue('250.00');
    await sheet.getByLabel('Amount').fill('300');
    await sheet.getByRole('button', { name: 'Save changes' }).click();
    await expect(sheet).toBeHidden();
    await expect(page.getByText('Transaction updated.')).toBeVisible();
    await expect(page.getByRole('main').getByText('−₱300.00')).toBeVisible();

    await expectWalletBalance(page, '₱9,700.00');
  });

  test('a failed edit keeps the input', async ({ page, context, baseURL }) => {
    const { client, userId } = await signInWithClient(context, baseURL ?? BASE);
    const { wallet } = await seed(client, userId);
    await page.goto('/transactions');
    await openRowMenu(page, 'Lunch');
    await page.getByRole('menuitem', { name: 'Edit' }).click();
    const sheet = page.getByRole('dialog', { name: 'Edit transaction' });
    await sheet.getByLabel(/note/i).fill('Team lunch');
    // Archived in another tab while the sheet is open.
    const archived = await client
      .from('accounts')
      .update({ archived_at: new Date().toISOString() })
      .eq('id', wallet);
    if (archived.error) throw new Error(archived.error.message);
    await sheet.getByRole('button', { name: 'Save changes' }).click();
    await expect(sheet.getByRole('alert')).toBeVisible();
    await expect(sheet.getByLabel(/note/i)).toHaveValue('Team lunch');
  });

  test('delete, then undo from the toast', async ({
    page,
    context,
    baseURL,
  }) => {
    const { client, userId } = await signInWithClient(context, baseURL ?? BASE);
    await seed(client, userId);
    await page.goto('/transactions');
    await openRowMenu(page, 'Lunch');
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    const confirm = page.getByRole('alertdialog', {
      name: 'Delete “Lunch”, ₱250.00?',
    });
    await expect(confirm).toBeVisible();
    await animationsDone(page);
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(
      violations.map(
        (v) =>
          `${v.id}: ${v.help} — ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`,
      ),
    ).toEqual([]);
    await confirm.getByRole('button', { name: 'Delete' }).click();

    await expect(page.getByText('Transaction deleted.')).toBeVisible();
    await expect(
      page.getByRole('main').getByRole('heading', { name: 'Nothing here yet' }),
    ).toBeVisible();

    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(page.getByText('Restored.')).toBeVisible();
    await expect(page.getByRole('main').getByText('Lunch')).toBeVisible();
    const rows = await client
      .from('transactions')
      .select('amount_minor, description');
    expect(rows.data).toEqual([{ amount_minor: 25_000, description: 'Lunch' }]);
  });

  test('deleting one leg of a transfer removes both, by keyboard', async ({
    page,
    context,
    baseURL,
  }) => {
    const { client, userId } = await signInWithClient(context, baseURL ?? BASE);
    await seed(client, userId);
    await page.goto('/transactions');
    // Record the transfer through the sheet, then filter to one account so
    // only one leg is visible.
    await page
      .getByRole('button', { name: 'Add Transaction' })
      .filter({ visible: true })
      .first()
      .click();
    const sheet = page.getByRole('dialog', { name: 'Add a transaction' });
    await sheet.locator('label', { hasText: 'Transfer' }).click();
    await sheet.getByLabel('Amount').fill('500');
    await sheet.getByLabel('From').selectOption({ label: 'Bank (PHP)' });
    await sheet.getByLabel('To').selectOption({ label: 'Wallet (PHP)' });
    await sheet.getByLabel(/note/i).fill('Top-up');
    await sheet.getByRole('button', { name: 'Record transfer' }).click();
    await expect(page.getByText('Transfer recorded.')).toBeVisible();
    await expect(page.getByRole('main').getByText('Top-up')).toHaveCount(2);

    const menu = page
      .getByRole('main')
      .getByRole('button', { name: 'Actions for Top-up' })
      .first();
    await menu.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('menuitem', { name: /^Edit/ })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    await page.getByRole('menuitem', { name: 'Delete transfer' }).focus();
    await page.keyboard.press('Enter');
    const confirm = page.getByRole('alertdialog');
    await expect(confirm.getByText(/both entries/).first()).toBeVisible();
    await confirm.getByRole('button', { name: 'Delete both entries' }).click();
    await expect(page.getByText('Transfer deleted.')).toBeVisible();
    await expect(page.getByRole('main').getByText('Top-up')).toHaveCount(0);
    const { count } = await client
      .from('transactions')
      .select('id', { count: 'exact', head: true })
      .eq('type', 'transfer');
    expect(count).toBe(0);
  });
});
