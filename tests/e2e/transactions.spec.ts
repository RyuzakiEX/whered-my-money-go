import { expect, test, type Page } from '@playwright/test';

import { signInWithClient } from './session';

/**
 * M3-B10: record and find, end to end through the UI — the M3 demo script.
 * Only the accounts are seeded (as the user, through RLS); every transaction
 * is recorded, filtered, edited and deleted through the app.
 *
 * This proves the path spec §31 Q2–Q4 stand on: what the user earned and
 * spent is recorded, signed, findable by category, and moves the balances.
 * The questions themselves are answered by M4's dashboard tiles and
 * breakdown (docs/product/success-criteria.md).
 */

const BASE = 'http://localhost:3000';
type Client = Awaited<ReturnType<typeof signInWithClient>>['client'];

async function seedAccounts(client: Client, userId: string) {
  const { error } = await client.from('accounts').insert([
    {
      user_id: userId,
      name: 'Bank',
      type: 'bank',
      currency: 'PHP',
      opening_balance_minor: 1_000_000,
    },
    {
      user_id: userId,
      name: 'Cash',
      type: 'cash',
      currency: 'PHP',
      opening_balance_minor: 500_000,
    },
  ]);
  if (error) throw new Error(error.message);
}

async function categoryId(client: Client, name: string, type: string) {
  const { data, error } = await client
    .from('categories')
    .select('id')
    .eq('name', name)
    .eq('type', type)
    .single<{ id: string }>();
  if (error) throw new Error(error.message);
  return data.id;
}

async function record(
  page: Page,
  entry:
    | {
        kind: 'Income' | 'Expense';
        amount: string;
        account: string;
        category: string;
        note: string;
      }
    | {
        kind: 'Transfer';
        amount: string;
        from: string;
        to: string;
        note: string;
      },
) {
  await page
    .getByRole('button', { name: 'Add Transaction' })
    .filter({ visible: true })
    .first()
    .click();
  const sheet = page.getByRole('dialog', { name: 'Add a transaction' });
  await sheet.locator('label', { hasText: entry.kind }).click();
  await sheet.getByLabel('Amount').fill(entry.amount);
  if (entry.kind === 'Transfer') {
    await sheet
      .getByLabel('From')
      .selectOption({ label: `${entry.from} (PHP)` });
    await sheet.getByLabel('To').selectOption({ label: `${entry.to} (PHP)` });
  } else {
    await sheet
      .getByLabel('Account')
      .selectOption({ label: `${entry.account} (PHP)` });
    await sheet.getByLabel('Category').selectOption({ label: entry.category });
  }
  await sheet.getByLabel(/note/i).fill(entry.note);
  await sheet
    .getByRole('button', {
      name: entry.kind === 'Transfer' ? 'Record transfer' : 'Add transaction',
    })
    .click();
  await expect(sheet).toBeHidden();
  await expect(
    page
      .getByText(
        entry.kind === 'Transfer' ? 'Transfer recorded.' : 'Transaction added.',
      )
      .last(),
  ).toBeVisible();
}

/** The Accounts page figures, each matched whole so `-₱…` cannot pass. */
async function expectBalances(
  page: Page,
  balances: { Bank: string; Cash: string; total: string },
) {
  await page.goto('/accounts');
  const main = page.getByRole('main');
  for (const name of ['Bank', 'Cash'] as const) {
    await expect(
      main
        .getByRole('article')
        .filter({ has: page.getByRole('link', { name, exact: true }) })
        .getByText(`Balance: ${balances[name]}`, { exact: true }),
    ).toBeVisible();
  }
  await expect(
    main
      .getByRole('region', { name: 'Spendable total' })
      .getByTestId('spendable-total'),
  ).toHaveText(balances.total);
}

