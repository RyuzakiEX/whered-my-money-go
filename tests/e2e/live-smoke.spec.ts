import { createClient } from '@supabase/supabase-js';
import { expect, test, type Page } from '@playwright/test';

import {
  SMOKE_ACCOUNT,
  SMOKE_BALANCE_MINOR,
  SMOKE_EMAIL,
  SMOKE_TEMP_DESCRIPTION,
  SMOKE_TRANSACTIONS,
} from '../../scripts/seed-smoke/data.mjs';

import { peso } from './demo';

/**
 * M9-B09: the live smoke check, for the hosted projects only (run through
 * `npm run test:e2e:preview` / `test:e2e:production`, never the local
 * suite). It signs in as the one fixed smoke account seeded by
 * `npm run db:seed:smoke`, so it creates no users, and the transaction it
 * adds it deletes again: every run leaves the data as it found it.
 */

const password = process.env['SMOKE_PASSWORD'] ?? '';
const balance = peso(SMOKE_BALANCE_MINOR);
const plain = (text: string | null) => (text ?? '').replace(/[  ]/g, ' ');

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  expect(password, 'SMOKE_PASSWORD is not set').not.toBe('');
  // A run that died halfway may have left its temporary row: remove it as
  // the smoke user, through RLS — no service-role key at test time.
  const url = process.env['NEXT_PUBLIC_SUPABASE_URL'] ?? '';
  const anonKey = process.env['NEXT_PUBLIC_SUPABASE_ANON_KEY'] ?? '';
  const client = createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const signIn = await client.auth.signInWithPassword({
    email: SMOKE_EMAIL,
    password,
  });
  if (signIn.error) throw new Error(`smoke sign-in: ${signIn.error.message}`);
  const cleanup = await client
    .from('transactions')
    .delete()
    .eq('description', SMOKE_TEMP_DESCRIPTION);
  if (cleanup.error) throw new Error(`smoke cleanup: ${cleanup.error.message}`);
  await client.auth.signOut();
});

async function logIn(page: Page) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(SMOKE_EMAIL);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
}

async function expectBalance(page: Page) {
  await page.goto('/dashboard');
  await expect(page.getByTestId('balance-figure')).toHaveText(balance);
  await page.goto('/accounts');
  expect(plain(await page.getByTestId('spendable-total').textContent())).toBe(
    balance,
  );
}

test('logs in through the UI and shows the seeded figures', async ({
  page,
}) => {
  await logIn(page);
  // Only a deployment is HTTPS, so only here can Secure be seen.
  const session = (await page.context().cookies()).filter((c) =>
    c.name.includes('auth-token'),
  );
  expect(session.length).toBeGreaterThan(0);
  expect(session.every((c) => c.httpOnly && c.secure)).toBe(true);
  await expectBalance(page);
  await expect(
    page.getByRole('link', { name: SMOKE_ACCOUNT.name, exact: true }),
  ).toBeVisible();
  await page.goto('/transactions');
  for (const row of SMOKE_TRANSACTIONS) {
    await expect(
      page.getByText(row.description, { exact: true }),
    ).toBeVisible();
  }
});

test('adds a transaction and deletes it, leaving the data as it was', async ({
  page,
}) => {
  await logIn(page);
  await page
    .getByRole('button', { name: 'Add Transaction' })
    .filter({ visible: true })
    .first()
    .click();
  const sheet = page.getByRole('dialog', { name: 'Add a transaction' });
  await sheet.locator('label', { hasText: 'Expense' }).click();
  await sheet.getByLabel('Amount').fill('1.23');
  await sheet
    .getByLabel('Account')
    .selectOption({ label: `${SMOKE_ACCOUNT.name} (PHP)` });
  await sheet.getByLabel('Category').selectOption({ label: 'Food' });
  await sheet.getByLabel(/note/i).fill(SMOKE_TEMP_DESCRIPTION);
  await sheet.getByRole('button', { name: 'Add transaction' }).click();
  await expect(sheet).toBeHidden();
  // The sheet saves optimistically: wait for the server's answer.
  await expect(page.getByText('Transaction added.').last()).toBeVisible();

  await page.goto('/accounts');
  expect(plain(await page.getByTestId('spendable-total').textContent())).toBe(
    peso(SMOKE_BALANCE_MINOR - 123),
  );

  await page.goto('/transactions');
  await page
    .getByRole('main')
    .getByRole('button', { name: `Actions for ${SMOKE_TEMP_DESCRIPTION}` })
    .click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Delete' })
    .click();
  await expect(page.getByText('Transaction deleted.')).toBeVisible();
  await expectBalance(page);
});
