// The transactions list (M3-F02): every transaction the user recorded,
// grouped by day, newest first, with scheduled (future-dated) ones above
// today. Part of spec §31 Q2–Q4 ("where did it go?"), proved end to end in
// M3-B10.
//
// A Server Component reading RLS-scoped data through listTransactions. The
// only client code is the feed's "Load more" (and, from M3-F03/F04, the
// filter bar and row actions).

import type { Metadata } from 'next';
import { redirect } from 'next/navigation';

import { TransactionFeed } from '@/components/transactions/transaction-feed';
import { getProfile } from '@/lib/server/queries/profile';
import { listTransactions } from '@/lib/server/queries/transactions';
import { todayIn } from '@/lib/utils/today';

import { loadMoreTransactions } from './actions';

export const metadata: Metadata = { title: 'Transactions' };

export default async function TransactionsPage() {
  const [profile, page] = await Promise.all([getProfile(), listTransactions()]);
  if (!profile) redirect('/auth/signout');

  // The user's own today: whether a row is scheduled depends on the calendar
  // date in their timezone, not the server's.
  const today = todayIn(profile.timezone);

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
      <h1 tabIndex={-1} className="text-2xl font-semibold outline-none">
        Transactions
      </h1>
      {/* The feed renders the empty state itself, so the first transaction
          shows the moment it is saved, before the server confirms it. */}
      <TransactionFeed
        initial={page}
        today={today}
        loadMore={loadMoreTransactions}
        empty={
          <section
            aria-labelledby="empty-title"
            className="flex flex-col items-start gap-2 rounded-xl p-6 ring-1 ring-foreground/10"
          >
            <h2 id="empty-title" className="text-lg font-semibold">
              Nothing here yet
            </h2>
            <p className="text-muted-foreground">
              Every peso has a story. Tap <strong>Add Transaction</strong> to
              log your first one: what you earned, what you spent, or money you
              moved between accounts.
            </p>
          </section>
        }
      />
    </div>
  );
}
