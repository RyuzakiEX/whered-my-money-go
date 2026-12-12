import { expect, test } from '@playwright/test';

import { DEMO_BUDGETS } from '../../scripts/seed-demo/generate.mjs';

import { expectedFigures, peso, signInAsDemo } from './demo';

/**
 * M5-F03 against the demo seed: the dashboard's budget-health widget raises
 * Housing (always over budget in the seed, M5-B01) in the exceeded voice,
 * first, with the exact figure worked out in demo.ts, and links to the budget
 * page. Read-only: the demo user is shared.
 */

const expected = expectedFigures();
const plain = (text: string | null) => (text ?? '').replace(/[  ]/g, ' ');

test.describe('budget health on the demo seed', () => {
  test.beforeEach(async ({ context, baseURL }) => {
    await signInAsDemo(context, baseURL);
  });

  test('raises Housing first, factually, and links to the budget page', async ({
    page,
  }) => {
    const spent = expected.byCategory.get('Housing') ?? 0;
    const limit =
      DEMO_BUDGETS.find((b) => b.category[0] === 'Housing')?.amountMinor ?? 0;
    expect(spent).toBeGreaterThan(limit);

    await page.goto('/dashboard');
    const widget = page.getByRole('region', { name: 'Budget health' });
    const first = widget.getByRole('listitem').first();
    expect(plain(await first.textContent())).toContain(
      `You spent ${peso(spent)} on Housing. We won’t judge.`,
    );
    await expect(first).toContainText('Over budget');
    await first.getByRole('link', { name: 'See the Housing budget' }).click();
    await expect(page).toHaveURL(/\/budget$/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Budget');
  });
});
