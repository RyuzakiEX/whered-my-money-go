// @vitest-environment jsdom
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import RecurringPage from '@/app/(app)/settings/recurring/page';
import { toCalendarDate } from '@/lib/core/dates/calendar-date';
import type { RecurringListItem, RecurringTransaction } from '@/lib/core/types';
import { RECURRING_MESSAGES } from '@/lib/validation/recurring';

/**
 * M8-F04: the recurring page, its form with the live preview of dates, and
 * pause, resume and delete. The date math itself is lib/core's.
 */

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast }));
const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh }),
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));
const reads = vi.hoisted(() => ({
  listRecurring: vi.fn(),
  listAccounts: vi.fn(),
  listCategories: vi.fn(),
}));
vi.mock('@/lib/server/queries/recurring', () => reads);
vi.mock('@/lib/server/queries/accounts', () => reads);
vi.mock('@/lib/server/queries/categories', () => reads);
const actions = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
  pause: vi.fn(),
  resume: vi.fn(),
  remove: vi.fn(),
}));
vi.mock('@/app/(app)/settings/recurring/actions', () => actions);

const RULE = '00000000-0000-4000-8000-0000000000a1';
const WALLET = '00000000-0000-4000-8000-0000000000b1';
const DOLLARS = '00000000-0000-4000-8000-0000000000b2';
const HOUSING = '00000000-0000-4000-8000-0000000000c1';
const PAY = '00000000-0000-4000-8000-0000000000c2';
const TODAY = '2027-01-02';
const d = toCalendarDate;

function item(
  over: Partial<Omit<RecurringListItem, 'rule' | 'account'>> & {
    rule?: Partial<RecurringTransaction>;
    account?: Partial<RecurringListItem['account']>;
  } = {},
): RecurringListItem {
  return {
    label: 'Rent',
    category: { id: HOUSING, name: 'Housing' },
    nextUnpaidOn: d('2027-01-31'),
    hasPayments: false,
    ...over,
    account: {
      name: 'Wallet',
      currency: 'PHP',
      archived: false,
      excludeFromSafeToSpend: false,
      ...over.account,
    },
    rule: {
      id: RULE,
      accountId: WALLET,
      categoryId: HOUSING,
      type: 'expense',
      amountMinor: 1_500_000,
      currency: 'PHP',
      description: 'Rent',
      frequency: 'monthly',
      startOn: d('2026-01-31'),
      endOn: null,
      nextOn: null,
      isActive: true,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
      ...over.rule,
    },
  };
}

const list = (...items: RecurringListItem[]) => {
  reads.listRecurring.mockResolvedValue({ today: TODAY, items });
};

