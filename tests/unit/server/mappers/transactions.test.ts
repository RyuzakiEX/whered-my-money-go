import { describe, expect, it } from 'vitest';

import {
  toDomainTransaction,
  toTransactionListItem,
  type TransactionListRow,
  type TransactionRow,
} from '@/lib/server/mappers/transactions';

/** M3-B06: transaction rows -> the Transaction union. */

const expenseRow: TransactionRow = {
  id: 't1',
  account_id: 'a1',
  category_id: 'c1',
  type: 'expense',
  amount_minor: 12345,
  currency: 'PHP',
  occurred_on: '2026-11-20',
  description: 'Lunch',
  transfer_group_id: null,
  transfer_direction: null,
  created_at: '2026-11-20T04:00:00Z',
  updated_at: '2026-11-20T04:00:00Z',
};

const legRow: TransactionRow = {
  ...expenseRow,
  id: 't2',
  category_id: null,
  type: 'transfer',
  transfer_group_id: 'g1',
  transfer_direction: 'out',
};

describe('toDomainTransaction', () => {
  it('maps income or expense, amount kept in integer minor units', () => {
    expect(toDomainTransaction(expenseRow)).toEqual({
      id: 't1',
      accountId: 'a1',
      categoryId: 'c1',
      type: 'expense',
      amountMinor: 12345,
      currency: 'PHP',
      occurredOn: '2026-11-20',
      description: 'Lunch',
      transferGroupId: null,
      transferDirection: null,
      createdAt: '2026-11-20T04:00:00Z',
      updatedAt: '2026-11-20T04:00:00Z',
    });
  });

  it('maps a transfer leg with its group and direction', () => {
    expect(toDomainTransaction(legRow)).toMatchObject({
      type: 'transfer',
      categoryId: null,
      transferGroupId: 'g1',
      transferDirection: 'out',
    });
  });

  // Each is ruled out by a check constraint; a row that slipped past one
  // would be signed wrongly in every balance, so the mapper refuses it.
  it('throws on a row of the wrong shape rather than mis-signing it', () => {
    const bad: TransactionRow[] = [
      { ...legRow, transfer_group_id: null },
      { ...legRow, transfer_direction: null },
      { ...legRow, category_id: 'c1' },
      { ...expenseRow, transfer_group_id: 'g1' },
      { ...expenseRow, transfer_direction: 'in' },
      { ...expenseRow, currency: 'XYZ' },
    ];
    for (const row of bad) {
      expect(() => toDomainTransaction(row), JSON.stringify(row)).toThrow();
    }
  });
});

describe('toTransactionListItem', () => {
  const listRow: TransactionListRow = {
    ...expenseRow,
    account: { id: 'a1', name: 'Wallet' },
    category: { id: 'c1', name: 'Food', color: '#FF8800', icon: 'utensils' },
  };

  it('carries the account name and the category chip', () => {
    expect(toTransactionListItem(listRow)).toMatchObject({
      id: 't1',
      account: { id: 'a1', name: 'Wallet' },
      category: { id: 'c1', name: 'Food', color: '#FF8800', icon: 'utensils' },
    });
  });

  it('allows no category', () => {
    expect(
      toTransactionListItem({ ...listRow, category: null }).category,
    ).toBeNull();
  });

  it('throws when the account is unreadable: a policy bug, never hidden', () => {
    expect(() =>
      toTransactionListItem({ ...listRow, account: null }),
    ).toThrow();
  });
});
