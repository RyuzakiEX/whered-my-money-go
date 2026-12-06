import { describe, expect, it } from 'vitest';

import {
  groupByDate,
  moneyDirection,
  signedAmount,
} from '@/components/transactions/transaction-display';
import type { TransactionListItem } from '@/lib/core/types';

/** M3-F02: how a row reads its direction, and how the list groups by day. */

let seq = 0;
function item(
  overrides: Partial<TransactionListItem> = {},
): TransactionListItem {
  seq += 1;
  return {
    id: `t${String(seq)}`,
    accountId: 'a1',
    amountMinor: 12_345,
    currency: 'PHP',
    occurredOn: '2026-11-20',
    description: null,
    createdAt: '2026-11-20T00:00:00Z',
    updatedAt: '2026-11-20T00:00:00Z',
    type: 'expense',
    categoryId: null,
    transferGroupId: null,
    transferDirection: null,
    account: { id: 'a1', name: 'Wallet' },
    category: null,
    ...overrides,
  } as TransactionListItem;
}

describe('moneyDirection', () => {
  it('reads income as in and expense as out', () => {
    expect(moneyDirection(item({ type: 'income' }))).toBe('in');
    expect(moneyDirection(item({ type: 'expense' }))).toBe('out');
  });

  it('reads a transfer leg by its direction', () => {
    const leg = (transferDirection: 'in' | 'out') =>
      item({
        type: 'transfer',
        transferGroupId: 'g1',
        transferDirection,
      });
    expect(moneyDirection(leg('in'))).toBe('in');
    expect(moneyDirection(leg('out'))).toBe('out');
  });
});

describe('signedAmount', () => {
  // An explicit sign on both sides, so direction never rests on colour alone.
  it('puts + on money in and − (U+2212) on money out', () => {
    expect(signedAmount(item({ type: 'income' }))).toBe('+₱123.45');
    expect(signedAmount(item({ type: 'expense' }))).toBe('−₱123.45');
  });

  it('formats in the row’s own currency', () => {
    expect(
      signedAmount(
        item({ type: 'expense', currency: 'JPY', amountMinor: 500 }),
      ),
    ).toBe('−¥500');
  });
});

describe('groupByDate', () => {
  it('groups rows by day, keeping the list’s order', () => {
    const rows = [
      item({ occurredOn: '2026-11-20' }),
      item({ occurredOn: '2026-11-20' }),
      item({ occurredOn: '2026-11-18' }),
    ];
    expect(
      groupByDate(rows, '2026-11-25').map((g) => [g.date, g.items.length]),
    ).toEqual([
      ['2026-11-20', 2],
      ['2026-11-18', 1],
    ]);
  });

  it('marks days after today as scheduled, and today itself as not', () => {
    const groups = groupByDate(
      [
        item({ occurredOn: '2026-12-01' }),
        item({ occurredOn: '2026-11-25' }),
        item({ occurredOn: '2026-11-24' }),
      ],
      '2026-11-25',
    );
    expect(groups.map((g) => g.scheduled)).toEqual([true, false, false]);
  });

  it('merges a day split across two loaded pages into one group', () => {
    const groups = groupByDate(
      [item({ occurredOn: '2026-11-20' }), item({ occurredOn: '2026-11-20' })],
      '2026-11-25',
    );
    expect(groups).toHaveLength(1);
  });

  it('is empty for no rows', () => {
    expect(groupByDate([], '2026-11-25')).toEqual([]);
  });
});
