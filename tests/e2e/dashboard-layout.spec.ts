import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

import { signInWithClient } from './session';

/**
 * M4-F05: the dashboard's layout and first run against the real stack — the
 * checklist walks spec §30's journey and disappears when done; cash flow
 * and breakdown sit side by side on desktop and stack on a phone.
 */

type Client = Awaited<ReturnType<typeof signInWithClient>>['client'];

function manilaToday(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

async function expectNoAxeViolations(page: Page) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

async function addAccount(client: Client, userId: string): Promise<string> {
  const { data, error } = await client
    .from('accounts')
    .insert({ user_id: userId, name: 'Wallet', type: 'cash', currency: 'PHP' })
    .select('id')
    .single<{ id: string }>();
  if (error) throw new Error(error.message);
  return data.id;
}

async function add(
  client: Client,
  userId: string,
  accountId: string,
  type: 'income' | 'expense',
) {
  const { error } = await client.from('transactions').insert({
    user_id: userId,
    account_id: accountId,
    type,
    amount_minor: type === 'income' ? 4_700_000 : 25_050,
    currency: 'PHP',
    occurred_on: manilaToday(),
  });
  if (error) throw new Error(error.message);
}

const checklist = (page: Page) =>
  page.getByRole('region', { name: 'Let’s get you set up' });

test.describe('dashboard layout and first run', () => {
  test('the checklist follows the journey and then goes away', async ({
    page,
    context,
    baseURL,
  }) => {
    const { client, userId } = await signInWithClient(
      context,
      baseURL ?? 'http://localhost:3000',
    );
    await page.goto('/dashboard');
    await expect(checklist(page)).toContainText('0 of 3 done');
    await expect(
      checklist(page).getByRole('link', { name: 'Create an account' }),
    ).toHaveAttribute('href', '/accounts');
    await expectNoAxeViolations(page);

    const wallet = await addAccount(client, userId);
    await page.reload();
    await expect(checklist(page)).toContainText('1 of 3 done');
    await expect(
      checklist(page).getByRole('button', { name: 'Add your income' }),
    ).toBeVisible();

    await add(client, userId, wallet, 'income');
    await page.reload();
    await expect(checklist(page)).toContainText('2 of 3 done');

    await add(client, userId, wallet, 'expense');
    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      'Dashboard',
    );
    await expect(checklist(page)).toHaveCount(0);
  });

  test('puts breakdown and cash flow side by side on desktop', async ({
    page,
    context,
    baseURL,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const { client, userId } = await signInWithClient(
      context,
      baseURL ?? 'http://localhost:3000',
    );
    const wallet = await addAccount(client, userId);
    await add(client, userId, wallet, 'expense');
    await page.goto('/dashboard');
    const breakdown = await page
      .getByRole('region', { name: 'Where did my money go?' })
      .boundingBox();
    const cashFlow = await page
      .getByRole('region', { name: 'Cash flow', exact: true })
      .boundingBox();
    expect(breakdown && cashFlow).toBeTruthy();
    expect(Math.abs(breakdown!.y - cashFlow!.y)).toBeLessThan(2);
    expect(cashFlow!.x).toBeGreaterThan(breakdown!.x + breakdown!.width - 1);
  });

  test.describe('at 360px', () => {
    test.use({ viewport: { width: 360, height: 740 } });

    test('stacks without horizontal scroll, in both themes', async ({
      page,
      context,
      baseURL,
    }) => {
      const { client, userId } = await signInWithClient(
        context,
        baseURL ?? 'http://localhost:3000',
      );
      const wallet = await addAccount(client, userId);
      await add(client, userId, wallet, 'expense');
      await page.goto('/dashboard');
      const breakdown = await page
        .getByRole('region', { name: 'Where did my money go?' })
        .boundingBox();
      const cashFlow = await page
        .getByRole('region', { name: 'Cash flow', exact: true })
        .boundingBox();
      expect(cashFlow!.y).toBeGreaterThan(breakdown!.y + breakdown!.height - 1);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
      await expectNoAxeViolations(page);

      await page.emulateMedia({ colorScheme: 'dark' });
      await page.reload();
      await expect(page.locator('html')).toHaveClass(/dark/);
      // The theme is set before the page streams in: scan the page itself.
      await expect(
        page.getByRole('region', { name: 'Cash flow', exact: true }),
      ).toBeVisible();
      await expectNoAxeViolations(page);
    });
  });
});