beforeEach(() => {
  list(item());
  reads.listAccounts.mockResolvedValue([
    { id: WALLET, name: 'Wallet', currency: 'PHP' },
    { id: DOLLARS, name: 'Dollars', currency: 'USD' },
  ]);
  reads.listCategories.mockResolvedValue([
    { id: HOUSING, name: 'Housing', type: 'expense' },
    { id: PAY, name: 'Pay', type: 'income' },
  ]);
  for (const action of Object.values(actions)) {
    action.mockResolvedValue({ ok: true });
  }
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const plain = (text: string | null) =>
  (text ?? '').replace(/[\u00a0\u202f]/g, ' ');
/** In <main>, as the shell has it: focus falls back to its heading. */
const show = async () => render(<main>{await RecurringPage()}</main>);
const row = (name = 'Rent') => screen.getByRole('listitem', { name });
const field = (label: string | RegExp) =>
  screen.getByLabelText<HTMLInputElement>(label);
const preview = () => screen.getByTestId('occurrence-preview');
const previewDates = () =>
  within(preview())
    .queryAllByRole('listitem')
    .map((li) => li.textContent);
const click = (name: string | RegExp) =>
  userEvent.click(screen.getByRole('button', { name }));

describe('the list', () => {
  it('shows what it is, how often, when next, from where', async () => {
    await show();
    const text = plain(row().textContent);
    expect(text).toContain('−₱15,000.00, money out');
    expect(text).toContain('Every month · Next Sun, Jan 31, 2027');
    expect(text).toContain('Wallet · Housing');
    expect(text).not.toMatch(/forecast|Paused|Finished/);
  });

  it('marks income, and what has no category', async () => {
    list(item({ label: 'Pay', category: null, rule: { type: 'income' } }));
    await show();
    const text = plain(row('Pay').textContent);
    expect(text).toContain('+₱15,000.00, money in');
    expect(text).toContain('Wallet · Uncategorised');
  });

  it('says Paused instead of a date', async () => {
    list(item({ nextUnpaidOn: null, rule: { isActive: false } }));
    await show();
    expect(row().textContent).toContain('Paused');
    expect(row().textContent).not.toMatch(/Next|Finished/);
  });

  it('says when no dates are left', async () => {
    list(item({ nextUnpaidOn: null }));
    await show();
    expect(row().textContent).toContain('Finished: no dates left');
  });

  it.each([
    [{ archived: true }, 'Wallet is archived, so this isn’t in your forecast.'],
    [
      { excludeFromSafeToSpend: true },
      'Wallet is left out of Safe to Spend, so this isn’t in your forecast.',
    ],
  ])('says why one is not counted: %o', async (account, words) => {
    list(item({ account }));
    await show();
    expect(row().textContent).toContain(words);
  });

  it('with none yet, says what it is for', async () => {
    list();
    await show();
    expect(
      screen.getByRole('heading', { name: 'Nothing repeats yet' }),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add recurring' })).toBeTruthy();
  });

  it('with no account, asks for one instead of offering a form', async () => {
    list();
    reads.listAccounts.mockResolvedValue([]);
    await show();
    expect(screen.queryByRole('button', { name: 'Add recurring' })).toBeNull();
    expect(
      screen.getByRole('link', { name: 'Go to accounts' }).getAttribute('href'),
    ).toBe('/accounts');
  });

  it('signs out when there is no session', async () => {
    reads.listRecurring.mockResolvedValue(null);
    await expect(RecurringPage()).rejects.toThrow('redirect /auth/signout');
  });
});

describe('adding one', () => {
  it('previews the next five dates as the schedule is typed', async () => {
    const user = userEvent.setup();
    await show();
    await click('Add recurring');
    expect(previewDates()[0]).toBe('Sat, Jan 2, 2027');

    await user.clear(field('Starts on'));
    expect(preview().textContent).toContain('Enter a start date');
    await user.type(field('Starts on'), '2027-01-31');
    expect(previewDates()).toEqual([
      'Sun, Jan 31, 2027',
      'Sun, Feb 28, 2027',
      'Wed, Mar 31, 2027',
      'Fri, Apr 30, 2027',
      'Mon, May 31, 2027',
    ]);
    expect(preview().textContent).toContain(
      'When a month has no day 31, it falls on the month’s last day.',
    );

    await user.selectOptions(field('Repeats'), 'weekly');
    expect(previewDates()[1]).toBe('Sun, Feb 7, 2027');
    expect(preview().textContent).not.toContain('no day 31');

    await user.type(field(/Ends on/), '2027-02-07');
    expect(previewDates()).toHaveLength(2);
    expect(preview().textContent).toContain('Then it ends.');
    await user.clear(field(/Ends on/));
    await user.type(field(/Ends on/), '2027-01-01');
    expect(preview().textContent).toContain('None: it ends before');
  });

  it('sends what was typed, in the account’s currency', async () => {
    const user = userEvent.setup();
    await show();
    await click('Add recurring');
    await user.click(screen.getByRole('radio', { name: 'Income' }));
    await user.type(field(/^Name/), 'Salary');
    await user.type(field('Amount'), '35,000');
    await user.selectOptions(field('Account'), DOLLARS);
    await user.selectOptions(field('Category'), PAY);
    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Add recurring',
      }),
    );
    expect(actions.create).toHaveBeenCalledWith({
      type: 'income',
      amount: '35,000',
      accountId: DOLLARS,
      currency: 'USD',
      categoryId: PAY,
      description: 'Salary',
      frequency: 'monthly',
      startOn: TODAY,
      endOn: '',
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(toast.success).toHaveBeenCalled();
  });

  it('a category of the other type cannot stay chosen', async () => {
    const user = userEvent.setup();
    await show();
    await click('Add recurring');
    await user.selectOptions(field('Category'), HOUSING);
    await user.click(screen.getByRole('radio', { name: 'Income' }));
    expect(field('Category').value).toBe('');
    expect(screen.queryByRole('option', { name: 'Housing' })).toBeNull();
  });

  it('shows problems on their fields and goes to the first', async () => {
    const user = userEvent.setup();
    await show();
    await click('Add recurring');
    await user.type(field(/Ends on/), '2026-12-31');
    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Add recurring',
      }),
    );
    expect(actions.create).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(field('Amount'));
    expect(field(/Ends on/).getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText(RECURRING_MESSAGES.endBeforeStart)).toBeTruthy();
  });

  it('refuses a half-typed end date instead of saving none', async () => {
    const user = userEvent.setup();
    await show();
    await click('Add recurring');
    await user.type(field('Amount'), '100');
    // What a browser reports for 02/31/2028: no value, and bad input.
    Object.defineProperty(field(/Ends on/), 'validity', {
      value: { badInput: true },
    });
    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Add recurring',
      }),
    );
    expect(actions.create).not.toHaveBeenCalled();
    expect(screen.getByText(RECURRING_MESSAGES.endInvalid)).toBeTruthy();
    expect(document.activeElement).toBe(field(/Ends on/));
  });

  it.each([
    [
      () => Promise.resolve({ ok: false, message: 'Too many.' }),
      'Too many.',
      0,
    ],
    [() => Promise.reject(new Error('offline')), /couldn't confirm/, 1],
  ] as const)(
    'keeps what was typed when it does not save (%#)',
    async (answer, words, refreshes) => {
      actions.create.mockImplementation(answer);
      const user = userEvent.setup();
      await show();
      await click('Add recurring');
      await user.type(field('Amount'), '100');
      await user.click(
        within(screen.getByRole('dialog')).getByRole('button', {
          name: 'Add recurring',
        }),
      );
      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toMatch(words);
      expect(field('Amount').value).toBe('100');
      expect(refresh).toHaveBeenCalledTimes(refreshes);
    },
  );
});

