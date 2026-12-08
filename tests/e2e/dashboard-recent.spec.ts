import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

import { signInWithClient } from './session';

/**
 * M4-F04: the dashboard's recent transactions against the real stack —
 * actual rows only (a scheduled one stays off), the edit sheet reachable
 * from the keyboard, "View all", and a first-run prompt.
 */

function manilaDate(offsetDays = 0): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(Date.now() + offsetDays * 86_400_000));
}

async function expectNoAxeViolations(page: Page) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

const recent = (page: Page) =>
  page.getByRole('region', { name: 'Recent transactions' });

test.describe('dashboard recent transactions', () => {
  test('shows actual rows and edits one from the keyboard', async ({
    page,
    context,
    baseURL,
  }) => {
    const { client, userId } = await signInWithClient(
      context,
      baseURL ?? 'http://localhost:3000',
    );
    const account = await client
      .from('accounts')
      .insert({
        user_id: userId,
        name: 'Wallet',
        type: 'cash',
        currency: 'PHP',
      })
      .select('id')
      .single();
    if (account.error) throw new Error(account.error.message);
    const base = {
      user_id: userId,
      account_id: account.data.id,
      currency: 'PHP',
      type: 'expense' as const,
      amount_minor: 25_050,
    };
    const rows = await client.from('transactions').insert([
      { ...base, occurred_on: manilaDate(), description: 'Lunch' },
      { ...base, occurred_on: manilaDate(3), description: 'Future rent' },
    ]);
    if (rows.error) throw new Error(rows.error.message);
    await page.goto('/dashboard');

    await expect(recent(page).getByText('Lunch')).toBeVisible();
    await expect(recent(page).getByText('Future rent')).toHaveCount(0);
    await expectNoAxeViolations(page);

    const actions = recent(page).getByRole('button', {
      name: 'Actions for Lunch',
    });
    await expect(async () => {
      await actions.focus();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('menuitem', { name: 'Edit' })).toBeVisible({
        timeout: 1_000,
      });
    }).toPass();
    await page.keyboard.press('Enter');
    await expect(
      page.getByRole('dialog', { name: 'Edit transaction' }),
    ).toBeVisible();
    await page.keyboard.press('Escape');

    await recent(page)
      .getByRole('link', { name: 'View all transactions' })
      .click();
    await expect(page).toHaveURL(/\/transactions$/);
  });

  test('prompts the first transaction for a new user', async ({
    page,
    context,
    baseURL,
  }) => {
    await signInWithClient(context, baseURL ?? 'http://localhost:3000');
    await page.goto('/dashboard');
    await expect(recent(page).getByText(/Nothing here yet/)).toBeVisible();
    await expect(async () => {
      await recent(page)
        .getByRole('button', { name: 'Add your first transaction' })
        .click();
      await expect(
        page.getByRole('dialog', { name: 'Add a transaction' }),
      ).toBeVisible({ timeout: 1_000 });
    }).toPass();
  });
});
