import type { SupabaseClient } from '@supabase/supabase-js';
import { expect, test, type Page } from '@playwright/test';

import { signInWithClient } from './session';

/**
 * M8-B08, spec §31 Q6: "What bills are coming up?" Spec §10's own example,
 * to the centavo, then the three ways a forecast goes wrong: a shortfall
 * nobody mentions, a bill paid early that is counted again, and a rule on the
 * 31st that drifts after February.
 *
 * Spec §10's dates are fixed days of a month, and the app's today is the real
 * one. They are kept as the same distances from each other, with the 10th six
 * days from now, so the example holds on any day the suite runs.
 */

/** A new profile is in Manila, and so are its dates. */
const inDays = (days: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(
    Date.now() + days * 86_400_000,
  );

/** As the page writes a date: "Sat, Jan 2, 2027". */
const shown = (date: string) =>
  new Intl.DateTimeFormat('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${date}T00:00:00Z`));

/** Adds rows for this user, all on one account. */
async function seedAccount(
  { client, userId }: { client: SupabaseClient; userId: string },
  openingMinor: number,
) {
  const insert = async (table: string, row: object): Promise<string> => {
    const { data, error } = await client
      .from(table)
      .insert({ user_id: userId, currency: 'PHP', ...row })
      .select('id')
      .single<{ id: string }>();
    if (error) throw new Error(`${table}: ${error.message}`);
    return data.id;
  };
  const account_id = await insert('accounts', {
    name: 'Payroll Bank',
    type: 'bank',
    opening_balance_minor: openingMinor,
  });
  type Type = 'income' | 'expense';
  return {
    rule: (
      description: string,
      type: Type,
      amount_minor: number,
      start_on: string,
    ) =>
      insert('recurring_transactions', {
        account_id,
        description,
        type,
        amount_minor,
        frequency: 'monthly',
        start_on,
      }),
    once: (
      description: string,
      type: Type,
      amount_minor: number,
      occurred_on: string,
      link: object = {},
    ) =>
      insert('transactions', {
        account_id,
        description,
        type,
        amount_minor,
        occurred_on,
        ...link,
      }),
  };
}

const events = (page: Page) => page.getByTestId('timeline-event');

test('reproduces spec §10: five events in order, each with its balance', async ({
  page,
  context,
  baseURL,
}) => {
  const add = await seedAccount(
    await signInWithClient(context, baseURL ?? 'http://localhost:3000'),
    4_200_000,
  );
  // Out of order, so the order on the page is the app's own.
  await add.rule('Internet', 'expense', 180_000, inDays(21));
  await add.once('Freelance', 'income', 1_200_000, inDays(16));
  await add.rule('Rent', 'expense', 1_500_000, inDays(8));
  await add.once('Credit Card', 'expense', 850_000, inDays(11));
  await add.rule('Salary', 'income', 3_500_000, inDays(6));

  await page.goto('/timeline');
  await expect(page.getByTestId('timeline-today')).toContainText('₱42,000.00');
  await expect(events(page).getByTestId('event-label')).toHaveText([
    'Salary',
    'Rent',
    'Credit Card',
    'Freelance',
    'Internet',
  ]);
  await expect(events(page).getByTestId('event-amount')).toHaveText([
    /^\+₱35,000\.00/,
    /^−₱15,000\.00/,
    /^−₱8,500\.00/,
    /^\+₱12,000\.00/,
    /^−₱1,800\.00/,
  ]);
  await expect(events(page).getByTestId('event-balance')).toHaveText([
    'Balance ₱77,000.00',
    'Balance ₱62,000.00',
    'Balance ₱53,500.00',
    'Balance ₱65,500.00',
    'Balance ₱63,700.00',
  ]);
  await expect(
    page.getByTestId('timeline-day').getByRole('heading'),
  ).toHaveText([6, 8, 11, 16, 21].map((days) => shown(inDays(days))));
  await expect(page.getByText(/^Good news: future-you/)).toBeVisible();
  await expect(page.getByText(/below zero/)).toHaveCount(0);

  await page.getByRole('link', { name: '7 days' }).click();
  await expect(events(page)).toHaveCount(1);
  await expect(events(page)).toContainText('Salary');

  // The same bills, soonest first, without leaving the dashboard.
  await page.goto('/dashboard');
  const widget = page.getByRole('region', { name: 'Upcoming expenses' });
  await expect(widget.getByRole('listitem')).toContainText([
    'Rent',
    'Credit Card',
    'Internet',
  ]);
  await widget.getByRole('link', { name: 'See the timeline' }).click();
  await expect(events(page)).toHaveCount(5);
});

test('names the day the money runs out, and what to look at', async ({
  page,
  context,
  baseURL,
}) => {
  const add = await seedAccount(
    await signInWithClient(context, baseURL ?? 'http://localhost:3000'),
    1_000_000,
  );
  // Covered at first, and again by the end: only the middle is short.
  await add.once('Groceries', 'expense', 200_000, inDays(3));
  await add.rule('Rent', 'expense', 1_500_000, inDays(8));
  // Lower still a day later: the day named is the first, not the worst.
  await add.once('Water', 'expense', 100_000, inDays(9));
  await add.rule('Salary', 'income', 3_500_000, inDays(10));

  await page.goto('/timeline');
  const verdict = page.getByRole('region', {
    name: `Your balance is set to go below zero on ${shown(inDays(8))}`,
  });
  await expect(verdict).toContainText(
    `At the lowest point, ${shown(inDays(9))}, it would be ₱8,000.00 short.`,
  );
  await expect(events(page).getByTestId('event-balance')).toHaveText([
    'Balance ₱8,000.00',
    'Balance -₱7,000.00',
    'Balance -₱8,000.00',
    'Balance ₱27,000.00',
  ]);
  await verdict.getByRole('link', { name: 'Rent' }).click();
  await expect(page).toHaveURL(/\/settings\/recurring#recurring-/);
  await expect(page.locator('main li[aria-current]')).toContainText('Rent');
});

test('shows a bill paid early once', async ({ page, context, baseURL }) => {
  const add = await seedAccount(
    await signInWithClient(context, baseURL ?? 'http://localhost:3000'),
    5_000_000,
  );
  // Rent's payment is scheduled ahead of its due date; Gym's is already made.
  // Both are due over a month after they are paid, so never in the same month.
  const rent = await add.rule('Rent', 'expense', 1_500_000, inDays(40));
  const gym = await add.rule('Gym', 'expense', 100_000, inDays(35));
  await add.once('Rent', 'expense', 1_500_000, inDays(4), {
    recurring_transaction_id: rent,
    recurring_occurrence_on: inDays(40),
  });
  await add.once('Gym', 'expense', 100_000, inDays(0), {
    recurring_transaction_id: gym,
    recurring_occurrence_on: inDays(35),
  });

  await page.goto('/timeline?horizon=60');
  await expect(page.getByTestId('timeline-today')).toContainText('₱49,000.00');
  await expect(events(page)).toHaveCount(1);
  await expect(events(page)).toContainText('Rent');
  await expect(events(page).getByTestId('event-balance')).toHaveText(
    'Balance ₱34,000.00',
  );
  await expect(
    page.getByTestId('timeline-day').getByRole('heading'),
  ).toHaveText(shown(inDays(4)));
});

test('previews a rule on the 31st as Feb 28, then Mar 31', async ({
  page,
  context,
  baseURL,
}) => {
  await seedAccount(
    await signInWithClient(context, baseURL ?? 'http://localhost:3000'),
    1_000_000,
  );
  await page.goto('/settings/recurring');
  await page.getByRole('button', { name: 'Add recurring' }).click();
  // 2035 is not a leap year, and is far enough ahead on any day this runs.
  await page.getByRole('dialog').getByLabel('Starts on').fill('2035-01-31');
  await expect(
    page.getByTestId('occurrence-preview').getByRole('listitem'),
  ).toHaveText([
    'Wed, Jan 31, 2035',
    'Wed, Feb 28, 2035',
    'Sat, Mar 31, 2035',
    'Mon, Apr 30, 2035',
    'Thu, May 31, 2035',
  ]);
});
