// The transactions list (M3-F02): every transaction the user recorded,
// grouped by day, newest first, with scheduled (future-dated) ones above
// today. Part of spec §31 Q2–Q4 ("where did it go?"), proved end to end in
// M3-B10.
//
// A Server Component reading RLS-scoped data through listTransactions. The
// client code is the feed's "Load more" and the filter bar (M3-F03), whose
// state is the URL: this page reads it, validates it, and queries with it.

import type { Metadata } from 'next';
import { redirect } from 'next/navigation';

import Link from 'next/link';

import { TransactionFeed } from '@/components/transactions/transaction-feed';
import { TransactionFilterBar } from '@/components/transactions/transaction-filter-bar';
import { listAccounts } from '@/lib/server/queries/accounts';
import { listCategories } from '@/lib/server/queries/categories';
import { getProfile } from '@/lib/server/queries/profile';
import {
  listTransactions,
  MAX_PAGE_SIZE,
} from '@/lib/server/queries/transactions';
import { todayIn } from '@/lib/utils/today';
import {
  filtersToListOptions,
  filtersToSearch,
  hasActiveFilters,
  parseTransactionFilters,
} from '@/lib/validation/transaction-filters';

import { loadMoreTransactions } from './actions';

export const metadata: Metadata = { title: 'Transactions' };

export default async function TransactionsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [profile, params, accounts, categories] = await Promise.all([
    getProfile(),
    searchParams,
    // Archived accounts too: their history is still worth filtering to.
    listAccounts({ includeArchived: true }),
    listCategories(),
  ]);
  if (!profile) redirect('/auth/signout');

  // The user's own today: whether a row is scheduled, and where "this
  // month" starts, depend on the calendar date in their timezone.
  const today = todayIn(profile.timezone);
  const filters = parseTransactionFilters(params);
  const search = filtersToSearch(filters);
  const filtered = hasActiveFilters(filters);
  const page = await listTransactions({
    ...filtersToListOptions(filters, today),
    // One day is what a link to a transaction opens (transactionHref), and
    // its row must be on the page. Past this many in a day, "Load more" has it.
    ...(filters.from !== undefined && filters.from === filters.to
      ? { limit: MAX_PAGE_SIZE }
      : {}),
  });

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
      <h1 tabIndex={-1} className="text-2xl font-semibold outline-none">
        Transactions
      </h1>
      {filtered || page.items.length > 0 ? (
        <TransactionFilterBar
          filters={filters}
          accounts={accounts.map(({ id, name, archivedAt }) => ({
            id,
            name: archivedAt ? `${name} (archived)` : name,
          }))}
          categories={categories.map(({ id, name, type }) => ({
            id,
            name,
            type,
          }))}
        />
      ) : null}
      {/* The feed renders the empty state itself, so the first transaction
          shows the moment it is saved, before the server confirms it. Keyed
          by the filters, so pages loaded under one view never leak into the
          next. */}
      <TransactionFeed
        key={search}
        initial={page}
        today={today}
        filtered={filtered}
        loadMore={loadMoreTransactions.bind(null, search)}
        empty={
          filtered ? (
            <section
              aria-labelledby="empty-title"
              className="flex flex-col items-start gap-2 rounded-xl p-6 ring-1 ring-foreground/10"
            >
              <h2 id="empty-title" className="text-lg font-semibold">
                No matches
              </h2>
              <p className="text-muted-foreground">
                Nothing fits these filters. Loosen one, or{' '}
                <Link
                  href="/transactions"
                  className="font-medium text-foreground underline underline-offset-4"
                >
                  clear them all
                </Link>
                .
              </p>
            </section>
          ) : (
            <section
              aria-labelledby="empty-title"
              className="flex flex-col items-start gap-2 rounded-xl p-6 ring-1 ring-foreground/10"
            >
              <h2 id="empty-title" className="text-lg font-semibold">
                Nothing here yet
              </h2>
              <p className="text-muted-foreground">
                Every peso has a story. Tap <strong>Add Transaction</strong> to
                log your first one: what you earned, what you spent, or money
                you moved between accounts.
              </p>
            </section>
          )
        }
      />
    </div>
  );
}
