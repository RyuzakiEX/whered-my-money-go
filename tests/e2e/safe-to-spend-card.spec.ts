import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

import { signInWithClient } from './session';

/**
 * M7-F01: the hero card against the real stack. The figure leads the
 * dashboard, moves with an expense, says its band in words, and is axe-clean
 * in both themes at 360px. Spec §9's full scenario is M7-B07's.
 */

type Client = Awaited<ReturnType<typeof signInWithClient>>['client'];

const today = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(
    new Date(),
  );

async function expectNoAxeViolations(page: Page) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

async function account(
  client: Client,
  userId: string,
  name: string,
  openingMinor: number,
  excluded = false,
): Promise<string> {
  const { data, error } = await client
    .from('accounts')
    .insert({
      user_id: userId,
      name,
      type: excluded ? 'savings' : 'cash',
      currency: 'PHP',
      opening_balance_minor: openingMinor,
      exclude_from_safe_to_spend: excluded,
    })
    .select('id')
    .single<{ id: string }>();
  if (error) throw new Error(error.message);
  return data.id;
}

async function record(
  client: Client,
  userId: string,
  accountId: string,
  type: 'income' | 'expense',
  amountMinor: number,
) {
  const { error } = await client.from('transactions').insert({
    user_id: userId,
    account_id: accountId,
    type,
    amount_minor: amountMinor,
    currency: 'PHP',
    occurred_on: today(),
  });
  if (error) throw new Error(error.message);
}

const card = (page: Page) =>
  page.getByRole('region', { name: 'Safe to Spend', exact: true });
const figure = (page: Page) => page.getByTestId('safe-to-spend-figure');

test('explains itself to a new user instead of showing ₱0', async ({
  page,
  context,
  baseURL,
}) => {
  await signInWithClient(context, baseURL ?? 'http://localhost:3000');
  await page.goto('/dashboard');
  await expect(card(page)).toContainText('Add an account');
  await expect(figure(page)).toHaveCount(0);
  await expectNoAxeViolations(page);
});

for (const colorScheme of ['light', 'dark'] as const) {
  test(`leads the dashboard and follows the money, ${colorScheme} at 360px`, async ({
    page,
    context,
    baseURL,
  }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await page.emulateMedia({ colorScheme });
    const { client, userId } = await signInWithClient(
      context,
      baseURL ?? 'http://localhost:3000',
    );
    const wallet = await account(client, userId, 'Wallet', 2_000_000);
    await account(client, userId, 'Savings', 9_000_000, true);
    await record(client, userId, wallet, 'income', 1_000_000);

    // ₱20,000 + ₱10,000; the savings account is left out.
    await page.goto('/dashboard');
    await expect(figure(page)).toHaveText('₱30,000.00');
    await expect(card(page)).toContainText('Comfortable');
    await expect(page.getByRole('heading', { level: 2 }).first()).toHaveText(
      'Safe to Spend',
    );
    await expectNoAxeViolations(page);

    // ₱1,000 left is under 15% of ₱10,000.
    await record(client, userId, wallet, 'expense', 2_900_000);
    await page.reload();
    await expect(figure(page)).toHaveText('₱1,000.00');
    await expect(card(page)).toContainText('Go steady');
    await expectNoAxeViolations(page);

    await record(client, userId, wallet, 'expense', 150_000);
    await page.reload();
    await expect(figure(page)).toHaveText('-₱500.00');
    await expect(card(page)).toContainText('Nothing to spare');
    await expectNoAxeViolations(page);

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
}

for (const colorScheme of ['light', 'dark'] as const) {
  test(`breaks the figure down, line by line, ${colorScheme} at 360px`, async ({
    page,
    context,
    baseURL,
  }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await page.emulateMedia({ colorScheme });
    const { client, userId } = await signInWithClient(
      context,
      baseURL ?? 'http://localhost:3000',
    );
    await account(client, userId, 'Wallet', 2_000_000);
    // The longest name allowed, in one word: it must wrap, not push.
    await account(client, userId, 'W'.repeat(60), 500_000);
    await page.goto('/dashboard');

    const trigger = card(page).getByRole('button', { name: /worked out/ });
    await trigger.focus();
    await page.keyboard.press('Enter');
    const drawer = page.getByRole('dialog', { name: /worked out/ });
    await expect(drawer.getByTestId('breakdown-total')).toHaveText(
      '₱25,000.00',
    );
    await drawer.getByRole('button', { name: 'Current balance' }).click();
    await expect(drawer.getByRole('link')).toHaveCount(2);
    await expectNoAxeViolations(page);
    const overflow = await drawer.evaluate(
      (el) => el.scrollWidth - el.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);

    // Focus stays inside, and goes back to the button on close.
    for (let i = 0; i < 6; i += 1) await page.keyboard.press('Tab');
    expect(
      await drawer.evaluate((el) => el.contains(document.activeElement)),
    ).toBe(true);
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
  });
}
