import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

import { animationsDone } from './animations';
import { signInWithClient } from './session';

/**
 * M6-F02 against the real stack, with a fresh user each test: add a goal
 * through the dialog, watching the required monthly contribution update as
 * the amount and date are typed; a second goal with the same name is refused
 * on the name field; edit it; delete it after a confirmation naming the goal
 * and its contribution count. Keyboard: focus is trapped in the dialog and
 * returns to its trigger. The contribution flow is M6-B07's goals.spec.ts.
 */

const plain = (text: string | null) => (text ?? '').replace(/[  ]/g, ' ');

/** The last day of the Manila month `ahead` months from now: `monthsUntil` = ahead + 1. */
function monthEndAhead(ahead: number): string {
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
  }).format(new Date());
  const index =
    Number(today.slice(0, 4)) * 12 + Number(today.slice(5, 7)) + ahead;
  // Day 0 of the following month is the last day of this one.
  const end = new Date(Date.UTC(Math.floor(index / 12), index % 12, 0));
  return end.toISOString().slice(0, 10);
}

async function expectNoAxeViolations(page: Page) {
  await animationsDone(page);
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
}

test.describe('goal dialog (M6-F02)', () => {
  test('adds, edits and deletes a goal, with the commitment shown live', async ({
    page,
    context,
    baseURL,
  }) => {
    const { client, userId } = await signInWithClient(
      context,
      baseURL ?? 'http://localhost:3000',
    );

    await page.goto('/goals');
    const add = page.getByRole('button', { name: 'Add goal' });
    await add.click();
    const dialog = page.getByRole('dialog', { name: 'Add a goal' });
    await expect(dialog).toBeVisible();
    await expectNoAxeViolations(page);

    const plan = dialog.getByTestId('goal-plan');
    await dialog.getByLabel('Name').fill('Japan Trip');
    await dialog.getByLabel('Target amount').fill('120,000');
    await expect(plan).toHaveText(
      'No deadline: put in what you can, when you can.',
    );
    // This month and the next five: six months.
    await dialog.getByLabel(/Target date/).fill(monthEndAhead(5));
    await expect(plan).toHaveText(/^₱20,000\.00 a month to reach it by /);
    await dialog.getByLabel('Target amount').fill('60,000');
    await expect(plan).toHaveText(/^₱10,000\.00 a month to reach it by /);
    await dialog.getByLabel('Target amount').fill('120,000');
    await dialog.getByRole('button', { name: 'Add goal' }).click();
    await expect(dialog).toBeHidden();

    const card = page.getByRole('listitem', {
      name: 'Japan Trip',
      exact: true,
    });
    await expect(card.getByTestId('goal-figures')).toHaveText(
      /^₱0\.00 \/ ₱120,000\.00$/,
    );
    expect(
      plain(await card.getByTestId('goal-required').textContent()),
    ).toMatch(/^₱20,000\.00 a month to reach it by /);

    // The same name again is refused on the name field.
    await add.click();
    const again = page.getByRole('dialog', { name: 'Add a goal' });
    await again.getByLabel('Name').fill('japan trip');
    await again.getByLabel('Target amount').fill('1,000');
    await again.getByRole('button', { name: 'Add goal' }).click();
    await expect(
      again.getByText(/already have a goal with this name/),
    ).toBeVisible();
    await expect(again.getByLabel('Name')).toBeFocused();
    await page.keyboard.press('Escape');
    // While it closes, the dialog's own "Add goal" button matches `add` too.
    await expect(again).toBeHidden();
    await expect(add).toBeFocused();

    // Edit: a later date asks for less each month.
    await card.getByRole('button', { name: 'Edit Japan Trip' }).click();
    const edit = page.getByRole('dialog', { name: 'Edit Japan Trip' });
    await edit.getByLabel(/Target date/).fill(monthEndAhead(11));
    await expect(edit.getByTestId('goal-plan')).toHaveText(
      /^₱10,000\.00 a month to reach it by /,
    );
    await edit.getByRole('button', { name: 'Save changes' }).click();
    await expect(edit).toBeHidden();
    await expect(card.getByTestId('goal-required')).toHaveText(
      /^₱10,000\.00 a month/,
    );

    // Two contributions, so the confirmation has a count to name.
    const { data: goal, error: goalError } = await client
      .from('goals')
      .select('id')
      .eq('user_id', userId)
      .single<{ id: string }>();
    if (goalError) throw new Error(goalError.message);
    const { error } = await client.from('goal_contributions').insert(
      [1_000_00, 2_000_00].map((amount_minor) => ({
        user_id: userId,
        goal_id: goal.id,
        amount_minor,
        currency: 'PHP',
        occurred_on: '2026-01-15',
      })),
    );
    if (error) throw new Error(error.message);
    await page.reload();

    await card.getByRole('button', { name: 'Delete Japan Trip' }).click();
    const confirm = page.getByRole('alertdialog', {
      name: 'Delete Japan Trip?',
    });
    await expect(confirm).toContainText(
      'Its 2 contributions will be deleted with it.',
    );
    await expect(
      confirm.getByRole('button', { name: 'Keep it' }),
    ).toBeFocused();
    await expectNoAxeViolations(page);
    await confirm.getByRole('button', { name: 'Delete goal' }).click();
    await expect(confirm).toBeHidden();
    await expect(
      page.getByRole('listitem', { name: 'Japan Trip', exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole('heading', { name: 'No goals yet' }),
    ).toBeVisible();
  });

  test('keeps keyboard focus inside the dialog', async ({
    page,
    context,
    baseURL,
  }) => {
    await signInWithClient(context, baseURL ?? 'http://localhost:3000');
    await page.goto('/goals');
    const add = page.getByRole('button', { name: 'Add goal' });
    await add.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    for (let i = 0; i < 8; i += 1) {
      await page.keyboard.press('Tab');
      expect(
        await dialog.evaluate((el) => el.contains(document.activeElement)),
      ).toBe(true);
    }
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(add).toBeFocused();
  });

  test.describe('at 360px', () => {
    test.use({ viewport: { width: 360, height: 740 } });

    test('the dialog is a bottom sheet that fits, axe-clean in dark', async ({
      page,
      context,
      baseURL,
    }) => {
      await signInWithClient(context, baseURL ?? 'http://localhost:3000');
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.goto('/goals');
      await page.getByRole('button', { name: 'Add goal' }).click();
      const dialog = page.getByRole('dialog', { name: 'Add a goal' });
      await expect(dialog).toBeVisible();
      const box = await dialog.boundingBox();
      expect(box?.width ?? 999).toBeLessThanOrEqual(360);
      await expectNoAxeViolations(page);
    });
  });
});
