import { randomUUID } from 'node:crypto';

import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

import { signInWithClient } from './session';

/**
 * M3-F02: the transactions list against the real stack. Rows are seeded as
 * the signed-in user through RLS, because the Add Transaction sheet arrives
 * in M3-F01; the record-and-find story through the UI is M3-B10.
 *
 * Dates are relative to the real today in Asia/Manila (the profile default),
 * so "scheduled" means what it will mean to a user.
 */

function manilaDate(offsetDays: number): string {
  const now = new Date(Date.now() + offsetDays * 86_400_000);
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

async function expectNoAxeViolations(page: Page) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

async function seed(
  client: Awaited<ReturnType<typeof signInWithClient>>['client'],
  userId: string,
  extraOlder = 0,
) {
  const accounts = await client
    .from('accounts')
    .insert([
      { user_id: userId, name: 'Wallet', type: 'cash', currency: 'PHP' },
      { user_id: userId, name: 'Bank', type: 'bank', currency: 'PHP' },
    ])
    .select('id, name');
  if (accounts.error) throw new Error(accounts.error.message);
  const wallet = accounts.data.find((a) => a.name === 'Wallet')!.id;
  const bank = accounts.data.find((a) => a.name === 'Bank')!.id;
  const food = await client
    .from('categories')
    .select('id')
    .eq('name', 'Food')
    .single();
  if (food.error) throw new Error(food.error.message);

  const base = { user_id: userId, currency: 'PHP' };
  const group = randomUUID();
  const rows = [
    {
      ...base,
      account_id: bank,
      type: 'income' as const,
      amount_minor: 4_700_000,
      occurred_on: manilaDate(-1),
      description: 'Salary',
    },
    {
      ...base,
      account_id: wallet,
      category_id: food.data.id,
      type: 'expense' as const,
      amount_minor: 25_050,
      occurred_on: manilaDate(0),
      description: 'Lunch',
    },
    {
      ...base,
      account_id: wallet,
      type: 'expense' as const,
      amount_minor: 1_500_000,
      occurred_on: manilaDate(10),
      description: 'Rent',
    },
    {
      ...base,
      account_id: bank,
      type: 'transfer' as const,
      amount_minor: 100_000,
      occurred_on: manilaDate(-2),
      description: 'To wallet',
      transfer_group_id: group,
      transfer_direction: 'out' as const,
    },
    {
      ...base,
      account_id: wallet,
      type: 'transfer' as const,
      amount_minor: 100_000,
      occurred_on: manilaDate(-2),
      description: 'To wallet',
      transfer_group_id: group,
      transfer_direction: 'in' as const,
    },
    ...Array.from({ length: extraOlder }, (_, i) => ({
      ...base,
      account_id: wallet,
      type: 'expense' as const,
      amount_minor: 100 + i,
      occurred_on: manilaDate(-30 - i),
      description: `Older ${String(i + 1)}`,
    })),
  ];
  const { error } = await client.from('transactions').insert(rows);
  if (error) throw new Error(error.message);
}

test.describe('transactions list', () => {
  test('shows the empty state for a new user', async ({
    page,
    context,
    baseURL,
  }) => {
    await signInWithClient(context, baseURL ?? 'http://localhost:3000');
    await page.goto('/transactions');
    await expect(
      page.getByRole('heading', { name: 'Nothing here yet' }),
    ).toBeVisible();
    await expectNoAxeViolations(page);
  });

  test('lists signed rows by day, scheduled ones first', async ({
    page,
    context,
    baseURL,
  }) => {
    const { client, userId } = await signInWithClient(
      context,
      baseURL ?? 'http://localhost:3000',
    );
    await seed(client, userId);
    await page.goto('/transactions');

    const lunch = page
      .getByRole('main')
      .getByRole('listitem')
      .filter({ hasText: 'Lunch' });
    await expect(lunch).toContainText('−₱250.50');
    await expect(lunch).toContainText('Food');
    await expect(lunch).toContainText('Wallet');
    await expect(
      page
        .getByRole('main')
        .getByRole('listitem')
        .filter({ hasText: 'Salary' }),
    ).toContainText('+₱47,000.00');
    // Both legs of the transfer, each signed for its own account.
    const legs = page
      .getByRole('main')
      .getByRole('listitem')
      .filter({ hasText: 'To wallet' });
    await expect(legs).toHaveCount(2);

    // The first day on the page is the scheduled one, marked as such.
    const firstDay = page.getByRole('main').getByRole('region').first();
    await expect(firstDay).toContainText('Rent');
    await expect(firstDay).toContainText('Scheduled');
    await expectNoAxeViolations(page);
  });

  test('loads more past the first page of 50', async ({
    page,
    context,
    baseURL,
  }) => {
    const { client, userId } = await signInWithClient(
      context,
      baseURL ?? 'http://localhost:3000',
    );
    await seed(client, userId, 50);
    await page.goto('/transactions');
    // 55 rows in all: the oldest five are on the second page.
    await expect(page.getByText('Older 50', { exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Load more' }).click();
    await expect(page.getByText('Older 50', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Load more' })).toHaveCount(
      0,
    );
    await expect(page.getByRole('main').getByRole('listitem')).toHaveCount(55);
  });

  test.describe('at 360px', () => {
    test.use({ viewport: { width: 360, height: 740 } });

    test('fits without horizontal scroll and is axe-clean', async ({
      page,
      context,
      baseURL,
    }) => {
      const { client, userId } = await signInWithClient(
        context,
        baseURL ?? 'http://localhost:3000',
      );
      await seed(client, userId);
      await page.goto('/transactions');
      await expect(
        page
          .getByRole('main')
          .getByRole('listitem')
          .filter({ hasText: 'Lunch' }),
      ).toBeVisible();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
      await expectNoAxeViolations(page);
    });
  });
});
