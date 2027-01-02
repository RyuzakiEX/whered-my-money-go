// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AddTransactionProvider } from '@/components/transactions/add-transaction-provider';
import type {
  FormAccount,
  FormCategory,
} from '@/components/transactions/transaction-draft';
import { TransactionFeed } from '@/components/transactions/transaction-feed';
import {
  RESTORE_UNCONFIRMED,
  type TransactionRemoveResult,
  type TransactionRestoreResult,
  type TransactionSaveResult,
} from '@/components/transactions/transaction-save-result';
import type {
  TransactionListItem,
  TransactionRecreate,
} from '@/lib/core/types';

/** M3-F04: edit in the same sheet, delete with a confirm and an undo. */

interface ToastOptions {
  action?: { label: string; onClick: () => void };
}
const toast = vi.hoisted(() => ({
  success: vi.fn<(message: string, options?: ToastOptions) => void>(),
  error: vi.fn<(message: string) => void>(),
}));
vi.mock('sonner', () => ({ toast }));
const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

afterEach(async () => {
  cleanup();
  // An unmounted Radix dialog returns focus on a zero-delay timer; let it
  // fire now, not inside the next test, where focusing <body> would dismiss
  // that test's open menu.
  await new Promise((resolve) => setTimeout(resolve, 0));
  vi.clearAllMocks();
});

const WALLET = '1c7a4b5f-9a2d-4d3b-8e4f-6b8c9d0e1f2a';
const BANK = '2d8b5c6a-0b3e-4e4c-9f5a-7c9d0e1f2a3b';
const FOOD = '3e9c6d7b-1c4f-4f5d-8a6b-8d0e1f2a3b4c';
const LUNCH = '4fad7e8c-2d5a-4a6e-9b7c-9e1f2a3b4c5d';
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

const base = {
  currency: 'PHP',
  occurredOn: '2026-11-20',
  createdAt: '2026-11-20T00:00:00Z',
  updatedAt: '2026-11-20T00:00:00Z',
} as const;
const lunch = {
  ...base,
  id: LUNCH,
  accountId: WALLET,
  amountMinor: 25_050,
  description: 'Lunch',
  type: 'expense',
  categoryId: FOOD,
  transferGroupId: null,
  transferDirection: null,
  account: { id: WALLET, name: 'Wallet' },
  category: { id: FOOD, name: 'Food', color: '#EA580C', icon: 'utensils' },
} as TransactionListItem;
const transferOut = {
  ...base,
  id: '5abe8f9d-3e6b-4b7f-8c8d-af2a3b4c5d6e',
  accountId: BANK,
  amountMinor: 50_000,
  description: null,
  type: 'transfer',
  categoryId: null,
  transferGroupId: '6bcf9a0e-4f7c-4c8a-9d9e-b03b4c5d6e7f',
  transferDirection: 'out',
  account: { id: BANK, name: 'Bank' },
  category: null,
} as TransactionListItem;

type Save = (input: Record<string, unknown>) => Promise<TransactionSaveResult>;
type Remove = (id: string) => Promise<TransactionRemoveResult>;
type Restore = (
  snapshot: TransactionRecreate,
) => Promise<TransactionRestoreResult>;

function setup({
  editTransaction = vi.fn<Save>(() => Promise.resolve({ ok: true })),
  removeTransaction = vi.fn<Remove>(() => Promise.resolve({ ok: true })),
  restoreTransaction = vi.fn<Restore>(() =>
    Promise.resolve({ ok: true, goalLinked: true, recurringLinked: true }),
  ),
  accounts = ACCOUNTS,
}: {
  editTransaction?: Save;
  removeTransaction?: Remove;
  restoreTransaction?: Restore;
  accounts?: FormAccount[];
} = {}) {
  render(
    <AddTransactionProvider
      accounts={accounts}
      categories={CATEGORIES}
      defaultAccountId={null}
      timeZone="Asia/Manila"
      addTransaction={vi.fn<Save>(() => Promise.resolve({ ok: true }))}
      addTransfer={vi.fn<Save>(() => Promise.resolve({ ok: true }))}
      editTransaction={editTransaction}
      recordPayment={vi.fn<Save>(() => Promise.resolve({ ok: true }))}
      removeTransaction={removeTransaction}
      restoreTransaction={restoreTransaction}
    >
      <main>
        <h1 tabIndex={-1}>Transactions</h1>
        <TransactionFeed
          initial={{ items: [lunch, transferOut], nextCursor: null }}
          today="2026-11-25"
          loadMore={() => Promise.resolve({ items: [], nextCursor: null })}
          empty={null}
        />
      </main>
    </AddTransactionProvider>,
  );
  return {
    user: userEvent.setup(),
    editTransaction,
    removeTransaction,
    restoreTransaction,
  };
}

