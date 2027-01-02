// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AddTransactionButton } from '@/components/shell/add-transaction-button';
import { AddTransactionProvider } from '@/components/transactions/add-transaction-provider';
import type {
  FormAccount,
  FormCategory,
} from '@/components/transactions/transaction-draft';
import { TransactionFeed } from '@/components/transactions/transaction-feed';
import {
  SAVE_UNCONFIRMED,
  type TransactionSaveResult,
} from '@/components/transactions/transaction-save-result';

/** M3-F01: the Add Transaction sheet, from any page, saved optimistically. */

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
const FOOD = '3e9c6d7b-1c4f-4f5d-8a6b-8d0e1f2a3b4c';
const ACCOUNTS: FormAccount[] = [
  { id: WALLET, name: 'Wallet', currency: 'PHP' },
  { id: BANK, name: 'Bank', currency: 'PHP' },
];
const CATEGORIES: FormCategory[] = [
  {
    id: FOOD,
    name: 'Food',
    type: 'expense',
    color: '#EA580C',
    icon: 'utensils',
  },
];

type Save = (input: Record<string, unknown>) => Promise<TransactionSaveResult>;

function setup({
  accounts = ACCOUNTS,
  addTransaction = vi.fn<Save>(() => Promise.resolve({ ok: true })),
  addTransfer = vi.fn<Save>(() => Promise.resolve({ ok: true })),
  defaultAccountId = BANK,
}: {
  accounts?: FormAccount[];
  addTransaction?: Save;
  addTransfer?: Save;
  defaultAccountId?: string | null;
} = {}) {
  render(
    <AddTransactionProvider
      accounts={accounts}
      categories={CATEGORIES}
      defaultAccountId={defaultAccountId}
      timeZone="Asia/Manila"
      addTransaction={addTransaction}
      addTransfer={addTransfer}
      editTransaction={() => Promise.resolve({ ok: true })}
      recordPayment={() => Promise.resolve({ ok: true })}
      removeTransaction={() => Promise.resolve({ ok: true })}
      restoreTransaction={() =>
        Promise.resolve({ ok: true, goalLinked: true, recurringLinked: true })
      }
    >
      <AddTransactionButton />
      <TransactionFeed
        initial={{ items: [], nextCursor: null }}
        today="2026-11-20"
        loadMore={() => Promise.resolve({ items: [], nextCursor: null })}
        empty={<p>Nothing here yet</p>}
      />
    </AddTransactionProvider>,
  );
  return { user: userEvent.setup(), addTransaction, addTransfer };
}

async function openSheet(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: /add transaction/i }));
  return screen.getByRole('dialog', { name: 'Add a transaction' });
}

