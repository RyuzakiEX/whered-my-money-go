'use server';

// The transaction list's Server Action adapter (M3-F02, M3-F03): the next
// page for "Load more", under the same filters as the page it extends. An
// endpoint anyone can call with anything, so both arguments are checked:
// the filters are the view's query string, re-validated by the same parser
// the page uses, and the cursor must be one listTransactions issued. The
// user comes from the session inside listTransactions, and RLS scopes rows.

import type { FeedPage } from '@/components/transactions/transaction-feed';
import { getProfile } from '@/lib/server/queries/profile';
import {
  isTransactionCursor,
  listTransactions,
} from '@/lib/server/queries/transactions';
import { todayIn } from '@/lib/utils/today';
import {
  filtersToListOptions,
  parseTransactionFilters,
} from '@/lib/validation/transaction-filters';

const END: FeedPage = { items: [], nextCursor: null };

export async function loadMoreTransactions(
  search: unknown,
  cursor: unknown,
): Promise<FeedPage> {
  // listTransactions restarts from the first page on an unusable cursor;
  // here that would repeat rows the user already has, so it ends the list.
  if (typeof cursor !== 'string' || !isTransactionCursor(cursor)) return END;
  if (typeof search !== 'string') return END;
  const profile = await getProfile();
  if (!profile) return END;
  const filters = parseTransactionFilters(
    Object.fromEntries(new URLSearchParams(search)),
  );
  return listTransactions({
    ...filtersToListOptions(filters, todayIn(profile.timezone)),
    cursor,
  });
}
