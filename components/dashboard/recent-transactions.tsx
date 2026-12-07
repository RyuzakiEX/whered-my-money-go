// The dashboard's recent transactions (M4-F04): the latest actual rows from
// the summary (M4-B03 reads to `today`, so nothing scheduled appears), drawn
// with the transaction list's own row and actions menu (M3-F02, M3-F04) so
// the two never drift. Edit opens the one sheet in the (app) layout.

import { ArrowRightIcon } from 'lucide-react';
import Link from 'next/link';

import { AddTransactionButton } from '@/components/shell/add-transaction-button';
import { groupByDate } from '@/components/transactions/transaction-display';
import { TransactionRow } from '@/components/transactions/transaction-row';
import { TransactionRowActions } from '@/components/transactions/transaction-row-actions';
import type { TransactionListItem } from '@/lib/core/types';
import { formatCalendarDate } from '@/lib/utils/format-date';

export function RecentTransactions({
  items,
  today,
}: {
  items: readonly TransactionListItem[];
  /** The user's calendar date. */
  today: string;
}) {
  if (items.length === 0) {
    return (
      <div className="flex flex-col items-start gap-3 rounded-lg border border-dashed p-6">
        <p className="text-muted-foreground">
          Nothing here yet. Once you record something, your latest transactions
          show up right here.
        </p>
        <AddTransactionButton
          className="w-auto"
          label="Add your first transaction"
        />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {groupByDate(items, today).map((group) => (
        <section
          key={group.date}
          aria-labelledby={`recent-${group.date}`}
          className="flex flex-col gap-1"
        >
          <h3
            id={`recent-${group.date}`}
            className="text-sm font-semibold text-muted-foreground"
          >
            {formatCalendarDate(group.date)}
          </h3>
          <ul className="flex flex-col divide-y">
            {group.items.map((item) => (
              <TransactionRow
                key={item.id}
                item={item}
                actions={<TransactionRowActions item={item} />}
              />
            ))}
          </ul>
        </section>
      ))}
      <Link
        href="/transactions"
        className="inline-flex min-h-11 items-center gap-1 self-start font-medium underline-offset-4 hover:underline"
      >
        View all transactions
        <ArrowRightIcon aria-hidden className="size-4" />
      </Link>
    </div>
  );
}