/**
 * Opens a row's menu by pointer, which does not depend on where focus is:
 * an unmounting Radix dialog from the previous test may still move focus.
 * Keyboard operation is proved end to end in the e2e spec.
 */
async function openMenu(user: ReturnType<typeof userEvent.setup>, row: string) {
  await user.click(screen.getByRole('button', { name: `Actions for ${row}` }));
  await screen.findByRole('menu');
}

async function choose(
  user: ReturnType<typeof userEvent.setup>,
  row: string,
  item: string,
) {
  await openMenu(user, row);
  await user.click(screen.getByRole('menuitem', { name: item }));
}

describe('edit', () => {
  it('opens the same sheet filled in, and saves through the update action', async () => {
    const { user, editTransaction } = setup();
    await choose(user, 'Lunch', 'Edit');
    const sheet = screen.getByRole('dialog', { name: 'Edit transaction' });
    expect(sheet).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>('Amount').value).toBe(
      '250.50',
    );
    expect(screen.getByLabelText<HTMLSelectElement>('Category').value).toBe(
      FOOD,
    );
    // A row cannot become a transfer leg.
    expect(screen.queryByRole('radio', { name: 'Transfer' })).toBeNull();

    await user.clear(screen.getByLabelText('Amount'));
    await user.type(screen.getByLabelText('Amount'), '300');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(editTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ id: LUNCH, amount: '300', accountId: WALLET }),
    );
    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith('Transaction updated.');
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(refresh).toHaveBeenCalled();
  });

  it('keeps the sheet open with the input when the edit fails', async () => {
    const editTransaction = vi.fn<Save>(() =>
      Promise.resolve({ ok: false, message: 'That account is archived.' }),
    );
    const { user } = setup({ editTransaction });
    await choose(user, 'Lunch', 'Edit');
    await user.clear(screen.getByLabelText(/note/i));
    await user.type(screen.getByLabelText(/note/i), 'Team lunch');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => {
      expect(screen.getByText('That account is archived.')).toBeTruthy();
    });
    expect(screen.getByLabelText<HTMLInputElement>(/note/i).value).toBe(
      'Team lunch',
    );
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("explains, instead of offering a form, when the row's account is archived", async () => {
    const { user } = setup({ accounts: [ACCOUNTS[1]!] });
    await choose(user, 'Lunch', 'Edit');
    expect(
      screen.getByText(/archived account, which is read-only/),
    ).toBeTruthy();
    expect(screen.queryByLabelText('Amount')).toBeNull();
  });

  it("shows a transfer's Edit disabled, with the reason", async () => {
    const { user } = setup();
    await openMenu(user, 'Transfer out');
    const editItem = screen.getByRole('menuitem', { name: /^Edit/ });
    expect(editItem.getAttribute('aria-disabled')).toBe('true');
    expect(editItem.textContent).toMatch(/can’t be edited/);
  });
});

