import { expect, test, type Page } from '@playwright/test';

import { signInWithClient } from './session';

/**
 * M5-B07 — proves spec §31 Q7, "Am I staying within my budget?"
 * (docs/product/success-criteria.md #7), end to end on the real stack.
 *
 * A fresh user per test, not the demo seed: the demo user already has a Food
 * budget this month, and the demo specs share that user read-only. Expenses
 * go through the Add Transaction sheet, as a user records them, so "progress
 * updates immediately after a matching expense" is what is tested.
 */

const BASE = 'http://localhost:3000';
type Client = Awaited<ReturnType<typeof signInWithClient>>['client'];

/** The first of the month `back` months before this one, in Manila. */
function manilaMonth(back = 0): string {
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
  }).format(new Date());
  const index =
    Number(today.slice(0, 4)) * 12 + Number(today.slice(5, 7)) - 1 - back;
  const y = Math.floor(index / 12);
  const m = (index % 12) + 1;
  return `${String(y)}-${String(m).padStart(2, '0')}-01`;
}

async function categoryId(client: Client, userId: string, name: string) {
  const { data, error } = await client
    .from('categories')
    .select('id')
    .eq('user_id', userId)
    .eq('name', name)
    .single<{ id: string }>();
  if (error) throw new Error(error.message);
  return data.id;
}

async function addBudget(
  client: Client,
  userId: string,
  name: string,
  amountMinor: number,
  periodStart: string,
) {
  const { error } = await client.from('budgets').insert({
    user_id: userId,
    category_id: await categoryId(client, userId, name),
    amount_minor: amountMinor,
    currency: 'PHP',
    period_start: periodStart,
  });
  if (error) throw new Error(error.message);
}

/** Records a Food expense through the shell's Add Transaction sheet. */
async function addFoodExpense(page: Page, amount: string) {
  await page
    .getByRole('button', { name: 'Add Transaction' })
    .filter({ visible: true })
    .first()
    .click();
  const sheet = page.getByRole('dialog', { name: 'Add a transaction' });
  await sheet.getByLabel('Amount').fill(amount);
  await sheet.getByLabel('Account').selectOption({ label: 'Wallet (PHP)' });
  await sheet.getByLabel('Category').selectOption({ label: 'Food' });
  await sheet.getByRole('button', { name: 'Add transaction' }).click();
  await expect(sheet).toBeHidden();
}

test.describe('budget progress (M5-B07, spec §31 Q7)', () => {
  test('a Food budget moves from on track to getting close to over budget', async ({
    page,
    context,
    baseURL,
  }) => {
    const { client, userId } = await signInWithClient(context, baseURL ?? BASE);
    const { error } = await client.from('accounts').insert({
      user_id: userId,
      name: 'Wallet',
      type: 'cash',
      currency: 'PHP',
    });
    if (error) throw new Error(error.message);

    // Create the budget as a user does, through the dialog.
    await page.goto('/budget');
    await page.getByRole('button', { name: 'Add budget' }).click();
    const dialog = page.getByRole('dialog', { name: /^Add a budget for / });
    await dialog.getByLabel('Category').selectOption({ label: 'Food' });
    await dialog.getByLabel('Monthly limit').fill('10,000');
    await dialog.getByRole('button', { name: 'Add budget' }).click();
    await expect(dialog).toBeHidden();

    const row = page.getByRole('listitem', { name: 'Food', exact: true });
    const figures = row.getByTestId('budget-figures');
    const remaining = row.getByTestId('budget-remaining');
    await expect(figures).toHaveText('₱0.00 / ₱10,000.00');
    await expect(row.getByText('On track')).toBeVisible();

    // ₱9,200 of ₱10,000 is 92%: at risk from 90%.
    await addFoodExpense(page, '9,200');
    await expect(figures).toHaveText('₱9,200.00 / ₱10,000.00');
    await expect(row.getByText('Getting close')).toBeVisible();
    await expect(row.getByText('On track')).toHaveCount(0);

    // The dashboard's widget lists Food, in spec §32's voice.
    await page.goto('/dashboard');
    const widget = page.getByRole('region', { name: 'Budget health' });
    await expect(
      widget.getByText('Hala. You’re getting close to your Food budget.'),
    ).toBeVisible();
    await expect(
      widget.getByRole('link', { name: 'See the Food budget' }),
    ).toBeVisible();

    // A further ₱1,000 takes it over: the status TEXT changes, not only the
    // colour, and remaining shows the overspend as a negative.
    await page.goto('/budget');
    await addFoodExpense(page, '1,000');
    await expect(figures).toHaveText('₱10,200.00 / ₱10,000.00');
    await expect(row.getByText('Over budget')).toBeVisible();
    await expect(row.getByText('Getting close')).toHaveCount(0);
    await expect(remaining).toHaveText('-₱200.00 left');
    await expect(row.getByRole('progressbar')).toHaveAttribute(
      'aria-valuetext',
      '102% used',
    );
  });

  test('the picker offers expense categories only', async ({
    page,
    context,
    baseURL,
  }) => {
    const { client, userId } = await signInWithClient(context, baseURL ?? BASE);
    const { data, error } = await client
      .from('categories')
      .select('name, type')
      .eq('user_id', userId);
    if (error) throw new Error(error.message);
    const rows = data as { name: string; type: string }[];
    const names = (type: string): string[] =>
      rows.filter((c) => c.type === type).map((c) => c.name);
    // A name can exist as both an income and an expense category ("Other"),
    // so an income-only name is the one that must be missing.
    const incomeOnly = names('income').filter(
      (name) => !names('expense').includes(name),
    );

    await page.goto('/budget');
    await page.getByRole('button', { name: 'Add budget' }).click();
    const dialog = page.getByRole('dialog', { name: /^Add a budget for / });
    await expect(dialog).toBeVisible();
    const offered = await dialog
      .getByLabel('Category')
      .locator('option:not([disabled])')
      .allTextContents();

    expect(incomeOnly.length).toBeGreaterThan(0);
    expect(offered.filter((name) => incomeOnly.includes(name))).toEqual([]);
    // Same multiset: the shared "Other" is offered once, as the expense.
    expect([...offered].sort()).toEqual([...names('expense')].sort());
  });

  test('copying last month skips a category already budgeted', async ({
    page,
    context,
    baseURL,
  }) => {
    const { client, userId } = await signInWithClient(context, baseURL ?? BASE);
    await addBudget(client, userId, 'Food', 1_000_000, manilaMonth(1));
    await addBudget(client, userId, 'Transportation', 400_000, manilaMonth(1));
    // Food is already budgeted this month, at a different limit.
    await addBudget(client, userId, 'Food', 1_200_000, manilaMonth(0));

    await page.goto('/budget');
    await page
      .getByRole('button', { name: "Copy last month's budgets" })
      .click();
    await expect(
      page.getByText(/^Copied 1 budget from \w+\. Skipped 1 already set here/),
    ).toBeVisible();

    const figures = (name: string) =>
      page
        .getByRole('listitem', { name, exact: true })
        .getByTestId('budget-figures');
    // Copied with last month's limit; the existing Food budget is untouched.
    await expect(figures('Transportation')).toHaveText('₱0.00 / ₱4,000.00');
    await expect(figures('Food')).toHaveText('₱0.00 / ₱12,000.00');
  });
});
