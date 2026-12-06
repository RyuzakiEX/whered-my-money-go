import { describe, expect, it } from 'vitest';

import {
  checkDraft,
  draftFromItem,
  emptyDraft,
  errorsFromFields,
  optimisticRows,
  type FormAccount,
  type FormCategory,
  type TransactionDraft,
} from '@/components/transactions/transaction-draft';
import { TRANSACTION_MESSAGES } from '@/lib/validation/transactions';

/** M3-F01: the Add Transaction form's rules, without a DOM. */

const WALLET = '1c7a4b5f-9a2d-4d3b-8e4f-6b8c9d0e1f2a';
const BANK = '2d8b5c6a-0b3e-4e4c-9f5a-7c9d0e1f2a3b';
const FOOD = '3e9c6d7b-1c4f-4f5d-8a6b-8d0e1f2a3b4c';
const accounts: FormAccount[] = [
  { id: WALLET, name: 'Wallet', currency: 'PHP' },
  { id: BANK, name: 'Bank', currency: 'PHP' },
];
const categories: FormCategory[] = [
  {
    id: FOOD,
    name: 'Food',
    type: 'expense',
    color: '#EA580C',
    icon: 'utensils',
  },
];

function draft(overrides: Partial<TransactionDraft> = {}): TransactionDraft {
  return {
    ...emptyDraft('expense', accounts, null, '2026-11-20'),
    amount: '1,250.50',
    ...overrides,
  };
}

describe('emptyDraft', () => {
  it('starts on the last-used account, today, with nothing typed', () => {
    const fresh = emptyDraft('expense', accounts, BANK, '2026-11-20');
    expect(fresh).toMatchObject({
      accountId: BANK,
      fromAccountId: BANK,
      toAccountId: WALLET,
      occurredOn: '2026-11-20',
      amount: '',
      categoryId: '',
    });
  });

  it('falls back to the first account when the last-used one is gone', () => {
    expect(emptyDraft('income', accounts, 'gone', '2026-11-20').accountId).toBe(
      WALLET,
    );
  });
});

describe('checkDraft', () => {
  it('parses the amount text into minor units with the shared schema', () => {
    const checked = checkDraft(draft({ categoryId: FOOD }), accounts);
    expect(checked).toMatchObject({
      ok: true,
      kind: 'expense',
      amountMinor: 125_050,
      payload: {
        accountId: WALLET,
        type: 'expense',
        categoryId: FOOD,
        currency: 'PHP',
        amount: '1,250.50',
      },
    });
  });

  it('sends an uncategorised choice as null and a blank description as null', () => {
    const checked = checkDraft(draft({ description: '   ' }), accounts);
    expect(checked).toMatchObject({
      ok: true,
      payload: { categoryId: null, description: null },
    });
  });

  it('puts a bad amount on the amount field', () => {
    const checked = checkDraft(draft({ amount: 'abc' }), accounts);
    expect(checked.ok).toBe(false);
    if (!checked.ok) expect(checked.errors.amount).toBeTruthy();
  });

  it('refuses a transfer between the same account, on the destination', () => {
    const checked = checkDraft(
      draft({ kind: 'transfer', fromAccountId: WALLET, toAccountId: WALLET }),
      accounts,
    );
    expect(checked).toEqual({
      ok: false,
      errors: { toAccountId: TRANSACTION_MESSAGES.transferSameAccount },
    });
  });

  it('builds a transfer payload with no category field at all', () => {
    const checked = checkDraft(
      draft({ kind: 'transfer', categoryId: FOOD }),
      accounts,
    );
    expect(checked.ok && checked.payload).not.toHaveProperty('categoryId');
  });
});

describe('errorsFromFields', () => {
  it('keeps a server field error on its field and anything else as the form’s', () => {
    expect(
      errorsFromFields('expense', {
        categoryId: ['Wrong type'],
        currency: ['Wrong currency'],
      }),
    ).toEqual({ categoryId: 'Wrong type', _: 'Wrong currency' });
  });
});

describe('optimisticRows', () => {
  it('shows one marked row for an expense, with its category and account', () => {
    const d = draft({ categoryId: FOOD, description: ' Lunch ' });
    const checked = checkDraft(d, accounts);
    if (!checked.ok) throw new Error('expected valid');
    const [row, ...rest] = optimisticRows(
      d,
      checked,
      accounts,
      categories,
      'x',
      'now',
    );
    expect(rest).toEqual([]);
    expect(row).toMatchObject({
      id: 'optimistic-x',
      type: 'expense',
      amountMinor: 125_050,
      description: 'Lunch',
      account: { id: WALLET, name: 'Wallet' },
      category: { name: 'Food' },
    });
  });

  it('shows both legs of a transfer, out on the source and in on the destination', () => {
    const d = draft({ kind: 'transfer' });
    const checked = checkDraft(d, accounts);
    if (!checked.ok) throw new Error('expected valid');
    const rows = optimisticRows(d, checked, accounts, categories, 'x', 'now');
    expect(rows.map((r) => [r.account.name, r.transferDirection])).toEqual([
      ['Wallet', 'out'],
      ['Bank', 'in'],
    ]);
  });
});

describe('editing (M3-F04)', () => {
  const ID = '4fad7e8c-2d5a-4a6e-9b7c-9e1f2a3b4c5d';
  const item = {
    id: ID,
    accountId: BANK,
    amountMinor: 123_450,
    currency: 'PHP',
    occurredOn: '2026-11-18',
    description: null,
    createdAt: '2026-11-18T00:00:00Z',
    updatedAt: '2026-11-18T00:00:00Z',
    type: 'expense',
    categoryId: FOOD,
    transferGroupId: null,
    transferDirection: null,
    account: { id: BANK, name: 'Bank' },
    category: { id: FOOD, name: 'Food', color: '#EA580C', icon: 'utensils' },
  } as const;

  it('fills the draft from the row, the amount as plain editable text', () => {
    expect(draftFromItem(item)).toEqual({
      kind: 'expense',
      amount: '1234.50',
      accountId: BANK,
      categoryId: FOOD,
      fromAccountId: BANK,
      toAccountId: BANK,
      occurredOn: '2026-11-18',
      description: '',
    });
  });

  it('checks an edit with the update schema, the id named in the payload', () => {
    const checked = checkDraft(draftFromItem(item), accounts, ID);
    expect(checked).toMatchObject({
      ok: true,
      kind: 'expense',
      amountMinor: 123_450,
      payload: { id: ID, accountId: BANK, amount: '1234.50', currency: 'PHP' },
    });
  });

  it('refuses an edit whose id is not a uuid, as the server would', () => {
    const checked = checkDraft(draftFromItem(item), accounts, 'nope');
    expect(checked.ok).toBe(false);
  });
});
