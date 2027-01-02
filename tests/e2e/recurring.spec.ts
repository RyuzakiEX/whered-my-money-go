import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

import { animationsDone } from './animations';
import { signInWithClient } from './session';

/**
 * M8-F04: Settings > Recurring through the real stack, at 360px in both
 * themes: add one by keyboard with its dates previewed, see it on the
 * timeline, edit, pause, resume and delete it. axe-clean at every step.
 */

async function expectNoAxeViolations(page: Page) {
  await animationsDone(page);
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

const sideways = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

const LONG = 'W'.repeat(60);

for (const colorScheme of ['light', 'dark'] as const) {
  test(`adds, edits, pauses and deletes one, ${colorScheme} at 360px`, async ({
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

    await page.goto('/settings');
    await page.getByRole('link', { name: /^Recurring/ }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      'Recurring',
    );
    await expect(page.getByText('You’ll need an account first')).toBeVisible();
    await expectNoAxeViolations(page);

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
    await page.reload();

    // By keyboard alone. Far enough ahead that its dates do not depend on
    // the day this runs.
    const add = page.getByRole('button', { name: 'Add recurring' });
    await add.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await dialog.getByLabel(/^Name/).focus();
    await page.keyboard.type(LONG);
    await page.keyboard.press('Tab');
    await page.keyboard.type('15,000');
    await dialog.getByLabel('Starts on').fill('2035-01-31');
    await expect(
      dialog.getByTestId('occurrence-preview').getByRole('listitem'),
    ).toHaveText([
      'Wed, Jan 31, 2035',
      'Wed, Feb 28, 2035',
      'Sat, Mar 31, 2035',
      'Mon, Apr 30, 2035',
      'Thu, May 31, 2035',
    ]);
    await expectNoAxeViolations(page);
    expect(await sideways(page)).toBeLessThanOrEqual(0);
    // February 31st: refused, not saved as "no end date".
    const end = dialog.getByLabel(/^Ends on/);
    await end.focus();
    await page.keyboard.type('02312036');
    await dialog.getByLabel('Amount').focus();
    await page.keyboard.press('Enter');
    await expect(dialog.getByText(/Enter a real end date/)).toBeVisible();
    await expect(end).toBeFocused();
    await end.fill('');
    await dialog.getByLabel('Amount').focus();
    await page.keyboard.press('Enter');
    await expect(dialog).toBeHidden();
    await expect(add).toBeFocused();

    const row = page.getByRole('listitem', { name: LONG });
    await expect(row).toContainText('−₱15,000.00');
    await expect(row).toContainText('Every month · Next Wed, Jan 31, 2035');
    await expect(row).toContainText('Wallet · Uncategorised');
    await expectNoAxeViolations(page);
    expect(await sideways(page)).toBeLessThanOrEqual(0);

    // Edit: a shorter name, and due today, so the timeline has it too.
    await row.getByRole('button', { name: /^Edit/ }).click();
    const today = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Manila',
    }).format(new Date());
    await dialog.getByLabel(/^Name/).fill('Rent');
    await dialog.getByLabel('Starts on').fill(today);
    await dialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(dialog).toBeHidden();
    const rent = page.getByRole('listitem', { name: 'Rent', exact: true });
    await expect(rent).toBeVisible();

    // Pause takes it off the timeline; resume brings it back.
    const events = page.getByTestId('timeline-event');
    await page.goto('/timeline');
    await expect(events.first()).toContainText('Rent');
    await page.getByRole('link', { name: 'Manage recurring' }).click();
    await rent.getByRole('button', { name: 'Pause Rent' }).click();
    await expect(rent).toContainText('Paused');
    await expect(
      rent.getByRole('button', { name: 'Resume Rent' }),
    ).toBeFocused();
    await expectNoAxeViolations(page);
    await page.goto('/timeline');
    await expect(page.getByText('Nothing coming up')).toBeVisible();
    await page.goto('/settings/recurring');
    await rent.getByRole('button', { name: 'Resume Rent' }).click();
    await expect(rent).toContainText('Next ');

    // A recorded payment locks the schedule, and outlives the rule.
    const { data: rule, error: ruleError } = await client
      .from('recurring_transactions')
      .select('id')
      .single<{ id: string }>();
    if (ruleError) throw new Error(ruleError.message);
    const { error: payError } = await client.from('transactions').insert({
      user_id: userId,
      account_id: account.id,
      type: 'expense',
      amount_minor: 1_500_000,
      currency: 'PHP',
      description: 'Rent paid',
      occurred_on: today,
      recurring_transaction_id: rule.id,
      recurring_occurrence_on: today,
    });
    if (payError) throw new Error(payError.message);
    await page.reload();
    await rent.getByRole('button', { name: 'Edit Rent' }).click();
    await expect(dialog.getByLabel('Starts on')).toBeDisabled();
    await expectNoAxeViolations(page);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(rent.getByRole('button', { name: 'Edit Rent' })).toBeFocused();

    await rent.getByRole('button', { name: 'Delete Rent' }).click();
    const confirm = page.getByRole('alertdialog', { name: 'Delete Rent?' });
    await expect(confirm).toContainText('already recorded stay');
    await expectNoAxeViolations(page);
    await confirm.getByRole('button', { name: 'Delete' }).click();
    await expect(confirm).toBeHidden();
    await expect(page.getByText('Nothing repeats yet')).toBeVisible();
    await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
    await page.goto('/transactions');
    await expect(page.getByText('Rent paid')).toBeVisible();
  });
}