describe('a template', () => {
  const tap = (name: string) =>
    userEvent.click(
      within(
        screen.getByRole('group', { name: 'Start from a common one' }),
      ).getByRole('button', { name }),
    );
  const category = (id: string, name: string, type: 'income' | 'expense') => ({
    id,
    name,
    type,
  });

  it.each([
    ['Salary', 'income', 'monthly', 'salary'],
    ['Rent', 'expense', 'monthly', 'housing'],
    ['Internet', 'expense', 'monthly', 'bills'],
    ['Netflix', 'expense', 'monthly', 'subscriptions'],
    ['Insurance', 'expense', 'yearly', 'bills'],
  ])('%s fills in what is typical', async (name, type, frequency, id) => {
    reads.listCategories.mockResolvedValue([
      // Another type under the same name is not the one meant.
      category('wrong', 'Salary', 'expense'),
      category('wrong', 'Bills', 'income'),
      category('salary', 'Salary', 'income'),
      category('housing', 'Housing', 'expense'),
      category('bills', 'Bills', 'expense'),
      category('subscriptions', 'Subscriptions', 'expense'),
    ]);
    await show();
    await click('Add recurring');
    await tap(name);
    expect(field(/^Name/).value).toBe(name);
    expect(field('Repeats').value).toBe(frequency);
    expect(field('Category').value).toBe(id);
    expect(
      screen.getByRole<HTMLInputElement>('radio', {
        name: type === 'income' ? 'Income' : 'Expense',
      }).checked,
    ).toBe(true);
    expect(screen.getByRole('status').textContent).toContain(
      `${name} filled in`,
    );
    expect(actions.create).not.toHaveBeenCalled();
  });

  it('keeps the amount, account and dates, and replaces the last one', async () => {
    const user = userEvent.setup();
    await show();
    await click('Add recurring');
    await user.type(field('Amount'), '35,000');
    await user.selectOptions(field('Account'), DOLLARS);
    await user.clear(field('Starts on'));
    await user.type(field('Starts on'), '2027-02-15');
    await user.type(field(/Ends on/), '2028-02-15');
    await tap('Insurance');
    await tap('Rent');
    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Add recurring',
      }),
    );
    expect(actions.create).toHaveBeenCalledWith({
      type: 'expense',
      amount: '35,000',
      accountId: DOLLARS,
      currency: 'USD',
      categoryId: HOUSING,
      description: 'Rent',
      frequency: 'monthly',
      startOn: '2027-02-15',
      endOn: '2028-02-15',
    });
  });

  it('leaves it uncategorised when that category is gone', async () => {
    await show();
    await click('Add recurring');
    await tap('Rent');
    expect(field('Category').value).toBe(HOUSING);
    await tap('Netflix');
    expect(field('Category').value).toBe('');
  });

  it('clears the errors shown before it', async () => {
    await show();
    await click('Add recurring');
    await userEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Add recurring',
      }),
    );
    expect(field('Amount').getAttribute('aria-invalid')).toBe('true');
    await tap('Rent');
    expect(field('Amount').getAttribute('aria-invalid')).toBeNull();
  });

  it('cannot be chosen while a save is in flight', async () => {
    const { promise, answer } = held();
    actions.create.mockReturnValue(promise);
    await show();
    await click('Add recurring');
    await tap('Rent');
    await userEvent.type(field('Amount'), '100');
    await userEvent.click(dialogButton('Add recurring'));
    expect(actions.create).toHaveBeenCalledTimes(1);
    const templates = within(
      screen.getByRole('group', { name: 'Start from a common one' }),
    ).getAllByRole<HTMLButtonElement>('button');
    expect(templates.map((button) => button.disabled)).toEqual(
      Array(5).fill(true),
    );
    answer({ ok: true });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it('is not offered when editing', async () => {
    await show();
    await click('Edit Rent');
    expect(screen.queryByText('Start from a common one')).toBeNull();
  });
});

