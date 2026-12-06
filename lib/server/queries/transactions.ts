// Transaction reads (M3-B06).
//
// MAY BE IMPORTED BY: app/ Server Components, lib/server/actions/**.
//
// The user comes from the verified session, never from an argument, and RLS
// scopes every read to that same user. Throws on an infrastructure failure —
// reads do not return an envelope (docs/architecture/api-and-data-access.md).
//
// The list includes scheduled (future-dated) transactions: they are rows the
// user recorded, and the list page shows them above today. Every TOTAL must
// still exclude them (docs/domain/safe-to-spend.md#the-mvp-degradation-path).

import { z } from 'zod';

import { TRANSACTION_TYPES } from '@/lib/core/types';
import type { TransactionListItem, TransactionType } from '@/lib/core/types';
import { sessionUserId } from '@/lib/server/auth/session';
import {
  TRANSACTION_LIST_COLUMNS,
  toTransactionListItem,
} from '@/lib/server/mappers/transactions';
import {
  DEFAULT_TRANSACTION_SORT,
  SEARCH_MAX_LENGTH,
  SORT_SPECS,
  TRANSACTION_SORTS,
  decodeCursor,
  descriptionPattern,
  encodeCursor,
  keysetBound,
  keysetFilter,
} from '@/lib/server/queries/transaction-keyset';
import type { TransactionSort } from '@/lib/server/queries/transaction-keyset';
import { createServerSupabaseClient } from '@/lib/server/supabase/server';

export type { TransactionSort } from '@/lib/server/queries/transaction-keyset';
export {
  DEFAULT_TRANSACTION_SORT,
  SEARCH_MAX_LENGTH,
  TRANSACTION_SORTS,
} from '@/lib/server/queries/transaction-keyset';

/**
 * Whether `cursor` is one this module issued for `sort`. listTransactions
 * restarts from the first page on any other, which is right for a hand-edited
 * URL but would repeat rows for "Load more" (M3-F02), so that path asks first.
 */
export function isTransactionCursor(
  cursor: string,
  sort: TransactionSort = DEFAULT_TRANSACTION_SORT,
): boolean {
  return decodeCursor(cursor, sort) !== null;
}

export const DEFAULT_PAGE_SIZE = 50;
export const MAX_PAGE_SIZE = 100;

export interface ListTransactionsOptions {
  readonly accountId?: string;
  readonly categoryId?: string;
  readonly type?: TransactionType;
  /** Inclusive calendar dates, `YYYY-MM-DD`. Either end may be left open. */
  readonly from?: string;
  readonly to?: string;
  /** Matched case-insensitively, as literal text, anywhere in the description. */
  readonly search?: string;
  readonly sort?: TransactionSort;
  /** From the previous page's `nextCursor`; absent for the first page. */
  readonly cursor?: string | null;
  readonly limit?: number;
}

export interface TransactionPage {
  readonly items: readonly TransactionListItem[];
  /** Pass back as `cursor` for the next page; null on the last page. */
  readonly nextCursor: string | null;
}

const EMPTY_PAGE: TransactionPage = { items: [], nextCursor: null };

const isUuid = (id: string) => z.uuid().safeParse(id).success;

const optionsSchema = z.object({
  type: z.enum(TRANSACTION_TYPES).optional(),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  search: z.string().max(SEARCH_MAX_LENGTH).optional(),
  sort: z.enum(TRANSACTION_SORTS).default(DEFAULT_TRANSACTION_SORT),
  limit: z.number().int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE),
});

/**
 * One page of the user's transactions, filtered by any combination of
 * account, category, type, date range, and description, in the given order.
 *
 * An account or category id that is malformed, missing, or another user's
 * names nothing, so it yields an empty page — "not yours" reads as "not
 * there". Any other invalid option is a caller bug and throws: the filter bar
 * validates URL params and falls back to defaults before calling this
 * (M3-F03). An unusable cursor restarts from the first page.
 */
export async function listTransactions(
  options: ListTransactionsOptions = {},
): Promise<TransactionPage> {
  const { type, from, to, search, sort, limit } = optionsSchema.parse(options);
  if (options.accountId !== undefined && !isUuid(options.accountId)) {
    return EMPTY_PAGE;
  }
  if (options.categoryId !== undefined && !isUuid(options.categoryId)) {
    return EMPTY_PAGE;
  }

  const supabase = await createServerSupabaseClient();
  const userId = await sessionUserId(supabase);
  if (!userId) return EMPTY_PAGE;

  let query = supabase
    .from('transactions')
    .select(TRANSACTION_LIST_COLUMNS)
    .eq('user_id', userId);
  if (options.accountId !== undefined) {
    query = query.eq('account_id', options.accountId);
  }
  if (options.categoryId !== undefined) {
    query = query.eq('category_id', options.categoryId);
  }
  if (type !== undefined) query = query.eq('type', type);
  if (from !== undefined) query = query.gte('occurred_on', from);
  if (to !== undefined) query = query.lte('occurred_on', to);
  const pattern = search === undefined ? null : descriptionPattern(search);
  if (pattern !== null) query = query.filter('description', 'imatch', pattern);

  const position = options.cursor ? decodeCursor(options.cursor, sort) : null;
  if (position) {
    const bound = keysetBound(position);
    query = query
      .filter(bound.column, bound.operator, bound.value)
      .or(keysetFilter(position));
  }

  const { column, ascending } = SORT_SPECS[sort];
  // One row more than the page: if it exists, there is a next page.
  const { data, error } = await query
    .order(column, { ascending })
    .order('id', { ascending })
    .limit(limit + 1);
  if (error) throw new Error(`transactions read failed: ${error.code}`);

  const items = data.slice(0, limit).map(toTransactionListItem);
  const last = items.at(-1);
  const nextCursor =
    data.length > limit && last
      ? encodeCursor({
          sort,
          key: column === 'occurred_on' ? last.occurredOn : last.amountMinor,
          id: last.id,
        })
      : null;
  return { items, nextCursor };
}

/**
 * The account of the user's most recently RECORDED transaction (by
 * created_at, not occurred_on: backdating a receipt does not make its account
 * the one in use), or null with none. The Add Transaction sheet starts on it
 * (M3-F01). An archived account is the caller's to skip: it only offers
 * active ones.
 */
export async function lastUsedAccountId(): Promise<string | null> {
  const supabase = await createServerSupabaseClient();
  const userId = await sessionUserId(supabase);
  if (!userId) return null;
  const { data, error } = await supabase
    .from('transactions')
    .select('account_id')
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`transactions read failed: ${error.code}`);
  return data?.account_id ?? null;
}
