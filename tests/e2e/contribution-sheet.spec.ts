import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

import { signInWithClient } from './session';

/**
 * M6-F03 against the real stack, with a fresh user: add money to a goal from
 * one account into another, and see the money really move — a transfer whose
 * two legs move both balances, and the goal's figures — with the sheet
 * axe-clean and a bottom sheet at 360px. The plain contribution (no account)
 * and the dashboard widget are M6-B07's goals.spec.ts.
 */

const plain = (text: string | null) => (text ?? '').replace(/[  ]/g, ' ');

async function expectNoAxeViolations(page: Page) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

test.describe('contribution sheet (M6-F03)', () => {
  test('logs money on a goal linked to an account without moving any', async ({
    page,
    context,
    baseURL,
  }) => {
    const { client, userId } = await signInWithClient(
      context,
      baseURL ?? 'http://localhost:3000',
    );
    const savings = await client
      .from('accounts')
      .insert({
        user_id: userId,
        name: 'Savings',
        type: 'savings',
        currency: 'PHP',
      })
      .select('id')
      .single<{ id: string }>();
    if (savings.error) throw new Error(savings.error.message);
    const goal = await client.from('goals').insert({
      user_id: userId,
      name: 'Laptop',
      target_amount_minor: 7_000_000,
      currency: 'PHP',
      account_id: savings.data.id,
    });
    if (goal.error) throw new Error(goal.error.message);
    await page.goto('/goals');
    await page.getByRole('button', { name: 'Add money to Laptop' }).click();
    const sheet = page.getByRole('dialog', { name: 'Add to Laptop' });
    await sheet.getByLabel('Amount').fill('500');
    await sheet.getByRole('button', { name: /^Add/ }).click();
    await expect(sheet).toBeHidden();
    const saved = await client
      .from('goal_contributions')
      .select('amount_minor, transaction_id');
    expect(saved.data).toEqual([
      { amount_minor: 50_000, transaction_id: null },
    ]);
  });

  test('moves money from one account into another, and counts it toward the goal', async ({
    page,
    context,
    baseURL,
  }) => {
    const { client, userId } = await signInWithClient(
      context,
      baseURL ?? 'http://localhost:3000',
    );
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
        {
          user_id: userId,
          name: 'Savings',
          type: 'savings',
          currency: 'PHP',
          opening_balance_minor: 0,
        },
      ])
      .select('id, name');
    if (accounts.error) throw new Error(accounts.error.message);
    const goal = await client.from('goals').insert({
      user_id: userId,
      name: 'Japan Trip',
      target_amount_minor: 12_000_000,
      currency: 'PHP',
    });
    if (goal.error) throw new Error(goal.error.message);

    await page.goto('/goals');
    const card = page.getByRole('listitem', {
      name: 'Japan Trip',
      exact: true,
    });
    await card.getByRole('button', { name: 'Add money to Japan Trip' }).click();
    const sheet = page.getByRole('dialog', { name: 'Add to Japan Trip' });
    await expect(sheet).toBeVisible();
    await expect(sheet).toContainText('Logging only');
    await expectNoAxeViolations(page);

    await sheet.getByLabel('Amount').fill('5,000');
    await sheet
      .getByLabel('Moved from an account?')
      .selectOption({ label: 'Wallet' });
    await expect(sheet).toContainText('We’ll record the transfer too');
    await sheet.getByLabel('Into').selectOption({ label: 'Savings' });
    await expectNoAxeViolations(page);
    await sheet.getByRole('button', { name: 'Add money' }).click();
    await expect(sheet).toBeHidden();

    await expect(card.getByTestId('goal-figures')).toHaveText(
      /^₱5,000\.00 \/ ₱120,000\.00$/,
    );
    expect(plain(await card.getByTestId('goal-percent').textContent())).toBe(
      '4% saved',
    );

    // The money really moved: Wallet down, Savings up, by the same amount.
    await page.goto('/accounts');
    const balance = async (name: string) =>
      plain(
        await page
          .getByRole('listitem')
          .filter({ hasText: name })
          .first()
          .textContent(),
      );
    expect(await balance('Wallet')).toContain('₱5,000.00');
    expect(await balance('Savings')).toContain('₱5,000.00');
    const transfers = await client
      .from('transactions')
      .select('transfer_direction, amount_minor')
      .eq('user_id', userId)
      .eq('type', 'transfer')
      .order('transfer_direction');
    if (transfers.error) throw new Error(transfers.error.message);
    expect(transfers.data).toHaveLength(2);
    for (const leg of transfers.data) expect(leg.amount_minor).toBe(500_000);
  });

  test.describe('at 360px', () => {
    test.use({ viewport: { width: 360, height: 740 } });

    test('the sheet is a bottom sheet that fits, axe-clean in dark', async ({
      page,
      context,
      baseURL,
    }) => {
      const { client, userId } = await signInWithClient(
        context,
        baseURL ?? 'http://localhost:3000',
      );
      const goal = await client.from('goals').insert({
        user_id: userId,
        name: 'Laptop',
        target_amount_minor: 7_000_000,
        currency: 'PHP',
      });
      if (goal.error) throw new Error(goal.error.message);
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.goto('/goals');
      await page.getByRole('button', { name: 'Add money to Laptop' }).click();
      const sheet = page.getByRole('dialog', { name: 'Add to Laptop' });
      await expect(sheet).toBeVisible();
      const box = await sheet.boundingBox();
      expect(box?.width ?? 999).toBeLessThanOrEqual(360);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
      await expectNoAxeViolations(page);
    });
  });
});
