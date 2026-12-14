import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

import { DEMO_GOALS } from '../../scripts/seed-demo/generate.mjs';

import { peso, signInAsDemo } from './demo';

/**
 * M6-F01 against the demo seed: each goal card shows saved / target and the
 * whole percent, worked out here from the generator's own rows (every
 * contribution is dated in a past month, so all of them count); the page is
 * axe-clean and fits 360px in both themes. Read-only: the demo user is
 * shared, so nothing here writes. The write flows are M6-B07's goals.spec.ts.
 */

const plain = (text: string | null) => (text ?? '').replace(/[  ]/g, ' ');

async function expectNoAxeViolations(page: Page) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

const card = (page: Page, name: string) =>
  page.getByRole('listitem', { name, exact: true });

test.describe('goals page on the demo seed', () => {
  test.beforeEach(async ({ context, baseURL }) => {
    await signInAsDemo(context, baseURL);
  });

  test('shows each goal as saved / target with its percent', async ({
    page,
  }) => {
    await page.goto('/goals');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Goals');
    for (const goal of DEMO_GOALS) {
      const saved = goal.monthlyMinor * goal.monthsContributed;
      const percent = Math.floor((saved * 100) / goal.targetAmountMinor);
      const item = card(page, goal.name);
      expect(plain(await item.getByTestId('goal-figures').textContent())).toBe(
        `${peso(saved)} / ${peso(goal.targetAmountMinor)}`,
      );
      await expect(item.getByTestId('goal-percent')).toHaveText(
        `${String(percent)}% saved`,
      );
      await expect(item.getByRole('progressbar')).toHaveAttribute(
        'aria-valuenow',
        String(percent),
      );
      await expect(item.getByTestId('goal-projected')).not.toBeEmpty();
      if (goal.monthsAhead === null) {
        await expect(item.getByTestId('goal-target-date')).toHaveText(
          'No deadline',
        );
      } else {
        await expect(item.getByTestId('goal-target-date')).not.toHaveText(
          'No deadline',
        );
      }
    }
  });

  test.describe('at 360px', () => {
    test.use({ viewport: { width: 360, height: 740 } });

    test('fits without horizontal scroll and is axe-clean, in both themes', async ({
      page,
    }) => {
      const first = DEMO_GOALS[0]?.name ?? '';
      await page.goto('/goals');
      await expect(card(page, first)).toBeVisible();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
      await expectNoAxeViolations(page);

      await page.emulateMedia({ colorScheme: 'dark' });
      await page.reload();
      await expect(page.locator('html')).toHaveClass(/dark/);
      await expect(card(page, first)).toBeVisible();
      await expectNoAxeViolations(page);
    });
  });
});
