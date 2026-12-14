import { expect, test, type Page } from '@playwright/test';

import { signInAsNewUser } from './session';

/**
 * M6-B07: spec §31 Q8 ("How much have I saved?") and Q9 ("Am I on track for
 * my savings goal?") end to end, with a fresh user each test and only the
 * UI: create a goal through the dialog, add money through the sheet, and read
 * the card and the dashboard widget. Expected figures are worked out here by
 * hand, not through lib/core.
 */

const plain = (text: string | null) => (text ?? '').replace(/[  ]/g, ' ');

/** Today's Manila month as an index, so stepping months is addition. */
function manilaMonthIndex(): number {
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
  }).format(new Date());
  return Number(today.slice(0, 4)) * 12 + Number(today.slice(5, 7)) - 1;
}

/** `YYYY-MM-DD` for `day` of the month `offset` months from this one. */
function dayOfMonth(offset: number, day: number): string {
  const index = manilaMonthIndex() + offset;
  const y = Math.floor(index / 12);
  const m = (index % 12) + 1;
  return `${String(y)}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** The last day of the month `offset` months from this one. */
function monthEnd(offset: number): string {
  const index = manilaMonthIndex() + offset + 1;
  // Day 0 of the following month.
  return new Date(Date.UTC(Math.floor(index / 12), index % 12, 0))
    .toISOString()
    .slice(0, 10);
}

/** `February 2027` for the month `offset` months from this one. */
function monthLabel(offset: number): string {
  const index = manilaMonthIndex() + offset;
  return new Date(
    Date.UTC(Math.floor(index / 12), index % 12, 1),
  ).toLocaleString('en-US', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

async function addGoal(
  page: Page,
  name: string,
  amount: string,
  targetDate = '',
) {
  await page.getByRole('button', { name: 'Add goal' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a goal' });
  await dialog.getByLabel('Name').fill(name);
  await dialog.getByLabel('Target amount').fill(amount);
  if (targetDate) await dialog.getByLabel(/Target date/).fill(targetDate);
  await dialog.getByRole('button', { name: 'Add goal' }).click();
  await expect(dialog).toBeHidden();
}

async function addMoney(
  page: Page,
  goal: string,
  amount: string,
  occurredOn?: string,
) {
  await page
    .getByRole('listitem', { name: goal, exact: true })
    .getByRole('button', { name: `Add money to ${goal}` })
    .click();
  const sheet = page.getByRole('dialog', { name: `Add to ${goal}` });
  await sheet.getByLabel('Amount').fill(amount);
  if (occurredOn) await sheet.getByLabel('Date').fill(occurredOn);
  await sheet.getByRole('button', { name: 'Add money' }).click();
  await expect(sheet).toBeHidden();
}

test.describe('savings goals (M6-B07, spec §31 Q8 and Q9)', () => {
  test.beforeEach(async ({ context, baseURL }) => {
    await signInAsNewUser(context, baseURL ?? 'http://localhost:3000');
  });

  test('Japan Trip: ₱120,000 in six months, then ₱42,000 saved, on the card and the dashboard', async ({
    page,
  }) => {
    await page.goto('/goals');
    // This month and the next five: six months, so ₱120,000 / 6.
    await addGoal(page, 'Japan Trip', '120,000', monthEnd(5));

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
    // No rate yet, against a date: behind, and the screen reader hears so.
    await expect(card.getByTestId('goal-projected')).toHaveText(
      'Not yet (behind the target date)',
    );

    // Dated last month: the projection reads completed months only, so money
    // put in today would not count toward a rate until next month.
    await addMoney(page, 'Japan Trip', '42,000', dayOfMonth(-1, 15));

    await expect(card.getByTestId('goal-figures')).toHaveText(
      /^₱42,000\.00 \/ ₱120,000\.00$/,
    );
    await expect(card.getByTestId('goal-percent')).toHaveText('35% saved');
    await expect(card.getByRole('progressbar')).toHaveAttribute(
      'aria-valuenow',
      '35',
    );
    // ₱78,000 left at ₱42,000 a month: two more months.
    await expect(card.getByTestId('goal-projected')).toHaveText(monthLabel(2));
    expect(plain(await card.getByTestId('goal-projection').textContent())).toBe(
      `Early days, but roughly ${monthLabel(2)} at ₱42,000.00/month.`,
    );
    // What is left, over what is left of the six months.
    expect(
      plain(await card.getByTestId('goal-required').textContent()),
    ).toMatch(/^₱13,000\.00 a month to reach it by /);

    // The dashboard widget agrees.
    await page.goto('/dashboard');
    const widget = page
      .getByRole('region', { name: 'Savings goals' })
      .getByRole('listitem', { name: 'Japan Trip' });
    await expect(widget.getByTestId('goal-widget-figures')).toHaveText(
      /^₱42,000\.00 \/ ₱120,000\.00$/,
    );
    await expect(widget.getByTestId('goal-widget-percent')).toHaveText('35%');
  });

  test('a goal with nothing added says "not yet" in words, never a date', async ({
    page,
  }) => {
    await page.goto('/goals');
    await addGoal(page, 'Emergency Fund', '100,000');
    const card = page.getByRole('listitem', {
      name: 'Emergency Fund',
      exact: true,
    });
    await expect(card.getByTestId('goal-projected')).toHaveText('Not yet');
    await expect(card.getByTestId('goal-projection')).toHaveText(
      'Not moving right now. Add your first contribution and we’ll project a date.',
    );
    await expect(card.getByTestId('goal-target-date')).toHaveText(
      'No deadline',
    );
  });

  test('money past the target marks the goal reached, and celebrates', async ({
    page,
  }) => {
    await page.goto('/goals');
    await addGoal(page, 'Laptop', '5,000');
    await addMoney(page, 'Laptop', '6,000');

    await expect(
      page.getByText('🎉 You did it! Laptop is fully funded.'),
    ).toBeVisible();
    const reached = page.getByText('Reached (1)');
    await expect(reached).toBeVisible();
    await expect(
      page.getByRole('heading', { name: 'In progress' }),
    ).toHaveCount(0);
    await reached.click();
    const card = page.getByRole('listitem', { name: 'Laptop', exact: true });
    await expect(card.getByTestId('goal-status')).toHaveText('Reached');
    await expect(card.getByTestId('goal-figures')).toHaveText(
      /^₱6,000\.00 \/ ₱5,000\.00$/,
    );
    await expect(card.getByTestId('goal-projection')).toHaveText(
      'Done! You hit ₱5,000.00. 🎉',
    );
  });
});
