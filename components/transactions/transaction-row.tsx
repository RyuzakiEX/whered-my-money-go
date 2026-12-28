// One line of the transaction list (M3-F02). Presentational and hook-free, so
// the Server Component page and the client feed render the same markup.

import type { ReactNode } from 'react';

import { CategoryIcon } from '@/components/categories/category-icon';
import { cn } from '@/components/ui/cn';
import type { TransactionListItem } from '@/lib/core/types';
import { transactionAnchor } from '@/lib/utils/source-links';

import { moneyDirection, signedAmount } from './transaction-display';

/** What the row says when it has no description of its own. */
export function titleOf(item: TransactionListItem): string {
  if (item.description) return item.description;
  if (item.type === 'transfer') {
    return item.transferDirection === 'out' ? 'Transfer out' : 'Transfer in';
  }
  return item.category?.name ?? (item.type === 'income' ? 'Income' : 'Expense');
}

export function TransactionRow({
  item,
  saving = false,
  marked = false,
  actions,
}: {
  item: TransactionListItem;
  /** Shown ahead of the server while its save is in flight. */
  saving?: boolean;
  /** The row a link pointed at. */
  marked?: boolean;
  /** The row's menu (M3-F04); none while it is still saving. */
  actions?: ReactNode;
}) {
  const direction = moneyDirection(item);
  return (
    <li
      id={transactionAnchor(item.id)}
      aria-current={marked || undefined}
      className={cn(
        'flex min-h-14 scroll-mt-24 items-center gap-3 px-1 py-2',
        marked && 'rounded-md bg-muted ring-2 ring-ring',
        saving && 'opacity-70',
      )}
      aria-busy={saving || undefined}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="truncate font-medium">{titleOf(item)}</span>
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
          {item.category ? (
            <span className="inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-foreground">
              {/* The category's own colour on its icon: a graphic, not text,
                  so the name beside it stays in the AA foreground. */}
              <span className="shrink-0" style={{ color: item.category.color }}>
                <CategoryIcon name={item.category.icon} />
              </span>
              <span className="truncate">{item.category.name}</span>
            </span>
          ) : item.type === 'transfer' ? (
            <span className="rounded-full border px-2 py-0.5">Transfer</span>
          ) : (
            <span className="rounded-full border border-dashed px-2 py-0.5">
              Uncategorised
            </span>
          )}
          <span className="truncate">{item.account.name}</span>
          {saving ? <span>Saving…</span> : null}
        </span>
      </div>
      <span
        className={cn(
          'shrink-0 font-medium tabular-nums',
          item.type === 'transfer'
            ? 'text-muted-foreground'
            : direction === 'in'
              ? 'text-income'
              : 'text-expense',
        )}
      >
        {signedAmount(item)}
        <span className="sr-only">
          {item.type === 'transfer'
            ? direction === 'in'
              ? ', transferred in'
              : ', transferred out'
            : direction === 'in'
              ? ', income'
              : ', expense'}
        </span>
      </span>
      {actions}
    </li>
  );
}