test.describe('record and find (M3-B10)', () => {
  test('add, find by category, edit, and delete', async ({
    page,
    context,
    baseURL,
  }) => {
    const { client, userId } = await signInWithClient(context, baseURL ?? BASE);
    await seedAccounts(client, userId);
    const food = await categoryId(client, 'Food', 'expense');
    const main = page.getByRole('main');
    const rows = main.locator('section ul > li');

    await test.step('add an income and an expense from the dashboard', async () => {
      await page.goto('/dashboard');
      await record(page, {
        kind: 'Income',
        amount: '35,000',
        account: 'Bank',
        category: 'Salary',
        note: 'November pay',
      });
      await record(page, {
        kind: 'Expense',
        amount: '1,250',
        account: 'Cash',
        category: 'Food',
        note: 'Groceries',
      });
    });

    await test.step('both are listed, each with its sign', async () => {
      await page.goto('/transactions');
      await expect(rows).toHaveCount(2);
      await expect(
        rows.filter({ hasText: 'November pay' }).getByText('+₱35,000.00'),
      ).toBeVisible();
      await expect(
        rows.filter({ hasText: 'Groceries' }).getByText('−₱1,250.00'),
      ).toBeVisible();
    });

    await test.step('filter by the expense category: only it remains', async () => {
      await main.getByRole('button', { name: /filters/i }).click();
      await page.getByLabel('Category').selectOption(food);
      await expect(page).toHaveURL(
        new RegExp(`/transactions\\?category=${food}$`),
      );
      await expect(rows).toHaveCount(1);
      await expect(rows.first()).toContainText('Groceries');
      await page.keyboard.press('Escape');
    });

    await test.step('the filter lives in the URL: a reload keeps it', async () => {
      await page.reload();
      await expect(rows).toHaveCount(1);
      await expect(
        main.getByRole('button', { name: 'Remove filter: Food' }),
      ).toBeVisible();
    });

    await expectBalances(page, {
      Bank: '₱45,000.00',
      Cash: '₱3,750.00',
      total: '₱48,750.00',
    });

    await test.step('edit the expense: the list and the balance follow', async () => {
      await page.goto(`/transactions?category=${food}`);
      await main.getByRole('button', { name: 'Actions for Groceries' }).click();
      await page.getByRole('menuitem', { name: 'Edit' }).click();
      const sheet = page.getByRole('dialog', { name: 'Edit transaction' });
      await sheet.getByLabel('Amount').fill('1,500');
      await sheet.getByRole('button', { name: 'Save changes' }).click();
      await expect(sheet).toBeHidden();
      await expect(rows.first().getByText('−₱1,500.00')).toBeVisible();
      await expectBalances(page, {
        Bank: '₱45,000.00',
        Cash: '₱3,500.00',
        total: '₱48,500.00',
      });
    });

    await test.step('delete it: it is gone', async () => {
      await page.goto('/transactions');
      await main.getByRole('button', { name: 'Actions for Groceries' }).click();
      await page.getByRole('menuitem', { name: 'Delete' }).click();
      await page
        .getByRole('alertdialog')
        .getByRole('button', { name: 'Delete' })
        .click();
      await expect(page.getByText('Transaction deleted.')).toBeVisible();
      await expect(rows).toHaveCount(1);
      await expect(main.getByText('Groceries')).toHaveCount(0);
      await expectBalances(page, {
        Bank: '₱45,000.00',
        Cash: '₱5,000.00',
        total: '₱50,000.00',
      });
    });
  });

  test('a transfer is two legs and leaves the total unchanged', async ({
    page,
    context,
    baseURL,
  }) => {
    const { client, userId } = await signInWithClient(context, baseURL ?? BASE);
    await seedAccounts(client, userId);
    await expectBalances(page, {
      Bank: '₱10,000.00',
      Cash: '₱5,000.00',
      total: '₱15,000.00',
    });

    await page.goto('/transactions');
    await record(page, {
      kind: 'Transfer',
      amount: '5,000',
      from: 'Bank',
      to: 'Cash',
      note: 'Top-up',
    });
    const legs = page.getByRole('main').locator('section ul > li');
    await expect(legs).toHaveCount(2);
    // Out of Bank, into Cash: one leg each, signed by direction.
    await expect(legs.filter({ hasText: 'Bank' })).toContainText('−₱5,000.00');
    await expect(legs.filter({ hasText: 'Cash' })).toContainText('+₱5,000.00');

    // Both balances move; the total does not.
    await expectBalances(page, {
      Bank: '₱5,000.00',
      Cash: '₱10,000.00',
      total: '₱15,000.00',
    });
  });
});
