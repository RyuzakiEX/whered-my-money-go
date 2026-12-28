import { expect, test } from '@playwright/test';

import { expectedFigures, peso, signInAsDemo } from './demo';

/**
 * M4-B05, spec §31 Q4 — "where did my money go?": against the demo seed,
 * the legend shows each category's exact spending, its percentages sum to
 * exactly 100.00, and clicking a segment lands on the transactions list
 * filtered to that category.
 */

const expected = expectedFigures();
const plain = (text: string | null) => (text ?? '').replace(/[  ]/g, ' ');

test.describe('spending breakdown on the demo seed', () => {
  test.beforeEach(async ({ page, context, baseURL }) => {
    // While the donut animates, other slices pass under the point clicked.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await signInAsDemo(context, baseURL);
    await page.goto('/dashboard');
  });

  test('the legend is exact and sums to 100%', async ({ page }) => {
    const legend = page.getByRole('list', { name: 'Categories' });
    const items = legend.getByRole('listitem');
    await expect(items).toHaveCount(expected.byCategory.size);

    let totalBps = 0;
    for (const item of await items.all()) {
      const text = plain(await item.textContent());
      // The share column: `36.92%`.
      const share = plain(
        await item.locator('span', { hasText: /^\d+\.\d{2}%$/ }).textContent(),
      );
      const match = /^(\d+)\.(\d{2})%$/.exec(share);
      expect(match, share).not.toBeNull();
      totalBps += Number(match![1]) * 100 + Number(match![2]);
      const name = [...expected.byCategory.keys()].find((n) =>
        text.startsWith(n),
      );
      expect(name, text).toBeDefined();
      expect(text).toContain(peso(expected.byCategory.get(name!)!));
    }
    expect(totalBps).toBe(10_000);
  });

  test('clicking a segment lands on its filtered transactions', async ({
    page,
  }) => {
    const largest = [...expected.byCategory.entries()].sort(
      (a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1),
    )[0]!;
    expect(largest[0]).not.toBe('Uncategorised');
    const donut = page.getByRole('img', { name: /^Spending by category,/ });
    await expect(donut).toHaveAttribute(
      'aria-label',
      new RegExp(`the largest is ${largest[0]},`),
    );
    await expect(donut.locator('.recharts-sector').first()).toBeVisible();
    // Recharts draws the first (largest) slice counter-clockwise from three
    // o'clock: click on the ring just above that point, not the box's
    // centre, which is the donut's hole.
    // Unlike locator.click, a mouse click does not scroll to its target.
    await donut.scrollIntoViewIfNeeded();
    const box = (await donut.boundingBox())!;
    const side = Math.min(box.width, box.height);
    await expect(async () => {
      await page.mouse.click(
        box.x + box.width / 2 + side * 0.4,
        box.y + box.height / 2 - side * 0.04,
      );
      await expect(page).toHaveURL(
        /\/transactions\?category=[^&]+&range=this-month$/,
        { timeout: 2_000 },
      );
    }).toPass();
    const chips = page.getByRole('main').locator('li');
    await expect(chips.first()).toContainText(largest[0]);
  });
});
