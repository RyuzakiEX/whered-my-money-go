// Transaction rows -> the Transaction domain types (M3-B06).
//
// MAY BE IMPORTED BY: lib/server/**.
//
// The only place that knows the `transactions` column names: queries select
// TRANSACTION_LIST_COLUMNS and hand rows here, so no generated row type escapes
// into lib/core or components (docs/architecture/api-and-data-access.md#mapper-discipline).

import { isSupportedCurrency } from '@/lib/core/money/currency';
import type { Transaction, TransactionListItem } from '@/lib/core/types';
import type { Tables } from '@/types/database';

/** Named columns, never `*`: a column added later must not flow out unasked. */
export const TRANSACTION_COLUMNS =
  'id, account_id, category_id, type, amount_minor, currency, occurred_on, description, transfer_group_id, transfer_direction, created_at, updated_at';

/**
 * The transaction columns plus what the list line shows from the rows it
 * references, embedded through the foreign keys so it is still one query.
 * RLS applies to the embedded rows too: they are the caller's own, which the
 * cross-table policies guarantee (docs/architecture/rls-policies.md#cross-table-ownership).
 */
export const TRANSACTION_LIST_COLUMNS = `${TRANSACTION_COLUMNS}, account:accounts(id, name), category:categories(id, name, color, icon)`;

export type TransactionRow = Pick<
  Tables<'transactions'>,
  | 'id'
  | 'account_id'
  | 'category_id'
  | 'type'
  | 'amount_minor'
  | 'currency'
  | 'occurred_on'
  | 'description'
  | 'transfer_group_id'
  | 'transfer_direction'
  | 'created_at'
  | 'updated_at'
>;

export type TransactionListRow = TransactionRow & {
  account: Pick<Tables<'accounts'>, 'id' | 'name'> | null;
  category: Pick<Tables<'categories'>, 'id' | 'name' | 'color' | 'icon'> | null;
};

/**
 * A row as the Transaction union. The database's shape constraints guarantee
 * a transfer leg has a group and a direction and no category, and income or
 * expense the reverse. Reaching a throw is a schema bug: a row of the wrong
 * shape would be signed wrongly in every balance and total built on it, so it
 * stops here rather than flowing on as a figure that looks like an answer.
 */
export function toDomainTransaction(row: TransactionRow): Transaction {
  if (!isSupportedCurrency(row.currency)) {
    throw new Error(`transaction has an unsupported currency: ${row.currency}`);
  }
  const base = {
    id: row.id,
    accountId: row.account_id,
    amountMinor: row.amount_minor,
    currency: row.currency,
    description: row.description,
    occurredOn: row.occurred_on,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  if (row.type === 'transfer') {
    if (
      row.transfer_group_id === null ||
      row.transfer_direction === null ||
      row.category_id !== null
    ) {
      throw new Error(`transfer leg has the wrong shape: ${row.id}`);
    }
    return {
      ...base,
      type: 'transfer',
      categoryId: null,
      transferGroupId: row.transfer_group_id,
      transferDirection: row.transfer_direction,
    };
  }
  if (row.transfer_group_id !== null || row.transfer_direction !== null) {
    throw new Error(`${row.type} has transfer fields: ${row.id}`);
  }
  return {
    ...base,
    type: row.type,
    categoryId: row.category_id,
    transferGroupId: null,
    transferDirection: null,
  };
}

/** A list row, with its account and category, as a TransactionListItem. */
export function toTransactionListItem(
  row: TransactionListRow,
): TransactionListItem {
  // account_id is not null, so a missing account means RLS hid a row the
  // transaction's own policy let through: a policy bug. Not an inner join on
  // purpose — that would make the transaction silently vanish from the list.
  if (row.account === null) {
    throw new Error(`transaction's account is not readable: ${row.id}`);
  }
  return {
    ...toDomainTransaction(row),
    account: { id: row.account.id, name: row.account.name },
    category: row.category
      ? {
          id: row.category.id,
          name: row.category.name,
          color: row.category.color,
          icon: row.category.icon,
        }
      : null,
  };
}
