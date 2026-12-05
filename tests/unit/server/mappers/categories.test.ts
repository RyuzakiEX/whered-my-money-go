import { describe, expect, it } from 'vitest';

import {
  toCategoryListItem,
  type CategoryListRow,
} from '@/lib/server/mappers/categories';

/** listCategories' mapper (M3-B08). */

const row: CategoryListRow = {
  id: '2d8b5c6a-0b3e-4e4c-9f5a-7c9d0e1f2a3b',
  name: 'Food',
  type: 'expense',
  color: '#EA580C',
  icon: 'utensils',
  is_default: true,
  archived_at: null,
  created_at: '2026-11-16T00:00:00+00:00',
  transactions: [{ count: 3 }],
};

describe('toCategoryListItem', () => {
  it('maps every column and the embedded count to the domain shape', () => {
    expect(toCategoryListItem(row)).toEqual({
      id: row.id,
      name: 'Food',
      type: 'expense',
      color: '#EA580C',
      icon: 'utensils',
      isDefault: true,
      archivedAt: null,
      createdAt: '2026-11-16T00:00:00+00:00',
      transactionCount: 3,
    });
  });

  it('keeps a zero count as zero', () => {
    expect(
      toCategoryListItem({ ...row, transactions: [{ count: 0 }] })
        .transactionCount,
    ).toBe(0);
  });

  // A missing count must not read as "unused": the delete confirmation and
  // the type lock are shown from it.
  it('throws rather than guess when the count is missing', () => {
    expect(() => toCategoryListItem({ ...row, transactions: [] })).toThrow(
      'missing its transaction count',
    );
  });
});
