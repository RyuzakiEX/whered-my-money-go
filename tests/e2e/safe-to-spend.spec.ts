import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

import { signInWithClient } from './session';

/**
 * M7-B07, proving spec §31 Q5: "How much can I safely spend?" Spec §9's own
 * numbers, through the real database: ₱42,000 + ₱15,000 − ₱18,500 − ₱10,000
 * − ₱5,000 = ₱23,500.
 */

type Client = Awaited<ReturnType<typeof signInWithClient>>['client'];

const dayIn = (timeZone: string, at: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone }).format(at);

/**
 * A zone where tomorrow is still this month, so "later this month" exists on
 * any day the suite runs. The two are 25 hours apart: when one is on its last
 * day of the month, the other is not.
 */
function calendar(): { timezone: string; tomorrow: string } {
  const now = Date.now();
  for (const timezone of ['Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
    const today = dayIn(timezone, now);
    const tomorrow = dayIn(timezone, now + 86_400_000);
    if (today.slice(0, 7) === tomorrow.slice(0, 7))
      return { timezone, tomorrow };
  }
  throw new Error('no zone has a day left in its month');
}

async function setUp(client: Client, userId: string) {
  const { timezone, tomorrow } = calendar();
  const { error } = await client
    .from('profiles')
    .update({ timezone })
    .eq('id', userId);
  if (error) throw new Error(error.message);
  const add = async (table: string, row: object): Promise<string> => {
    const result = await client
      .from(table)
      .insert({ user_id: userId, currency: 'PHP', ...row })
      .select('id')
      .single<{ id: string }>();
    if (result.error) throw new Error(`${table}: ${result.error.message}`);
    return result.data.id;
  };
  return {
    account: (name: string, type: string, opening_balance_minor: number) =>
      add('accounts', { name, type, opening_balance_minor }),
    schedule: (
      account_id: string,
      type: 'income' | 'expense',
      amount_minor: number,
      description: string,
    ) =>
      add('transactions', {
        account_id,
        type,
        amount_minor,
        description,
        occurred_on: tomorrow,
      }),
    goal: (name: string, monthly_target_minor: number) =>
      add('goals', {
        name,
        monthly_target_minor,
        target_amount_minor: 10_000_000,
      }),
  };
}

const card = (page: Page) =>
  page.getByRole('region', { name: 'Safe to Spend', exact: true });
const figure = (page: Page) => page.getByTestId('safe-to-spend-figure');

async function openBreakdown(page: Page) {
  await card(page)
    .getByRole('button', { name: /worked out/ })
    .click();
  return page.getByRole('dialog', { name: /worked out/ });
}

async function expectNoAxeViolations(page: Page) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

test('spec §9 reproduces exactly, and every line can be checked', async ({
  page,
  context,
  baseURL,
}) => {
  const { client, userId } = await signInWithClient(
    context,
    baseURL ?? 'http://localhost:3000',
  );
  const seed = await setUp(client, userId);
  const bank = await seed.account('Bank', 'bank', 4_000_000);
  const wallet = await seed.account('Wallet', 'cash', 200_000);
  const creditCard = await seed.account('Card', 'credit_card', 0);
  await seed.schedule(bank, 'income', 1_500_000, 'Salary');
  await seed.schedule(bank, 'expense', 1_200_000, 'Rent');
  const power = await seed.schedule(wallet, 'expense', 650_000, 'Electricity');
  await seed.schedule(creditCard, 'expense', 500_000, 'Card minimum');
  const goal = await seed.goal('Emergency Fund', 1_000_000);

  await page.goto('/dashboard');
  await expect(figure(page)).toHaveText('₱23,500.00');
  await expect(card(page)).toContainText('Comfortable');

  const drawer = await openBreakdown(page);
  for (const [term, amount] of [
    ['currentBalance', '₱42,000.00'],
    ['expectedIncome', '₱15,000.00'],
    ['upcomingExpenses', '₱18,500.00'],
    ['plannedSavings', '₱10,000.00'],
    ['debtPayments', '₱5,000.00'],
  ] as const) {
    await expect(
      drawer.getByTestId(`term-${term}`).getByRole('cell'),
    ).toHaveText(amount);
  }
  await expect(drawer.getByTestId('breakdown-total')).toHaveText('₱23,500.00');

  // A scheduled bill leads to its own row, marked among that day's others.
  await drawer.getByRole('button', { name: /Upcoming expenses/ }).click();
  await drawer.getByRole('link', { name: /Electricity/ }).click();
  await expect(page).toHaveURL(new RegExp(`#transaction-${power}$`));
  const marked = page.getByRole('main').locator('li[aria-current]');
  await expect(marked).toHaveCount(1);
  await expect(marked).toContainText('Electricity');
  await expect(marked).toBeInViewport();

  // A goal leads to its card.
  await page.goto('/dashboard');
  const again = await openBreakdown(page);
  await again.getByRole('button', { name: /Planned savings/ }).click();
  await again.getByRole('link', { name: 'Emergency Fund' }).click();
  await expect(page).toHaveURL(new RegExp(`/goals#goal-${goal}$`));
  await expect(page.locator(`[id="goal-${goal}"]`)).toBeInViewport();

  // Spending ₱2,000 now leaves ₱21,500.
  await page.goto('/dashboard');
  await page
    .getByRole('button', { name: 'Add Transaction' })
    .filter({ visible: true })
    .first()
    .click();
  const sheet = page.getByRole('dialog', { name: 'Add a transaction' });
  await sheet.getByLabel('Amount').fill('2,000');
  await sheet.getByLabel('Account').selectOption({ label: 'Wallet (PHP)' });
  await sheet.getByLabel('Category').selectOption({ label: 'Food' });
  await sheet.getByRole('button', { name: 'Add transaction' }).click();
  await expect(figure(page)).toHaveText('₱21,500.00');
});

test('being short is said plainly, with what is coming up', async ({
  page,
  context,
  baseURL,
}) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const { client, userId } = await signInWithClient(
    context,
    baseURL ?? 'http://localhost:3000',
  );
  const seed = await setUp(client, userId);
  const wallet = await seed.account('Wallet', 'cash', 100_000);
  await seed.schedule(wallet, 'expense', 300_000, 'Rent');

  await page.goto('/dashboard');
  await expect(figure(page)).toHaveText('-₱2,000.00');
  await expect(card(page)).toContainText('Nothing to spare');
  await expect(card(page)).toContainText('in case something can wait');
  await expectNoAxeViolations(page);

  // The first-run note goes, and stays gone after a reload.
  await expect(card(page).getByRole('note')).toBeVisible();
  await card(page).getByRole('button', { name: 'Got it' }).click();
  await expect(card(page).getByRole('note')).toHaveCount(0);
  // It hides at once; the cookie follows with the action's answer.
  await expect
    .poll(async () =>
      (await page.context().cookies()).some((c) => c.name === 'sts-explained'),
    )
    .toBe(true);
  await page.reload();
  await expect(figure(page)).toBeVisible();
  await expect(card(page).getByRole('note')).toHaveCount(0);

  await card(page).getByRole('link', { name: 'See what’s coming up' }).click();
  await expect(page).toHaveURL(/\/timeline$/);
  const events = page.getByTestId('timeline-event');
  await expect(events).toHaveCount(1);
  await expect(events).toContainText('Rent');
  await expect(events.getByTestId('event-balance')).toContainText('-₱2,000.00');
});

test('leaving an account out lowers the figure by its balance', async ({
  page,
  context,
  baseURL,
}) => {
  const { client, userId } = await signInWithClient(
    context,
    baseURL ?? 'http://localhost:3000',
  );
  const seed = await setUp(client, userId);
  await seed.account('Wallet', 'cash', 1_000_000);
  const rainy = await seed.account('Rainy day', 'bank', 700_000);

  await page.goto('/dashboard');
  await expect(figure(page)).toHaveText('₱17,000.00');

  await page.goto(`/accounts/${rainy}`);
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit Rainy day' });
  await dialog.locator('#excludeFromSafeToSpend').check();
  await dialog.getByRole('button', { name: 'Save changes' }).click();
  await expect(dialog).toBeHidden();

  await page.goto('/dashboard');
  await expect(figure(page)).toHaveText('₱10,000.00');
});