describe('delete', () => {
  it('confirms by name and amount, deletes, and offers an undo that recreates it', async () => {
    const recreate: TransactionRecreate = {
      goalLinks: [{ contributionId: FOOD, leg: 'out' }],
      kind: 'single',
      input: {
        accountId: WALLET,
        type: 'expense',
        categoryId: FOOD,
        amount: '250.50',
        currency: 'PHP',
        occurredOn: '2026-11-20',
        description: 'Lunch',
      },
    };
    const removeTransaction = vi.fn<Remove>(() =>
      Promise.resolve({ ok: true, undo: recreate }),
    );
    const { user, restoreTransaction } = setup({ removeTransaction });
    await choose(user, 'Lunch', 'Delete');
    expect(
      screen.getByRole('alertdialog', { name: 'Delete “Lunch”, ₱250.50?' }),
    ).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    expect(removeTransaction).toHaveBeenCalledWith(LUNCH);
    await waitFor(() => {
      expect(toast.success).toHaveBeenCalled();
    });
    const [message, options] = toast.success.mock.calls[0]!;
    expect(message).toBe('Transaction deleted.');
    expect(options?.action?.label).toBe('Undo');
    expect(screen.queryByRole('alertdialog')).toBeNull();

    options?.action?.onClick();
    expect(restoreTransaction).toHaveBeenCalledWith(recreate);
    await waitFor(() => {
      expect(toast.success).toHaveBeenLastCalledWith('Restored.');
    });
  });

  it.each([
    [
      'the relink failed',
      { ok: true, goalLinked: false, recurringLinked: true } as const,
    ],
    [
      'the undo was unconfirmed',
      { ok: false, message: RESTORE_UNCONFIRMED } as const,
    ],
  ])('an undo says the goal link is lost when %s', async (_, answer) => {
    const { user } = setup({
      removeTransaction: vi.fn<Remove>(() =>
        Promise.resolve({
          ok: true,
          undo: {
            kind: 'transfer',
            input: {
              fromAccountId: BANK,
              toAccountId: WALLET,
              amount: '500.00',
              currency: 'PHP',
              occurredOn: '2026-11-20',
              description: null,
            },
            goalLinks: [{ contributionId: BANK, leg: 'out' }],
          },
        }),
      ),
      restoreTransaction: vi.fn<Restore>(() => Promise.resolve(answer)),
    });
    await choose(user, 'Transfer out', 'Delete transfer');
    await user.click(
      screen.getByRole('button', { name: 'Delete both entries' }),
    );
    await waitFor(() => {
      expect(toast.success).toHaveBeenCalled();
    });
    toast.success.mock.calls[0]?.[1]?.action?.onClick();
    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        expect.stringContaining('Safe to Spend may be too low'),
      );
    });
    expect(toast.success).not.toHaveBeenCalledWith('Restored.');
  });

  it('an undo says when the bill it paid is no longer settled', async () => {
    const { user } = setup({
      removeTransaction: vi.fn<Remove>(() =>
        Promise.resolve({
          ok: true,
          undo: {
            kind: 'single',
            input: {
              accountId: WALLET,
              type: 'expense',
              categoryId: FOOD,
              amount: '250.50',
              currency: 'PHP',
              occurredOn: '2026-11-20',
              description: 'Lunch',
            },
            recurringLink: {
              ruleId: BANK,
              occurrenceOn: '2026-12-01',
              startOn: '2026-12-01',
              frequency: 'monthly',
            },
          },
        }),
      ),
      restoreTransaction: vi.fn<Restore>(() =>
        Promise.resolve({ ok: true, goalLinked: true, recurringLinked: false }),
      ),
    });
    await choose(user, 'Lunch', 'Delete');
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => {
      expect(toast.success).toHaveBeenCalled();
    });
    toast.success.mock.calls[0]?.[1]?.action?.onClick();
    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        expect.stringContaining('no longer tied to its recurring transaction'),
      );
    });
    expect(toast.success).not.toHaveBeenCalledWith('Restored.');
  });

  it('warns that both entries of a transfer go', async () => {
    const { user, removeTransaction } = setup();
    await choose(user, 'Transfer out', 'Delete transfer');
    expect(screen.getByText(/both entries, .* will be removed/)).toBeTruthy();
    await user.click(
      screen.getByRole('button', { name: 'Delete both entries' }),
    );
    expect(removeTransaction).toHaveBeenCalledWith(transferOut.id);
  });

  it('keeps the confirmation open with the reason when the delete fails', async () => {
    const removeTransaction = vi.fn<Remove>(() =>
      Promise.resolve({ ok: false, message: 'That account is archived.' }),
    );
    const { user } = setup({ removeTransaction });
    await choose(user, 'Lunch', 'Delete');
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => {
      expect(screen.getByText('That account is archived.')).toBeTruthy();
    });
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('Keep it closes without deleting', async () => {
    const { user, removeTransaction } = setup();
    await choose(user, 'Lunch', 'Delete');
    await user.click(screen.getByRole('button', { name: 'Keep it' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(removeTransaction).not.toHaveBeenCalled();
  });
});