describe('a link to one', () => {
  // jsdom has no layout, so it does not implement this.
  const scrolledTo = vi.fn();
  beforeEach(() => {
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolledTo(this.id);
    };
  });
  afterEach(() => {
    window.location.hash = '';
  });

  it('marks and scrolls to it, and only it, following the URL', async () => {
    const other = '00000000-0000-4000-8000-0000000000a2';
    list(item(), item({ label: 'Gym', rule: { id: other } }));
    window.location.hash = `#recurring-${other}`;
    await show();
    expect(row('Gym').id).toBe(`recurring-${other}`);
    expect(row('Gym').getAttribute('aria-current')).toBe('true');
    expect(row('Rent').getAttribute('aria-current')).toBeNull();
    window.location.hash = `#recurring-${RULE}`;
    await waitFor(() => {
      expect(row('Rent').getAttribute('aria-current')).toBe('true');
    });
    expect(row('Gym').getAttribute('aria-current')).toBeNull();
    expect(scrolledTo.mock.calls).toEqual([
      [`recurring-${other}`],
      [`recurring-${RULE}`],
    ]);
  });
});

describe('editing one', () => {
  it('starts from the rule and saves with its id', async () => {
    const user = userEvent.setup();
    await show();
    await click('Edit Rent');
    const save = screen.getByRole<HTMLButtonElement>('button', {
      name: 'Save changes',
    });
    expect(save.disabled).toBe(true);
    await user.clear(field('Amount'));
    await user.type(field('Amount'), '16000');
    await user.click(save);
    expect(actions.update).toHaveBeenCalledWith(
      RULE,
      expect.objectContaining({
        amount: '16000',
        accountId: WALLET,
        categoryId: HOUSING,
        startOn: '2026-01-31',
      }),
    );
    expect(screen.queryByText(/You’ve recorded a payment/)).toBeNull();
  });

  it('locks the schedule once a payment is recorded, and says why', async () => {
    list(item({ hasPayments: true }));
    await show();
    await click('Edit Rent');
    expect(screen.getByText(/You’ve recorded a payment/)).toBeTruthy();
    expect(
      screen.getByRole('radio', { name: 'Income' }).matches(':disabled'),
    ).toBe(true);
    expect(field('Repeats').disabled).toBe(true);
    expect(field('Starts on').disabled).toBe(true);
    for (const open of ['Amount', 'Account', 'Category', /Ends on/]) {
      expect(field(open).disabled).toBe(false);
    }
  });

  it('keeps an archived account and category as the ones chosen', async () => {
    reads.listAccounts.mockResolvedValue([
      { id: DOLLARS, name: 'Dollars', currency: 'USD' },
    ]);
    reads.listCategories.mockResolvedValue([]);
    list(item({ account: { archived: true } }));
    await show();
    await click('Edit Rent');
    expect(field('Account').value).toBe(WALLET);
    expect(
      screen.getByRole('option', { name: 'Wallet, archived (PHP)' }),
    ).toBeTruthy();
    expect(field('Category').value).toBe(HOUSING);
  });
});

