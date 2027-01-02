// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { RecordPaymentButton } from '@/components/recurring/record-payment-button';
import { AddTransactionProvider } from '@/components/transactions/add-transaction-provider';
import {
  SAVE_UNCONFIRMED,
  type TransactionSaveResult,
} from '@/components/transactions/transaction-save-result';
import { toCalendarDate } from '@/lib/core/dates/calendar-date';
import type { RecordableOccurrence } from '@/lib/core/recurrence';
import { todayIn } from '@/lib/utils/today';

/** M8-F06: recording a recurring bill or income in the transaction sheet. */

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast }));
const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const WALLET = '1c7a4b5f-9a2d-4d3b-8e4f-6b8c9d0e1f2a';
const BANK = '2d8b5c6a-0b3e-4e4c-9f5a-7c9d0e1f2a3b';
const DOLLARS = '3e9c6d7b-1c4f-4f5d-8a6b-8d0e1f2a3b4c';
const RULE = '4f0d7e8c-2d5a-4a6e-9b7c-9e1f2a3b4c5d';

const rent: RecordableOccurrence = {
  ruleId: RULE,
  occurrenceOn: toCalendarDate('2026-09-12'),
  label: 'Rent',
  type: 'expense',
  accountId: BANK,
  amountMinor: 1_500_050,
  currency: 'PHP',
  categoryName: 'Housing',
  description: 'Rent',
};

type Save = (input: Record<string, unknown>) => Promise<TransactionSaveResult>;
const saved = { ok: true } as const;
const ASKS =
  'You already recorded ₱15,000.50 for this one on Fri, Sep 11, 2026. Record another payment for it?';
const duplicate = { ok: false, message: ASKS, duplicate: true } as const;

/** A save the test answers when it is ready to. */
function held() {
  const answers: ((r: TransactionSaveResult) => void)[] = [];
  const save = vi.fn<Save>(
    () =>
      new Promise((resolve) => {
        answers.push(resolve);
      }),
  );
  return { save, answer: (r: TransactionSaveResult) => answers.shift()?.(r) };
}

async function open(
  recordPayment = vi.fn<Save>(() => Promise.resolve(saved)),
  occurrence = rent,
) {
  const other = vi.fn<Save>(() => Promise.resolve(saved));
  render(
    <AddTransactionProvider
      accounts={[
        { id: WALLET, name: 'Wallet', currency: 'PHP' },
        { id: BANK, name: 'Bank', currency: 'PHP' },
        { id: DOLLARS, name: 'Dollars', currency: 'USD' },
      ]}
      categories={[]}
      defaultAccountId={WALLET}
      timeZone="Asia/Manila"
      addTransaction={other}
      addTransfer={other}
      editTransaction={other}
      recordPayment={recordPayment}
      removeTransaction={() => Promise.resolve({ ok: true })}
      restoreTransaction={() =>
        Promise.resolve({ ok: true, goalLinked: true, recurringLinked: true })
      }
    >
      <main>
        <h1 tabIndex={-1}>Timeline</h1>
        <RecordPaymentButton occurrence={occurrence} />
      </main>
    </AddTransactionProvider>,
  );
  const user = userEvent.setup();
  const trigger = screen.getByRole('button', { name: /^Record/ });
  await user.click(trigger);
  return {
    user,
    trigger,
    recordPayment,
    other,
    sheet: screen.getByRole('dialog'),
  };
}

const submit = (sheet: HTMLElement) =>
  within(sheet).getByRole('button', { name: 'Record payment' });
const field = (label: string | RegExp) =>
  screen.getByLabelText<HTMLInputElement>(label);

