import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

import { animationsDone } from './animations';
import { signInWithClient } from './session';

/**
 * M5-F02 against the real stack, with a fresh user each test: add a budget
 * through the dialog (only expense categories without a budget offered, last
 * month's limit suggested), edit it, and delete it after a confirmation that
 * names the category and month. Keyboard: focus is trapped in the dialog and
 * returns to its trigger.
 */

type Client = Awaited<ReturnType<typeof signInWithClient>>['client'];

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

async function expectNoAxeViolations(page: Page) {
  await animationsDone(page);
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

test.describe('budget dialog (M5-F02)', () => {
  test('adds, edits and deletes a budget', async ({
    page,
    context,
    baseURL,
  }) => {
    const { client, userId } = await signInWithClient(
      context,
      baseURL ?? 'http://localhost:3000',
    );
    // Last month's Food limit, so this month's dialog suggests it.
    const food = await categoryId(client, userId, 'Food');
    const { error } = await client.from('budgets').insert({
      user_id: userId,
      category_id: food,
      amount_minor: 1_000_000,
      currency: 'PHP',
      period_start: manilaMonth(1),
    });
    if (error) throw new Error(error.message);

    await page.goto('/budget');
    const add = page.getByRole('button', { name: 'Add budget' });
    await add.click();
    const dialog = page.getByRole('dialog', { name: /^Add a budget for / });
    await expect(dialog).toBeVisible();
    await expectNoAxeViolations(page);

    // Only spending categories: no income category is offered.
    const picker = dialog.getByLabel('Category');
    const offered = await picker
      .locator('option:not([disabled])')
      .allTextContents();
    expect(offered).toContain('Food');
    expect(offered).not.toContain('Salary');

    await picker.selectOption({ label: 'Food' });
    await expect(dialog.getByLabel('Monthly limit')).toHaveValue('10000.00');
    await dialog.getByLabel('Monthly limit').fill('9,000');
    await dialog.getByRole('button', { name: 'Add budget' }).click();
    await expect(dialog).toBeHidden();

    const row = page.getByRole('listitem', { name: 'Food', exact: true });
    await expect(row.getByTestId('budget-figures')).toHaveText(
      /\/ ₱9,000\.00$/,
    );

    // Food is budgeted now: the next Add no longer offers it.
    await add.click();
    const again = await page
      .getByRole('dialog')
      .getByLabel('Category')
      .locator('option:not([disabled])')
      .allTextContents();
    expect(again).not.toContain('Food');
    await page.keyboard.press('Escape');
    // While it closes, the dialog's own "Add budget" button matches `add` too.
    await expect(page.getByRole('dialog')).toBeHidden();
    await expect(add).toBeFocused();

    // Edit.
    await row.getByRole('button', { name: 'Edit the Food budget' }).click();
    const edit = page.getByRole('dialog', { name: 'Edit the Food budget' });
    await edit.getByLabel('Monthly limit').fill('12,000');
    await edit.getByRole('button', { name: 'Save changes' }).click();
    await expect(edit).toBeHidden();
    // Retrying, like the ₱9,000 check above: the row re-renders when the
    // refresh lands, which can trail the dialog closing under load.
    await expect(row.getByTestId('budget-figures')).toHaveText(
      /\/ ₱12,000\.00$/,
    );

    // Delete, after a confirmation naming the category and month.
    await row.getByRole('button', { name: 'Delete the Food budget' }).click();
    const confirm = page.getByRole('alertdialog', {
      name: /^Delete the Food budget for \w+ \d{4}\?$/,
    });
    await expect(confirm).toBeVisible();
    await expect(
      confirm.getByRole('button', { name: 'Keep it' }),
    ).toBeFocused();
    await expectNoAxeViolations(page);
    await confirm.getByRole('button', { name: 'Delete budget' }).click();
    await expect(confirm).toBeHidden();
    await expect(
      page.getByRole('listitem', { name: 'Food', exact: true }),
    ).toHaveCount(0);
  });

  test('keeps keyboard focus inside the dialog', async ({
    page,
    context,
    baseURL,
  }) => {
    await signInWithClient(context, baseURL ?? 'http://localhost:3000');
    await page.goto('/budget');
    const add = page.getByRole('button', { name: 'Add budget' });
    await add.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    for (let i = 0; i < 8; i += 1) {
      await page.keyboard.press('Tab');
      expect(
        await dialog.evaluate((el) => el.contains(document.activeElement)),
      ).toBe(true);
    }
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(add).toBeFocused();
  });
});
