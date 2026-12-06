// How the transaction list reads a row (M3-F02). Pure, and shared by the
// Server Component page and the client feed that appends later pages.

import type { TransactionListItem } from '@/lib/core/types';
import { formatMoney } from '@/lib/utils/format-money';

export type MoneyDirection = 'in' | 'out';

/**
 * Whether the row brought money into its account or took it out. A transfer
 * leg is read by its own direction: the source leg is money out of that
 * account, the destination leg money in.
 */
export function moneyDirection(item: TransactionListItem): MoneyDirection {
  if (item.type === 'transfer') return item.transferDirection;
  return item.type === 'income' ? 'in' : 'out';
}

/**
 * `+₱1,234.50` or `−₱1,234.50`, always signed: direction is never carried by
 * colour alone (frontend-architecture.md, design tokens). The minus is U+2212,
 * the typographic minus, so it lines up with the plus. Formatted in the row's
 * own currency, which is always its account's.
 */
export function signedAmount(item: TransactionListItem): string {
  const sign = moneyDirection(item) === 'in' ? '+' : '−';
  return `${sign}${formatMoney(item.amountMinor, item.currency)}`;
}

export interface DateGroup {
  /** The calendar date every row in the group occurred on. */
  readonly date: string;
  /** After today: scheduled, not yet actual (safe-to-spend.md). */
  readonly scheduled: boolean;
  readonly items: readonly TransactionListItem[];
}

/**
 * The rows grouped by occurred_on, in the order given. The list is sorted by
 * date, newest first, so scheduled days come first, above today. Rows of the
 * same day are always adjacent in that order, so one pass groups them, even
 * when a day straddles two loaded pages.
 */
export function groupByDate(
  items: readonly TransactionListItem[],
  today: string,
): DateGroup[] {
  const groups: {
    date: string;
    scheduled: boolean;
    items: TransactionListItem[];
  }[] = [];
  for (const item of items) {
    const last = groups.at(-1);
    if (last?.date === item.occurredOn) {
      last.items.push(item);
    } else {
      groups.push({
        date: item.occurredOn,
        // Fixed-width YYYY-MM-DD strings order as the dates they name.
        scheduled: item.occurredOn > today,
        items: [item],
      });
    }
  }
  return groups;
}

/**
 * Rows being saved (M3-F01), placed among the listed ones as the server will
 * place them: newest day first, a new row first within its day. A stable
 * sort keeps the listed order within a day and the saving rows' own order,
 * so a transfer's two legs stay together.
 */
export function mergeByDate(
  listed: readonly TransactionListItem[],
  saving: readonly TransactionListItem[],
): readonly TransactionListItem[] {
  if (saving.length === 0) return listed;
  // Fixed-width YYYY-MM-DD strings order as the dates they name.
  return [...saving, ...listed].sort((a, b) =>
    a.occurredOn === b.occurredOn ? 0 : a.occurredOn > b.occurredOn ? -1 : 1,
  );
}