describe('the sheet for a recurring bill', () => {
  it('is filled in from the rule and dated today', async () => {
    const { sheet } = await open();
    expect(
      within(sheet).getByRole('heading', { name: 'Record payment' }),
    ).toBeTruthy();
    expect(sheet.textContent).toContain(
      'Rent, due Sat, Sep 12, 2026. Category: Housing.',
    );
    expect(field('Amount').value).toBe('15000.50');
    expect(field('Account').value).toBe(BANK);
    expect(field('Date').value).toBe(todayIn('Asia/Manila'));
    expect(field(/^Note/).value).toBe('Rent');
  });

  it('has no type or category to change, and only accounts in its currency', async () => {
    await open();
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByLabelText('Category')).toBeNull();
    expect(
      within(field('Account'))
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['Wallet (PHP)', 'Bank (PHP)']);
  });

  it('picks no account when the bill’s own is not in the list yet', async () => {
    const { user, sheet, recordPayment } = await open(undefined, {
      ...rent,
      accountId: '5a1e8f9d-3e6b-4b7f-8c8d-af2b3c4d5e6f',
    });
    expect(field('Account').value).toBe('');
    await user.click(submit(sheet));
    expect(recordPayment).not.toHaveBeenCalled();
    expect(field('Account').getAttribute('aria-invalid')).toBe('true');
    await user.selectOptions(field('Account'), WALLET);
    await user.click(submit(sheet));
    expect(recordPayment).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: WALLET }),
    );
  });

  it('is called income for income', async () => {
    const { sheet, user } = await open(undefined, { ...rent, type: 'income' });
    await user.click(
      within(sheet).getByRole('button', { name: 'Record income' }),
    );
    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith('Income recorded.');
    });
  });

  it('sends the occurrence and what the user changed, and nothing of the rule’s', async () => {
    const { user, sheet, recordPayment, other } = await open();
    await user.clear(field('Amount'));
    await user.type(field('Amount'), '14,000');
    await user.selectOptions(field('Account'), WALLET);
    await user.clear(field(/^Note/));
    fireEvent.change(field('Date'), { target: { value: '2026-09-11' } });
    await user.click(submit(sheet));
    expect(recordPayment).toHaveBeenCalledExactlyOnceWith({
      ruleId: RULE,
      occurrenceOn: '2026-09-12',
      accountId: WALLET,
      amount: '14,000',
      currency: 'PHP',
      occurredOn: '2026-09-11',
      description: null,
      confirmDuplicate: false,
    });
    expect(other).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(toast.success).toHaveBeenCalledWith('Payment recorded.');
    expect(refresh).toHaveBeenCalled();
    // The bill goes with the refresh, so focus is on the heading.
    await waitFor(() => {
      expect(document.activeElement?.tagName).toBe('H1');
    });
  });

  it('closed without saving, focus goes back to its button', async () => {
    const { user, trigger, recordPayment } = await open();
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(document.activeElement).toBe(trigger);
    });
    expect(recordPayment).not.toHaveBeenCalled();
  });

  it('keeps a bad amount in the sheet without calling the server', async () => {
    const { user, sheet, recordPayment } = await open();
    await user.clear(field('Amount'));
    await user.click(submit(sheet));
    expect(field('Amount').getAttribute('aria-invalid')).toBe('true');
    expect(recordPayment).not.toHaveBeenCalled();
  });

  it('sends one payment for a double tap, and waits', async () => {
    const { save, answer } = held();
    const { sheet } = await open(save);
    const button = submit(sheet);
    // Both before React renders again, so the button is not disabled yet.
    act(() => {
      button.click();
      button.click();
    });
    expect(save).toHaveBeenCalledTimes(1);
    const waiting = within(sheet).getByRole('button', { name: 'Saving…' });
    expect(waiting).toHaveProperty('disabled', true);
    answer(saved);
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it.each([
    [{ message: 'That account is archived.' }, 'That account is archived.'],
    [{ fields: { occurrenceOn: ['Not one of its dates.'] } }, 'Not one of'],
    [{ fields: { categoryId: ['That is archived.'] } }, 'That is archived.'],
    [{ fields: { amount: ['Too large.'] } }, 'Too large.'],
  ])('shows a refusal and keeps the input: %j', async (why, text) => {
    const { user, sheet } = await open(
      vi.fn<Save>(() => Promise.resolve({ ok: false, ...why })),
    );
    await user.click(submit(sheet));
    expect(await within(sheet).findByText(new RegExp(text))).toBeTruthy();
    expect(field('Amount').value).toBe('15000.50');
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('does not claim a lost answer saved nothing', async () => {
    const { user, sheet } = await open(
      vi.fn<Save>(() => Promise.reject(new Error('network'))),
    );
    await user.click(submit(sheet));
    expect(await within(sheet).findByText(SAVE_UNCONFIRMED)).toBeTruthy();
  });
});

describe('a bill that already has a payment', () => {
  it('asks first, and sends a second one only when told to', async () => {
    const recordPayment = vi
      .fn<Save>()
      .mockResolvedValueOnce(duplicate)
      .mockResolvedValueOnce(saved);
    const { user, sheet } = await open(recordPayment);
    await user.click(submit(sheet));
    const ask = await screen.findByRole('alertdialog');
    expect(ask.textContent).toContain(ASKS);
    // The safe answer has focus, so Enter cannot confirm by accident.
    expect(document.activeElement?.textContent).toBe('Don’t record it');
    expect(recordPayment).toHaveBeenCalledTimes(1);
    await user.click(
      within(ask).getByRole('button', { name: 'Record another' }),
    );
    expect(recordPayment).toHaveBeenCalledTimes(2);
    expect(recordPayment).toHaveBeenLastCalledWith(
      expect.objectContaining({ confirmDuplicate: true, amount: '15000.50' }),
    );
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it('declined, it saves nothing and keeps the sheet; asking again asks again', async () => {
    const recordPayment = vi.fn<Save>(() => Promise.resolve(duplicate));
    const { user, sheet } = await open(recordPayment);
    await user.click(submit(sheet));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Don’t record it',
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    expect(field('Amount').value).toBe('15000.50');
    await waitFor(() => {
      expect(document.activeElement).toBe(submit(sheet));
    });
    await user.click(submit(sheet));
    expect(await screen.findByRole('alertdialog')).toBeTruthy();
    for (const [sent] of recordPayment.mock.calls) {
      expect(sent['confirmDuplicate']).toBe(false);
    }
  });

  it('confirmed twice in one tap, it sends one', async () => {
    const { save, answer } = held();
    const { sheet } = await open(save);
    fireEvent.click(submit(sheet));
    answer(duplicate);
    const ask = await screen.findByRole('alertdialog');
    const again = within(ask).getByRole('button', { name: 'Record another' });
    await waitFor(() => {
      expect(again).toHaveProperty('disabled', false);
    });
    act(() => {
      again.click();
      again.click();
    });
    expect(save).toHaveBeenCalledTimes(2);
    expect(again).toHaveProperty('disabled', true);
    answer(saved);
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it('a confirmed one that fails says why in the sheet', async () => {
    const { user, sheet } = await open(
      vi
        .fn<Save>()
        .mockResolvedValueOnce(duplicate)
        .mockResolvedValueOnce({ ok: false, message: 'It changed.' }),
    );
    await user.click(submit(sheet));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Record another',
      }),
    );
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    const why = within(sheet).getByRole('alert');
    expect(why.textContent).toContain('It changed.');
    await waitFor(() => {
      expect(document.activeElement).toBe(why);
    });
  });
});