for (const colorScheme of ['light', 'dark'] as const) {
  test(`a template starts one, and every mention of it leads back, ${colorScheme} at 360px`, async ({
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
    // Enough others, due sooner or as soon, that the row linked to is off
    // screen until the link scrolls to it.
    const today = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Manila',
    }).format(new Date());
    const { error: others } = await client
      .from('recurring_transactions')
      .insert(
        Array.from({ length: 6 }, (_, i) => ({
          user_id: userId,
          account_id: account.id,
          type: 'expense',
          amount_minor: 100,
          currency: 'PHP',
          description: `Bill ${String(i)}`,
          frequency: 'yearly',
          start_on: today,
        })),
      );
    if (others) throw new Error(others.message);

    // By keyboard: a template, then only the amount is left to type.
    await page.goto('/settings/recurring');
    await page.getByRole('button', { name: 'Add recurring' }).focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Rent', exact: true }).focus();
    await page.keyboard.press('Enter');
    await expect(dialog.getByLabel(/^Name/)).toHaveValue('Rent');
    await expect(
      dialog.getByLabel('Category').locator('option:checked'),
    ).toHaveText('Housing');
    await expectNoAxeViolations(page);
    expect(await sideways(page)).toBeLessThanOrEqual(0);
    await dialog.getByLabel('Amount').focus();
    await page.keyboard.type('15,000');
    await page.keyboard.press('Enter');
    await expect(dialog).toBeHidden();

    const marked = page.locator('main li[aria-current]');
    const arrives = async () => {
      await expect(page).toHaveURL(/\/settings\/recurring#recurring-/);
      await expect(marked).toHaveCount(1);
      await expect(marked.getByRole('heading')).toHaveText('Rent');
      await expect(marked).toBeInViewport();
    };

    // The timeline's row, then the shortfall it causes. 60 days always hold
    // two of them, so the day this runs does not matter.
    await page.goto('/timeline?horizon=60');
    await page
      .getByTestId('timeline-event')
      .getByRole('link', { name: 'Rent' })
      .first()
      .click();
    await arrives();
    await expectNoAxeViolations(page);
    await page.goto('/timeline');
    await page
      .getByRole('region', { name: /set to go below zero/ })
      .getByRole('link', { name: 'Rent' })
      .click();
    await arrives();

    // Safe to Spend's breakdown.
    await page.goto('/dashboard');
    await page.getByRole('button', { name: 'See how it’s worked out' }).click();
    await dialog.getByRole('button', { name: /Upcoming expenses/ }).click();
    await dialog.getByRole('link', { name: /Rent/ }).click();
    await arrives();

    // Deleting the account says what goes with it, on both its pages.
    for (const path of ['/accounts', `/accounts/${account.id}`]) {
      await page.goto(path);
      await page.getByRole('button', { name: 'Actions for Wallet' }).click();
      await page.getByRole('menuitem', { name: 'Delete' }).click();
      const confirm = page.getByRole('alertdialog', { name: 'Delete Wallet?' });
      await expect(confirm).toContainText(
        '7 recurring transactions on this account will be deleted too.',
      );
      await expectNoAxeViolations(page);
      await confirm.getByRole('button', { name: 'Keep it' }).click();
      await expect(confirm).toBeHidden();
    }
  });
}
