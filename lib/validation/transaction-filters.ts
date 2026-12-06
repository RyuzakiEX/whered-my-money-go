/**
 * The transactions view's URL params (M3-F03), per
 * docs/architecture/state-and-caching.md#url-as-view-state: short keys, ISO
 * dates, defaults omitted, and every param validated on its own so a
 * hand-edited one falls back to its default instead of throwing — a bad
 * `?type=` keeps the search that came with it.
 *
 * Shared by the page (reads the URL), the filter bar (writes it), and the
 * "Load more" action (re-validates what a client sends back).
 */

import { z } from 'zod';

import {
  DATE_RANGE_PRESETS,
  presetRange,
  type DateRangePreset,
} from '@/lib/core/dates/date-range';
import { TRANSACTION_TYPES, type TransactionType } from '@/lib/core/types';

import { isCalendarDateInRange } from './calendar-date';

/** The description search's limit; listTransactions enforces the same. */
export const FILTER_SEARCH_MAX = 200;

export interface TransactionFilters {
  readonly q?: string;
  readonly account?: string;
  readonly category?: string;
  readonly type?: TransactionType;
  /** A spec §16 preset, or `custom` with `from` and/or `to`. */
  readonly range?: DateRangePreset | 'custom';
  readonly from?: string;
  readonly to?: string;
}

type Params = Readonly<Record<string, string | readonly string[] | undefined>>;

const uuid = z.uuid();
const type = z.enum(TRANSACTION_TYPES);
const preset = z.enum(DATE_RANGE_PRESETS);

/** A param given exactly once; a repeated one is ambiguous, so dropped. */
const single = (value: Params[string]) =>
  typeof value === 'string' ? value : undefined;

const date = (value: string | undefined) =>
  value !== undefined && isCalendarDateInRange(value) ? value : undefined;

export function parseTransactionFilters(params: Params): TransactionFilters {
  const filters: {
    -readonly [K in keyof TransactionFilters]: TransactionFilters[K];
  } = {};

  const q = single(params['q'])?.trim();
  if (q && q.length <= FILTER_SEARCH_MAX) filters.q = q;

  const account = uuid.safeParse(single(params['account']));
  if (account.success) filters.account = account.data;
  const category = uuid.safeParse(single(params['category']));
  if (category.success) filters.category = category.data;

  const parsedType = type.safeParse(single(params['type']));
  if (parsedType.success) filters.type = parsedType.data;

  const range = single(params['range']);
  const parsedPreset = preset.safeParse(range);
  if (parsedPreset.success) {
    // A preset decides the dates; any from/to beside it are stale.
    filters.range = parsedPreset.data;
  } else if (range === undefined || range === 'custom') {
    const from = date(single(params['from']));
    const to = date(single(params['to']));
    // Fixed-width YYYY-MM-DD strings order as the dates they name.
    const reversed = from !== undefined && to !== undefined && from > to;
    if (!reversed && (from !== undefined || to !== undefined)) {
      filters.range = 'custom';
      if (from !== undefined) filters.from = from;
      if (to !== undefined) filters.to = to;
    }
  }
  return filters;
}

/** The query string for `filters`: `''` for the default view. */
export function filtersToSearch(filters: TransactionFilters): string {
  const params = new URLSearchParams();
  const put = (key: string, value: string | undefined) => {
    if (value !== undefined) params.set(key, value);
  };
  put('q', filters.q);
  put('account', filters.account);
  put('category', filters.category);
  put('type', filters.type);
  put('range', filters.range);
  if (filters.range === 'custom') {
    put('from', filters.from);
    put('to', filters.to);
  }
  const text = params.toString();
  return text ? `?${text}` : '';
}

export function hasActiveFilters(filters: TransactionFilters): boolean {
  return filtersToSearch(filters) !== '';
}

/** What listTransactions takes, with a preset resolved on `today`. */
export function filtersToListOptions(
  filters: TransactionFilters,
  today: string,
): {
  search?: string;
  accountId?: string;
  categoryId?: string;
  type?: TransactionType;
  from?: string;
  to?: string;
} {
  const dates =
    filters.range === undefined
      ? {}
      : filters.range === 'custom'
        ? { from: filters.from, to: filters.to }
        : presetRange(filters.range, today);
  const options = {
    search: filters.q,
    accountId: filters.account,
    categoryId: filters.category,
    type: filters.type,
    from: dates.from,
    to: dates.to,
  };
  return Object.fromEntries(
    Object.entries(options).filter(([, value]) => value !== undefined),
  );
}
