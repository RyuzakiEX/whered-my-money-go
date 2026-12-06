'use server';

// The transaction list's Server Action adapter (M3-F02): the next page for
// "Load more". An endpoint anyone can call with anything, so the cursor is
// checked to be a string and nothing else is read from the input; the user
// comes from the session inside listTransactions, and RLS scopes the rows.

import type { FeedPage } from '@/components/transactions/transaction-feed';
import {
  isTransactionCursor,
  listTransactions,
} from '@/lib/server/queries/transactions';

export async function loadMoreTransactions(cursor: unknown): Promise<FeedPage> {
  // listTransactions restarts from the first page on an unusable cursor;
  // here that would repeat rows the user already has, so it ends the list.
  if (typeof cursor !== 'string' || !isTransactionCursor(cursor)) {
    return { items: [], nextCursor: null };
  }
  return listTransactions({ cursor });
}
