import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

import { animationsDone } from './animations';
import { signInWithClient } from './session';

/**
 * M8-F06: recording recurring bills through the real stack, at 360px in both
 * themes: from the timeline by keyboard, a second payment that has to be
 * confirmed, one from the last 31 days, and one from the dashboard. Each
 * leaves the forecast and moves the balance once.
 */

async function expectNoAxeViolations(page: Page) {
  await animationsDone(page);
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

/** A new profile is in Manila, and so are its dates. */
const inDays = (days: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(
    Date.now() + days * 86_400_000,
  );

const sideways = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

const LONG = 'W'.repeat(60);

for (const colorScheme of ['light', 'dark'] as const) {
  test(`records what was paid, once, ${colorScheme} at 360px`, async ({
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
        opening_balance_minor: 10_000_000,
      })
      .select('id')
      .single<{ id: string }>();
    if (error) throw new Error(error.message);
    const rule = (
      description: string,
      start_on: string,
      amount_minor: number,
      type = 'expense',
    ) => ({
      user_id: userId,
      account_id: account.id,
      currency: 'PHP',
      type,
      amount_minor,
      description,
      frequency: 'yearly',
      start_on,
    });
    const { error: rules } = await client
      .from('recurring_transactions')
      .insert([
        rule('Rent', inDays(5), 1_500_000),
        rule(LONG, inDays(7), 100),
        rule('Internet', inDays(9), 180_000),
        rule('Gym', inDays(-3), 50_000),
        rule('Bonus', inDays(-4), 200_000, 'income'),
      ]);
    if (rules) throw new Error(rules.message);

    await page.goto('/timeline');
    const now = page.getByTestId('timeline-today');
    const events = page.getByTestId('timeline-event');
    const unrecorded = page.getByRole('region', { name: 'Not recorded yet' });
    await expect(events).toHaveCount(3);
    await expect(unrecorded.getByRole('listitem')).toHaveCount(2);
    // What is not recorded moves nothing.
    await expect(now).toContainText('₱100,000.00');
    await expectNoAxeViolations(page);
    expect(await sideways(page)).toBeLessThanOrEqual(0);

    // A second tab, opened before anything is recorded in the first.
    const stale = await context.newPage();
    await stale.setViewportSize({ width: 360, height: 740 });
    await stale.emulateMedia({ colorScheme });
    await stale.goto('/timeline');
    const rent = (p: Page) =>
      p.getByRole('button', { name: /^Record payment: Rent/ });
    await expect(rent(stale)).toBeVisible();

    // By keyboard, from the timeline.
    // The longest name first: the sheet must still fit.
    await page.getByRole('button', { name: /^Record payment: W/ }).click();
    await expect(page.getByRole('dialog')).toContainText(LONG);
    expect(
      await page
        .getByRole('dialog')
        .evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(0);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();
    await rent(page).focus();
    await page.keyboard.press('Enter');
    const sheet = page.getByRole('dialog', { name: 'Record payment' });
    await expect(sheet.getByLabel('Amount')).toHaveValue('15000.00');
    await expect(sheet.getByLabel('Date')).toHaveValue(inDays(0));
    await expectNoAxeViolations(page);
    expect(await sideways(page)).toBeLessThanOrEqual(0);
    await page.keyboard.press('Escape');
    await expect(rent(page)).toBeFocused();
    await page.keyboard.press('Enter');
    await sheet.getByLabel('Amount').focus();
    await page.keyboard.press('Enter');
    await expect(sheet).toBeHidden();
    await expect(events).toHaveCount(2);
    await expect(now).toContainText('₱85,000.00');
    await expect(page.getByRole('heading', { level: 1 })).toBeFocused();

    // The other tab still offers it: it asks, and declining saves nothing.
    await rent(stale).click();
    const again = stale.getByRole('dialog', { name: 'Record payment' });
    const send = again.getByRole('button', { name: 'Record payment' });
    await send.click();
    const ask = stale.getByRole('alertdialog', { name: 'Already recorded' });
    await expect(ask).toContainText('You already recorded ₱15,000.00');
    await expect(
      ask.getByRole('button', { name: 'Don’t record it' }),
    ).toBeFocused();
    await expectNoAxeViolations(stale);
    await stale.keyboard.press('Enter');
    await expect(ask).toBeHidden();
    await expect(again).toBeVisible();
    await expect(send).toBeFocused();
    await expect(stale.getByTestId('timeline-today')).toContainText(
      '₱85,000.00',
    );
    // Half of it came separately: confirmed, it is saved.
    await again.getByLabel('Amount').fill('1,000');
    await send.click();
    await ask.getByRole('button', { name: 'Record another' }).click();
    await expect(again).toBeHidden();
    await expect(stale.getByTestId('timeline-today')).toContainText(
      '₱84,000.00',
    );
    await expect(stale.getByRole('heading', { level: 1 })).toBeFocused();
    await stale.close();

    // One that was due three days ago.
    await unrecorded
      .getByRole('button', { name: /^Record payment: Gym/ })
      .click();
    await sheet.getByLabel('Date').fill(inDays(-3));
    await sheet.getByRole('button', { name: 'Record payment' }).click();
    await expect(sheet).toBeHidden();
    await expect(unrecorded.getByRole('listitem')).toHaveCount(1);
    await expect(now).toContainText('₱83,500.00');
    await unrecorded.getByRole('button', { name: /^Record income/ }).click();
    const income = page.getByRole('dialog', { name: 'Record income' });
    await income.getByRole('button', { name: 'Record income' }).click();
    await expect(unrecorded).toBeHidden();
    await expect(now).toContainText('₱85,500.00');

    // And from the dashboard.
    await page.goto('/dashboard');
    const widget = page.getByRole('region', { name: 'Upcoming expenses' });
    await expect(widget.getByRole('listitem')).toHaveCount(2);
    await expectNoAxeViolations(page);
    expect(await sideways(page)).toBeLessThanOrEqual(0);
    await widget
      .getByRole('button', { name: /^Record payment: Internet/ })
      .click();
    await sheet.getByRole('button', { name: 'Record payment' }).click();
    await expect(sheet).toBeHidden();
    await expect(widget.getByRole('listitem')).toHaveCount(1);
    await expect(page.getByTestId('balance-figure')).toHaveText('₱83,700.00');
  });
}
