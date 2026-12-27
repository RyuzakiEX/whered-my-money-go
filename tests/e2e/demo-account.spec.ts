import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

/**
 * M9-B13: a visitor with no account reaches a populated app in one click, can
 * change it, and leaves for sign-up with the demo gone.
 */

// Starting a demo is a sign-in, a seed of ~350 rows, a redirect and a render.
const AFTER_START = { timeout: 20_000 };

async function expectNoAxeViolations(page: Page) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

test('one click from log in to a populated dashboard, then an expense', async ({
  page,
}) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Try the demo' }).click();
  await expect(page).toHaveURL(/\/dashboard$/, AFTER_START);

  await expect(page.getByRole('region', { name: 'Demo' })).toContainText(
    'deleted after 24 hours',
  );
  const card = page.getByRole('region', { name: 'Safe to Spend' });
  await expect(card).toContainText('₱');

  await page
    .getByRole('button', { name: 'Add Transaction' })
    .filter({ visible: true })
    .first()
    .click();
  const sheet = page.getByRole('dialog', { name: 'Add a transaction' });
  await sheet.getByLabel('Amount').fill('123.45');
  await sheet
    .getByLabel('Account')
    .selectOption({ label: 'Wallet Cash (PHP)' });
  await sheet.getByLabel('Category').selectOption({ label: 'Food' });
  await sheet.getByLabel(/note/i).fill('Demo snack');
  await sheet.getByRole('button', { name: 'Add transaction' }).click();
  await expect(sheet).toBeHidden();

  await page.goto('/transactions');
  await expect(
    page.getByText('Demo snack').filter({ visible: true }).first(),
  ).toBeVisible();

  for (const path of ['/budget', '/goals', '/settings/profile']) {
    await page.goto(path);
    await expect(page.getByRole('region', { name: 'Demo' })).toBeVisible();
  }
});

test('at 360px the demo is accessible, and ends at sign-up', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/signup');
  await page.getByRole('button', { name: 'Try the demo' }).click();
  await expect(page).toHaveURL(/\/dashboard$/, AFTER_START);

  await expect(page.getByRole('region', { name: 'Demo' })).toBeVisible();
  // The banner arrives with the skeleton: scan the loaded page, not that.
  await expect(
    page.getByRole('region', { name: 'Safe to Spend' }),
  ).toContainText('₱');
  await expectNoAxeViolations(page);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);

  await page
    .getByRole('button', { name: 'End demo and create an account' })
    .click();
  await expect(page).toHaveURL(/\/signup$/, AFTER_START);
  await page.goto('/dashboard');
  await expect(page).toHaveURL(/\/login\?next=/);
});
