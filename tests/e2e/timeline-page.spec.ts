import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

import { signInWithClient } from './session';

/**
 * M8-F01: the timeline page through the real database, axe-clean and legible
 * at 360px in both themes; M8-F02: its horizon and filters, in the URL;
 * M8-F03: the shortfall verdict and the chart. Spec §10's own scenario is
 * M8-B08's timeline.spec.
 */

async function expectNoAxeViolations(page: Page) {
  // Streamed content is in the document, hidden, before it is shown: counting
  // rows or reading their text does not mean the page is there yet.
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

/** A new profile is in Manila, and so are its dates. */
const inDays = (days: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(
    Date.now() + days * 86_400_000,
  );

/** How far the page scrolls sideways, in pixels. */
const sideways = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

const LONG = 'W'.repeat(60);

for (const colorScheme of ['light', 'dark'] as const) {
  test(`shows what is coming and the balance after it, ${colorScheme} at 360px`, async ({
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

    // No account yet: an explanation, not a zero.
    await page.goto('/timeline');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      'Timeline',
    );
    await expect(page.getByRole('main')).toContainText('Add an account');
    await expectNoAxeViolations(page);

    const add = async (table: string, row: object): Promise<string> => {
      const { data, error } = await client
        .from(table)
        .insert({ user_id: userId, currency: 'PHP', ...row })
        .select('id')
        .single<{ id: string }>();
      if (error) throw new Error(`${table}: ${error.message}`);
      return data.id;
    };
    const account_id = await add('accounts', {
      name: 'Wallet',
      type: 'cash',
      opening_balance_minor: 1_000_000,
    });

    // An account and no plans: the balance, and nothing after it.
    await page.reload();
    await expect(page.getByTestId('timeline-today')).toContainText(
      '₱10,000.00',
    );
    await expect(page.getByText('Nothing coming up')).toBeVisible();
    await expectNoAxeViolations(page);

    const pay = await add('transactions', {
      account_id,
      type: 'income',
      amount_minor: 12_345_678_900,
      description: LONG,
      occurred_on: inDays(5),
    });
    await add('recurring_transactions', {
      account_id,
      type: 'expense',
      amount_minor: 1_500_000,
      description: 'Rent',
      frequency: 'yearly',
      start_on: inDays(8),
    });

    await page.reload();
    const events = page.getByTestId('timeline-event');
    await expect(events).toHaveCount(2);
    await expect(events.nth(0)).toContainText('+₱123,456,789.00');
    await expect(events.nth(0).getByTestId('event-balance')).toContainText(
      '₱123,466,789.00',
    );
    await expect(events.nth(1)).toContainText('Repeats');
    await expect(events.nth(1)).toContainText('−₱15,000.00');
    await expect(events.nth(1).getByTestId('event-balance')).toContainText(
      '₱123,451,789.00',
    );
    // Covered, so the verdict is one quiet line, above the chart.
    await expect(page.getByText(/^Good news: future-you/)).toBeVisible();
    await expect(
      page.getByRole('img', { name: /^Projected balance: / }),
    ).toBeVisible();
    await expectNoAxeViolations(page);
    expect(await sideways(page)).toBeLessThanOrEqual(0);

    // A shorter horizon drops what is past it, and Back brings it back.
    await page.getByRole('link', { name: '7 days' }).click();
    await expect(page).toHaveURL(/\/timeline\?horizon=7$/);
    await expect(events).toHaveCount(1);
    await page.goBack();
    await expect(page).toHaveURL(/\/timeline$/);
    await expect(events).toHaveCount(2);

    // Money out only: the rent alone, from the real balance, and said to be
    // a filtered figure. A reload keeps the view.
    await page.getByRole('button', { name: 'Filters' }).click();
    await page.getByLabel('Direction').selectOption('out');
    await expect(page).toHaveURL(/\/timeline\?direction=out$/);
    await expectNoAxeViolations(page);
    await page.reload();
    await expect(events).toHaveCount(1);
    await expect(events.getByTestId('event-balance')).toHaveText(
      /^Filtered balance -₱5,000\.00$/,
    );
    await expect(page.getByRole('note')).toContainText('Filtered view.');
    // The filtered line falls below zero; the whole forecast does not.
    await expect(
      page.getByRole('img', { name: /^Filtered balance: .*below zero on/ }),
    ).toBeVisible();
    await expect(page.getByText(/^Good news: future-you/)).toBeVisible();
    await expectNoAxeViolations(page);
    expect(await sideways(page)).toBeLessThanOrEqual(0);
    await page.getByRole('button', { name: 'Clear all' }).click();
    await expect(page).toHaveURL(/\/timeline$/);
    await expect(events).toHaveCount(2);

    // A one-off event opens its own row, by keyboard.
    await events.nth(0).getByRole('link').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator(`#transaction-${pay}`)).toBeVisible();

    // Without that income the rent is not covered: said, drawn, and linked.
    const { error } = await client.from('transactions').delete().eq('id', pay);
    if (error) throw new Error(error.message);
    await page.goto('/timeline');
    const verdict = page.getByRole('region', { name: /set to go below zero/ });
    await expect(verdict).toContainText(
      'It would be ₱5,000.00 short that day.',
    );
    const chart = page.getByRole('img', { name: /first goes below zero on/ });
    await expect(chart.locator('.recharts-reference-dot')).toBeVisible();
    await page.getByRole('button', { name: 'View as table' }).click();
    await expect(page.getByRole('table')).toContainText('-₱5,000.00');
    await expectNoAxeViolations(page);
    expect(await sideways(page)).toBeLessThanOrEqual(0);
    await verdict.getByRole('link', { name: 'Rent' }).click();
    await expect(page).toHaveURL(/\/settings\/recurring#recurring-/);
    await expect(page.locator('main li[aria-current]')).toContainText('Rent');
  });
}
