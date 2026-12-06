import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';

import { signInWithClient } from './session';

/**
 * M3-F05: Settings > Categories against the real stack, where the category
 * actions (M3-B08) and the database's type lock enforce what the page shows.
 */

const BASE = 'http://localhost:3000';

async function expectNoAxeViolations(page: Page) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(
    violations.map(
      (v) =>
        `${v.id}: ${v.help} — ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`,
    ),
  ).toEqual([]);
}

/** The label drawn for a named colour or icon radio. */
function swatch(dialog: Locator, name: string) {
  return dialog
    .locator('label')
    .filter({ has: dialog.page().getByRole('radio', { name, exact: true }) });
}

test.describe('Settings > Categories', () => {
  test('lists the 16 starters by type, each Delete disabled with the reason', async ({
    page,
    context,
    baseURL,
  }) => {
    await signInWithClient(context, baseURL ?? BASE);
    await page.goto('/settings');
    await page.getByRole('link', { name: /Categories/ }).click();
    await expect(page).toHaveURL(/\/settings\/categories$/);
    const main = page.getByRole('main');
    await expect(
      main
        .getByRole('region', { name: 'Expense categories' })
        .getByRole('listitem'),
    ).toHaveCount(10);
    await expect(
      main
        .getByRole('region', { name: 'Income categories' })
        .getByRole('listitem'),
    ).toHaveCount(6);
    const del = main.getByRole('button', { name: 'Delete Salary' });
    await expect(del).toHaveAttribute('aria-disabled', 'true');
    await expect(del).toHaveAccessibleDescription(/not delete them/);
    await expectNoAxeViolations(page);
  });

  test('create, refuse a duplicate on the name field, then delete', async ({
    page,
    context,
    baseURL,
  }) => {
    await signInWithClient(context, baseURL ?? BASE);
    await page.goto('/settings/categories');
    const main = page.getByRole('main');

    await main.getByRole('button', { name: 'Add category' }).click();
    let dialog = page.getByRole('dialog', { name: 'Add a category' });
    await dialog.getByLabel('Name').fill('Gym');
    // The visible swatch, as a user clicks it; the radio itself is sr-only,
    // and a forced check on it is flaky inside a scrolling dialog.
    await swatch(dialog, 'Teal').click();
    await expect(dialog.getByRole('radio', { name: 'Teal' })).toBeChecked();
    await swatch(dialog, 'Dumbbell').click();
    await expect(dialog.getByRole('radio', { name: 'Dumbbell' })).toBeChecked();
    await dialog.getByRole('button', { name: 'Add category' }).click();
    await expect(page.getByText('Category added.')).toBeVisible();
    await expect(main.getByText('Gym')).toBeVisible();

    // "food" collides with the starter "Food", ignoring case.
    await main.getByRole('button', { name: 'Add category' }).click();
    dialog = page.getByRole('dialog', { name: 'Add a category' });
    await dialog.getByLabel('Name').fill('food');
    await dialog.getByRole('button', { name: 'Add category' }).click();
    await expect(dialog.getByLabel('Name')).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    await expect(dialog.getByLabel('Name')).toHaveAccessibleDescription(
      /already have an expense category called “Food”/,
    );
    await expect(dialog.getByLabel('Name')).toHaveValue('food');
    await page.keyboard.press('Escape');

    await main.getByRole('button', { name: 'Delete Gym' }).click();
    const confirm = page.getByRole('alertdialog', { name: 'Delete Gym?' });
    await expect(confirm.getByText(/No transactions use it/)).toBeVisible();
    await confirm.getByRole('button', { name: 'Delete category' }).click();
    await expect(page.getByText('Deleted Gym.')).toBeVisible();
    await expect(main.getByText('Gym')).toHaveCount(0);
  });

  test('a category in use: the type is locked, and delete says how many', async ({
    page,
    context,
    baseURL,
  }) => {
    const { client, userId } = await signInWithClient(context, baseURL ?? BASE);
    const account = await client
      .from('accounts')
      .insert({
        user_id: userId,
        name: 'Wallet',
        type: 'cash',
        currency: 'PHP',
      })
      .select('id')
      .single<{ id: string }>();
    if (account.error) throw new Error(account.error.message);
    const pets = await client
      .from('categories')
      .insert({
        user_id: userId,
        name: 'Pets',
        type: 'expense',
        color: '#0D9488',
        icon: 'paw-print',
      })
      .select('id')
      .single<{ id: string }>();
    if (pets.error) throw new Error(pets.error.message);
    const rows = await client.from('transactions').insert(
      [1, 2].map((n) => ({
        user_id: userId,
        account_id: account.data.id,
        category_id: pets.data.id,
        type: 'expense' as const,
        amount_minor: 10_000 * n,
        currency: 'PHP',
        occurred_on: '2026-01-15',
      })),
    );
    if (rows.error) throw new Error(rows.error.message);

    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto('/settings/categories');
    const main = page.getByRole('main');
    await expect(main.getByText('2 transactions').first()).toBeVisible();

    await main.getByRole('button', { name: 'Edit Pets' }).click();
    const dialog = page.getByRole('dialog', { name: 'Edit Pets' });
    await expect(dialog.getByRole('radio', { name: 'Income' })).toBeDisabled();
    await expect(dialog.getByText(/has to stay expense/)).toBeVisible();
    await expectNoAxeViolations(page);
    await page.keyboard.press('Escape');

    await main.getByRole('button', { name: 'Delete Pets' }).click();
    const confirm = page.getByRole('alertdialog', { name: 'Delete Pets?' });
    await expect(
      confirm.getByText(/2 transactions will become uncategorised/),
    ).toBeVisible();
    await confirm.getByRole('button', { name: 'Delete category' }).click();
    await expect(page.getByText('Deleted Pets.')).toBeVisible();
    // The transactions stay, uncategorised.
    const left = await client
      .from('transactions')
      .select('category_id')
      .eq('user_id', userId);
    expect(left.data).toEqual([{ category_id: null }, { category_id: null }]);
    const width = await page.evaluate(
      () => document.documentElement.scrollWidth,
    );
    expect(width).toBeLessThanOrEqual(360);
  });
});