describe('pause, resume and delete', () => {
  it('pauses at once, and resumes a paused one', async () => {
    const { unmount } = await show();
    await click('Pause Rent');
    expect(actions.pause).toHaveBeenCalledWith(RULE);
    expect(actions.resume).not.toHaveBeenCalled();
    unmount();
    list(item({ nextUnpaidOn: null, rule: { isActive: false } }));
    await show();
    await click('Resume Rent');
    expect(actions.resume).toHaveBeenCalledWith(RULE);
  });

  it('says why it could not resume', async () => {
    list(item({ rule: { isActive: false } }));
    actions.resume.mockResolvedValue({ ok: false, message: 'Archived.' });
    await show();
    await click('Resume Rent');
    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith('Archived.');
    });
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('asks before deleting, and says what stays', async () => {
    await show();
    await click('Delete Rent');
    const dialog = screen.getByRole('alertdialog', { name: 'Delete Rent?' });
    expect(dialog.textContent).toContain(
      RECURRING_MESSAGES.deleteKeepsPayments,
    );
    expect(actions.remove).not.toHaveBeenCalled();
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Delete' }),
    );
    expect(actions.remove).toHaveBeenCalledWith(RULE);
    await waitFor(() => {
      expect(document.activeElement?.tagName).toBe('H1');
    });
  });

  it('a delete that failed stays open and says so', async () => {
    actions.remove.mockRejectedValue(new Error('offline'));
    await show();
    await click('Delete Rent');
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(
      /couldn't confirm/,
    );
    expect(refresh).toHaveBeenCalled();
    // The message shows a moment before the buttons work again.
    await waitFor(() => {
      expect(
        screen.getByRole<HTMLButtonElement>('button', { name: 'Keep it' })
          .disabled,
      ).toBe(false);
    });
    await click('Keep it');
    await waitFor(() => {
      expect(document.activeElement?.getAttribute('aria-label')).toBe(
        'Delete Rent',
      );
    });
  });
});

/** An income rule that shares no value with the form's defaults. */
const ALLOWANCE = () =>
  item({
    label: 'Pay',
    category: { id: PAY, name: 'Pay' },
    account: { name: 'Dollars', currency: 'USD' },
    rule: {
      accountId: DOLLARS,
      categoryId: PAY,
      type: 'income',
      amountMinor: 123_456,
      currency: 'USD',
      description: null,
      frequency: 'biweekly',
      startOn: d('2026-03-05'),
      endOn: d('2028-06-30'),
    },
  });

/** An answer the test gives when it chooses to. */
function held() {
  let answer: (result: unknown) => void = () => undefined;
  const promise = new Promise((resolve) => {
    answer = resolve;
  });
  return { promise, answer };
}

const dialogButton = (name: string) =>
  within(screen.getByRole('dialog')).getByRole<HTMLButtonElement>('button', {
    name,
  });

describe('what an edit sends', () => {
  it('is the whole rule as it was, but for what was changed', async () => {
    list(ALLOWANCE());
    const user = userEvent.setup();
    await show();
    expect(plain(row('Pay').textContent)).toContain('Every 2 weeks');
    await click('Edit Pay');
    expect(field('Amount').value).toBe('1234.56');
    expect(screen.getByText('$')).toBeTruthy();
    await user.type(field(/^Name/), 'Allowance');
    await user.click(dialogButton('Save changes'));
    expect(actions.update).toHaveBeenCalledWith(RULE, {
      type: 'income',
      amount: '1234.56',
      accountId: DOLLARS,
      currency: 'USD',
      categoryId: PAY,
      description: 'Allowance',
      frequency: 'biweekly',
      startOn: '2026-03-05',
      endOn: '2028-06-30',
    });
  });

  it('drops a category of the other type, not only from sight', async () => {
    const user = userEvent.setup();
    await show();
    await click('Edit Rent');
    await user.click(screen.getByRole('radio', { name: 'Income' }));
    await user.click(dialogButton('Save changes'));
    expect(actions.update).toHaveBeenCalledWith(
      RULE,
      expect.objectContaining({ type: 'income', categoryId: '' }),
    );
  });
});

