import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

import { signInWithClient } from './session';

/**
 * M8-F05: the dashboard's upcoming expenses through the real stack, at 360px
 * in both themes: nothing due, then bills, then a shortfall.
 */

async function expectNoAxeViolations(page: Page) {
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

/** A new profile is in Manila, and so are its dates. */
const inDays = (days: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(
    Date.now() + days * 86_400_000,
  );

for (const colorScheme of ['light', 'dark'] as const) {
  test(`shows the next bills and a shortfall, ${colorScheme} at 360px`, async ({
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
    const { data: account, error } = await client
      .from('accounts')
      .insert({
        user_id: userId,
        currency: 'PHP',
        name: 'Wallet',
        type: 'cash',
        opening_balance_minor: 1_000_000,
      })
      .select('id')
      .single<{ id: string }>();
    if (error) throw new Error(error.message);
    const row = { user_id: userId, account_id: account.id, currency: 'PHP' };

    await page.goto('/dashboard');
    const widget = page.getByRole('region', { name: 'Upcoming expenses' });
    await expect(widget).toContainText('Nothing to pay in the next 30 days');
    await expectNoAxeViolations(page);

    const { error: rows } = await client.from('transactions').insert([
      {
        ...row,
        type: 'expense',
        amount_minor: 25_000,
        description: 'Lunch today',
        occurred_on: inDays(0),
      },
      {
        ...row,
        type: 'income',
        amount_minor: 100,
        description: 'Refund',
        occurred_on: inDays(2),
      },
      {
        ...row,
        type: 'expense',
        amount_minor: 100_000,
        description: 'W'.repeat(60),
        occurred_on: inDays(3),
      },
    ]);
    if (rows) throw new Error(rows.message);
    const { error: rule } = await client.from('recurring_transactions').insert({
      ...row,
      type: 'expense',
      amount_minor: 1_500_000,
      description: 'Rent',
      frequency: 'yearly',
      start_on: inDays(8),
    });
    if (rule) throw new Error(rule.message);

    await page.reload();
    // Two to pay: what already happened is not coming up, nor is income.
    const items = widget.getByRole('listitem');
    await expect(items).toHaveCount(2);
    await expect(items.nth(0)).toContainText('−₱1,000.00');
    await expect(items.nth(1)).toContainText('Rent');
    await expect(items.nth(1)).toContainText('−₱15,000.00');
    // 10,000 − 250 + 1 − 1,000 − 15,000.
    await expect(widget.getByTestId('upcoming-shortfall')).toContainText(
      'It would be ₱6,249.00 short that day.',
    );
    await expectNoAxeViolations(page);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      ),
    ).toBeLessThanOrEqual(0);

    await widget.getByRole('link', { name: 'See the timeline' }).click();
    await expect(page).toHaveURL(/\/timeline$/);
    await expect(
      page.getByRole('region', { name: /set to go below zero/ }),
    ).toContainText('It would be ₱6,249.00 short that day.');
  });
}