describe('Add Transaction sheet', () => {
  it('opens from the shell button with the last-used account preselected', async () => {
    const { user } = setup();
    await openSheet(user);
    expect(screen.getByLabelText<HTMLSelectElement>('Account').value).toBe(
      BANK,
    );
    expect(screen.getByRole('radio', { name: 'Expense' })).toHaveProperty(
      'checked',
      true,
    );
  });

  it('keeps a bad amount in the sheet, on its field, without calling the server', async () => {
    const { user, addTransaction } = setup();
    await openSheet(user);
    await user.type(screen.getByLabelText('Amount'), '-5');
    await user.click(screen.getByRole('button', { name: 'Add transaction' }));
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByLabelText('Amount').getAttribute('aria-invalid')).toBe(
      'true',
    );
    expect(addTransaction).not.toHaveBeenCalled();
  });

  it('sends integer minor units and shows the row before the server answers', async () => {
    let resolve: (r: TransactionSaveResult) => void = () => undefined;
    const addTransaction = vi.fn<Save>(() => new Promise((r) => (resolve = r)));
    const { user } = setup({ addTransaction });
    await openSheet(user);
    await user.type(screen.getByLabelText('Amount'), '1,234.56');
    await user.selectOptions(screen.getByLabelText('Category'), FOOD);
    await user.type(screen.getByLabelText(/note/i), 'Groceries');
    await user.click(screen.getByRole('button', { name: 'Add transaction' }));

    expect(addTransaction).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId: BANK,
        type: 'expense',
        categoryId: FOOD,
        amount: '1,234.56',
        currency: 'PHP',
        description: 'Groceries',
      }),
    );
    // Sheet closed, row visible and marked as saving.
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(screen.getByText('Groceries')).toBeTruthy();
    expect(screen.getByText('Saving…')).toBeTruthy();
    expect(screen.queryByText('Nothing here yet')).toBeNull();

    resolve({ ok: true });
    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith('Transaction added.');
    });
    expect(refresh).toHaveBeenCalled();
  });

  it('on failure, reopens with everything typed and the server error', async () => {
    const addTransaction = vi.fn<Save>(() =>
      Promise.resolve({
        ok: false,
        fields: { amount: ['Amount is too large.'] },
      }),
    );
    const { user } = setup({ addTransaction });
    await openSheet(user);
    await user.type(screen.getByLabelText('Amount'), '50');
    await user.type(screen.getByLabelText(/note/i), 'Taxi');
    await user.click(screen.getByRole('button', { name: 'Add transaction' }));

    await waitFor(() => {
      expect(screen.getByRole('dialog')).toBeTruthy();
    });
    expect(screen.getByLabelText<HTMLInputElement>('Amount').value).toBe('50');
    expect(screen.getByLabelText<HTMLInputElement>(/note/i).value).toBe('Taxi');
    expect(screen.getByText('Amount is too large.')).toBeTruthy();
    // The optimistic row is gone; the list is empty again.
    expect(await screen.findByText('Nothing here yet')).toBeTruthy();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it.each([
    [
      'That account is archived.',
      "Your earlier expense didn't save. That account is archived.",
    ],
    [
      SAVE_UNCONFIRMED,
      "We couldn't confirm that your earlier expense saved. Check your transactions before adding it again.",
    ],
  ])(
    'opening again mid-save keeps the new draft: %s',
    async (message, said) => {
      let resolve: (r: TransactionSaveResult) => void = () => undefined;
      const addTransaction = vi.fn<Save>(
        () => new Promise((r) => (resolve = r)),
      );
      const { user } = setup({ addTransaction });
      await openSheet(user);
      await user.type(screen.getByLabelText('Amount'), '50');
      await user.click(screen.getByRole('button', { name: 'Add transaction' }));
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull();
      });

      await openSheet(user);
      expect(screen.getByLabelText<HTMLInputElement>('Amount').value).toBe('');
      await user.type(screen.getByLabelText('Amount'), '9');

      resolve({ ok: false, message });
      await waitFor(() => {
        expect(toast.error).toHaveBeenCalledWith(said);
      });
      expect(screen.getByLabelText<HTMLInputElement>('Amount').value).toBe('9');
    },
  );

  it('records a transfer through its own action', async () => {
    const { user, addTransfer, addTransaction } = setup();
    await openSheet(user);
    await user.click(screen.getByRole('radio', { name: 'Transfer' }));
    await user.type(screen.getByLabelText('Amount'), '100');
    await user.selectOptions(screen.getByLabelText('From'), WALLET);
    await user.selectOptions(screen.getByLabelText('To'), BANK);
    await user.click(screen.getByRole('button', { name: 'Record transfer' }));
    expect(addTransfer).toHaveBeenCalledWith(
      expect.objectContaining({
        fromAccountId: WALLET,
        toAccountId: BANK,
        amount: '100',
      }),
    );
    expect(addTransaction).not.toHaveBeenCalled();
  });

  it('marks a future date as scheduled', async () => {
    const { user } = setup();
    await openSheet(user);
    const date = screen.getByLabelText('Date');
    await user.clear(date);
    await user.type(date, '2099-01-01');
    expect(screen.getByText(/^Scheduled:/)).toBeTruthy();
  });

  it('with no accounts, points to Accounts instead of an unusable form', async () => {
    const { user } = setup({ accounts: [], defaultAccountId: null });
    await openSheet(user);
    expect(
      screen
        .getByRole('link', { name: 'Add your first account' })
        .getAttribute('href'),
    ).toBe('/accounts');
    expect(screen.queryByLabelText('Amount')).toBeNull();
  });
});