describe('while an answer is awaited', () => {
  it('a save is sent once, cannot be abandoned, and can be closed after', async () => {
    const save = held();
    actions.create.mockReturnValue(save.promise);
    const user = userEvent.setup();
    await show();
    await click('Add recurring');
    await user.type(field('Amount'), '100{Enter}');
    const sending = dialogButton('Saving…');
    expect(sending.disabled).toBe(true);
    expect(dialogButton('Cancel').disabled).toBe(true);
    await user.type(field('Amount'), '{Enter}');
    await user.keyboard('{Escape}');
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(actions.create).toHaveBeenCalledTimes(1);

    save.answer({ ok: false, message: 'No.' });
    await screen.findByRole('alert');
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    // And focus is back where it started.
    await waitFor(() => {
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: 'Add recurring' }),
      );
    });
  });

  it('a delete is sent once and cannot be abandoned', async () => {
    const removal = held();
    actions.remove.mockReturnValue(removal.promise);
    const user = userEvent.setup();
    await show();
    await click('Delete Rent');
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Deleting…' })
        .disabled,
    ).toBe(true);
    await user.keyboard('{Escape}');
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    removal.answer({ ok: true });
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
  });

  it('a second click on Pause sends nothing', async () => {
    const pausing = held();
    actions.pause.mockReturnValue(pausing.promise);
    await show();
    await click('Pause Rent');
    await click('Pause Rent');
    expect(actions.pause).toHaveBeenCalledTimes(1);
    pausing.answer({ ok: true });
    await waitFor(() => {
      expect(toast.success).toHaveBeenCalled();
    });
  });
});

describe('errors from the server', () => {
  it('sit on their field and take focus; the rest go on top', async () => {
    const user = userEvent.setup();
    await show();
    await click('Edit Rent');
    await user.type(field(/^Name/), '!');
    actions.update.mockResolvedValueOnce({
      ok: false,
      fields: { categoryId: ['Wrong kind.'] },
    });
    await user.click(dialogButton('Save changes'));
    await screen.findByText('Wrong kind.');
    expect(document.activeElement).toBe(field('Category'));
    expect(screen.queryByRole('alert', { name: '' })?.id).toBe(
      'recurring-categoryId-error',
    );

    actions.update.mockResolvedValueOnce({
      ok: false,
      fields: { currency: ['Not that currency.'] },
    });
    await user.click(
      await screen.findByRole('button', { name: 'Save changes' }),
    );
    const summary = await screen.findByText('Not that currency.');
    expect(summary.getAttribute('role')).toBe('alert');
    expect(summary.id).toBe('');
  });
});

describe('the preview', () => {
  it('of one already running starts from today, and does not say it ends', async () => {
    await show();
    await click('Edit Rent');
    expect(previewDates()[0]).toBe('Sun, Jan 31, 2027');
    expect(previewDates()).toHaveLength(5);
    expect(preview().textContent).not.toContain('Then it ends.');
  });

  it('waits for a date in range rather than failing on one', async () => {
    const user = userEvent.setup();
    await show();
    await click('Add recurring');
    await user.clear(field('Starts on'));
    await user.type(field('Starts on'), '0202-01-31');
    expect(preview().textContent).toContain('Enter a start date');
  });
});

describe('two rows', () => {
  const OTHER = '00000000-0000-4000-8000-0000000000a2';
  const net = item({ label: 'Net', rule: { id: OTHER } });
  const paused = item({ nextUnpaidOn: null, rule: { isActive: false } });
  const pageOf = async (...items: RecurringListItem[]) => {
    list(...items);
    return <main>{await RecurringPage()}</main>;
  };

  it('colours money in and money out differently', async () => {
    list(item(), ALLOWANCE());
    await show();
    const [out, income] = screen.getAllByTestId('recurring-amount');
    expect(out?.className).toContain('text-expense');
    expect(income?.className).toContain('text-income');
  });

  it.each([
    ['keeps focus on a row that moved', false],
    ['leaves focus the user has since moved', true],
  ])('pausing %s', async (_, movedOn) => {
    const { rerender } = render(await pageOf(item(), net));
    await click('Pause Rent');
    const elsewhere = screen.getByRole('button', { name: 'Edit Net' });
    // jsdom keeps the focus of an element it moves; a browser drops it.
    if (movedOn) elsewhere.focus();
    else (document.activeElement as HTMLElement).blur();
    rerender(await pageOf(net, paused));
    expect(document.activeElement).toBe(
      movedOn
        ? screen.getByRole('button', { name: 'Edit Net' })
        : screen.getByRole('button', { name: 'Resume Rent' }),
    );
  });
});
