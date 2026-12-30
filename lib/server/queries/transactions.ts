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
import type {
  TransactionListItem,
  TransactionRecreate,
  TransactionType,
} from '@/lib/core/types';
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
import { formatMinorForInput } from '@/lib/utils/format-money';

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

/** The user's goal contributions linked to these rows, by the row's leg. */
async function goalLinksOf(
  supabase: Awaited<ReturnType<typeof createServerSupabaseClient>>,
  userId: string,
  rows: readonly { id: string; leg: 'out' | 'in' }[],
): Promise<Pick<TransactionRecreate, 'goalLinks'>> {
  const { data, error } = await supabase
    .from('goal_contributions')
    .select('id, transaction_id')
    .in(
      'transaction_id',
      rows.map((row) => row.id),
    )
    .eq('user_id', userId);
  if (error) throw new Error(`goal links read failed: ${error.code}`);
  if (data.length === 0) return {};
  return {
    goalLinks: data.map((link) => ({
      contributionId: link.id,
      leg: rows.find((row) => row.id === link.transaction_id)?.leg ?? 'out',
    })),
  };
}

/**
 * The input that recreates a transaction, read just before it is deleted so
 * the undo toast can put it back (M3-F04): both legs' accounts for a
 * transfer, since a filtered list may show only one. Null for an id that is
 * malformed, missing, or another user's. The amount is written out from
 * the integer, never through a float. Goal contributions linked to the row
 * come too, since the delete clears their link, and so does the recurring
 * occurrence it settled: without it the bill would be projected again.
 */
export async function recreateInput(
  id: string,
): Promise<TransactionRecreate | null> {
  if (!isUuid(id)) return null;
  const supabase = await createServerSupabaseClient();
  const userId = await sessionUserId(supabase);
  if (!userId) return null;

  const columns =
    'account_id, type, category_id, amount_minor, currency, occurred_on, description, transfer_group_id, transfer_direction, recurring_transaction_id, recurring_occurrence_on, rule:recurring_transactions(frequency, start_on)';
  const { data: row, error } = await supabase
    .from('transactions')
    .select(columns)
    .eq('id', id)
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw new Error(`transactions read failed: ${error.code}`);
  if (!row) return null;

  const amount = formatMinorForInput(row.amount_minor, row.currency);
  if (row.type !== 'transfer' || row.transfer_group_id === null) {
    if (row.type === 'transfer') return null;
    return {
      ...(await goalLinksOf(supabase, userId, [{ id, leg: 'out' }])),
      kind: 'single',
      input: {
        accountId: row.account_id,
        type: row.type,
        categoryId: row.category_id,
        amount,
        currency: row.currency,
        occurredOn: row.occurred_on,
        description: row.description,
      },
      ...(row.recurring_transaction_id !== null &&
      row.recurring_occurrence_on !== null &&
      row.rule !== null
        ? {
            recurringLink: {
              ruleId: row.recurring_transaction_id,
              occurrenceOn: row.recurring_occurrence_on,
              startOn: row.rule.start_on,
              frequency: row.rule.frequency,
            },
          }
        : {}),
    };
  }
  const { data: legs, error: legsError } = await supabase
    .from('transactions')
    .select('id, account_id, transfer_direction')
    .eq('transfer_group_id', row.transfer_group_id)
    .eq('user_id', userId);
  if (legsError) throw new Error(`transactions read failed: ${legsError.code}`);
  const out = legs.find((leg) => leg.transfer_direction === 'out');
  const into = legs.find((leg) => leg.transfer_direction === 'in');
  if (!out || !into) return null;
  return {
    ...(await goalLinksOf(supabase, userId, [
      { id: out.id, leg: 'out' },
      { id: into.id, leg: 'in' },
    ])),
    kind: 'transfer',
    input: {
      fromAccountId: out.account_id,
      toAccountId: into.account_id,
      amount,
      currency: row.currency,
      occurredOn: row.occurred_on,
      description: row.description,
    },
  };
}
