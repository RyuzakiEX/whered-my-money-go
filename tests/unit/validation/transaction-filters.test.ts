import { describe, expect, it } from 'vitest';

import {
  filtersToListOptions,
  filtersToSearch,
  hasActiveFilters,
  parseTransactionFilters,
} from '@/lib/validation/transaction-filters';

/**
 * M3-F03: the transactions view's URL params. Hand-edited URLs fall back to
 * the default instead of throwing, and defaults never appear in the URL
 * (docs/architecture/state-and-caching.md#url-as-view-state).
 */

const ACCOUNT = '1c7a4b5f-9a2d-4d3b-8e4f-6b8c9d0e1f2a';
const CATEGORY = '3e9c6d7b-1c4f-4f5d-8a6b-8d0e1f2a3b4c';

describe('parseTransactionFilters', () => {
  it('reads every filter', () => {
    expect(
      parseTransactionFilters({
        q: ' lunch ',
        account: ACCOUNT,
        category: CATEGORY,
        type: 'expense',
        range: 'last-month',
      }),
    ).toEqual({
      q: 'lunch',
      account: ACCOUNT,
      category: CATEGORY,
      type: 'expense',
      range: 'last-month',
    });
  });

  it('falls back to the default for ?type=nonsense, keeping the rest', () => {
    expect(parseTransactionFilters({ type: 'nonsense', q: 'rent' })).toEqual({
      q: 'rent',
    });
  });

  it('drops a malformed id, an unknown range, and a repeated param', () => {
    expect(
      parseTransactionFilters({
        account: 'not-a-uuid',
        category: [CATEGORY, CATEGORY],
        range: 'forever',
      }),
    ).toEqual({});
  });

  it('drops an empty or overlong search', () => {
    expect(parseTransactionFilters({ q: '   ' })).toEqual({});
    expect(parseTransactionFilters({ q: 'x'.repeat(201) })).toEqual({});
  });

  it('reads a custom range, open-ended on either side', () => {
    expect(
      parseTransactionFilters({
        range: 'custom',
        from: '2026-09-01',
        to: '2026-09-30',
      }),
    ).toEqual({ range: 'custom', from: '2026-09-01', to: '2026-09-30' });
    expect(parseTransactionFilters({ from: '2026-09-01' })).toEqual({
      range: 'custom',
      from: '2026-09-01',
    });
  });

  it('drops impossible or reversed dates, and dates beside a preset', () => {
    expect(parseTransactionFilters({ from: '2026-02-30' })).toEqual({});
    expect(
      parseTransactionFilters({ from: '2026-09-30', to: '2026-09-01' }),
    ).toEqual({});
    expect(
      parseTransactionFilters({ range: 'this-year', from: '2026-01-05' }),
    ).toEqual({ range: 'this-year' });
    expect(parseTransactionFilters({ range: 'custom' })).toEqual({});
  });
});

describe('filtersToSearch', () => {
  it('is empty for the default view: a clean URL', () => {
    expect(filtersToSearch({})).toBe('');
  });

  it('writes only what is set, in a stable order', () => {
    expect(
      filtersToSearch({ type: 'income', q: 'pay day', range: 'this-month' }),
    ).toBe('?q=pay+day&type=income&range=this-month');
  });

  it('round-trips through the parser', () => {
    const filters = {
      q: '50% off',
      account: ACCOUNT,
      range: 'custom' as const,
      from: '2026-01-01',
      to: '2026-01-31',
    };
    const params = Object.fromEntries(
      new URLSearchParams(filtersToSearch(filters)),
    );
    expect(parseTransactionFilters(params)).toEqual(filters);
  });
});

describe('filtersToListOptions', () => {
  it('resolves a preset against the injected today', () => {
    expect(
      filtersToListOptions(
        { range: 'this-month', category: CATEGORY, q: 'food' },
        '2026-11-20',
      ),
    ).toEqual({
      categoryId: CATEGORY,
      search: 'food',
      from: '2026-11-01',
      to: '2026-11-30',
    });
  });

  it('passes a custom range through, and nothing for no filters', () => {
    expect(
      filtersToListOptions({ range: 'custom', to: '2026-01-31' }, '2026-11-20'),
    ).toEqual({ to: '2026-01-31' });
    expect(filtersToListOptions({}, '2026-11-20')).toEqual({});
  });
});

describe('hasActiveFilters', () => {
  it('is false only for the default view', () => {
    expect(hasActiveFilters({})).toBe(false);
    expect(hasActiveFilters({ type: 'transfer' })).toBe(true);
  });
});
