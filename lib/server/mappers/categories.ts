// Category rows -> the Category domain types (M3-B08).
//
// MAY BE IMPORTED BY: lib/server/**.
//
// The only place that knows the `categories` column names: queries select
// CATEGORY_LIST_COLUMNS and hand rows here, so no generated row type escapes
// into lib/core or components (docs/architecture/api-and-data-access.md#mapper-discipline).

import type { CategoryListItem } from '@/lib/core/types';
import type { Tables } from '@/types/database';

/** Named columns, never `*`: a column added later must not flow out unasked. */
export const CATEGORY_COLUMNS =
  'id, name, type, color, icon, is_default, archived_at, created_at';

/**
 * The category columns plus how many transactions reference it, counted by
 * PostgREST through the foreign key in the same query. RLS applies to the
 * counted rows: the caller's own, which are the only ones the cross-table
 * insert policy lets reference their category
 * (docs/architecture/rls-policies.md#cross-table-ownership).
 */
export const CATEGORY_LIST_COLUMNS = `${CATEGORY_COLUMNS}, transactions(count)`;

export type CategoryListRow = Pick<
  Tables<'categories'>,
  | 'id'
  | 'name'
  | 'type'
  | 'color'
  | 'icon'
  | 'is_default'
  | 'archived_at'
  | 'created_at'
> & { transactions: { count: number }[] };

/**
 * A row as a CategoryListItem. The embedded count arrives as a one-element
 * array; anything else means the select string and this mapper disagree,
 * and a missing count must not quietly read as "unused" — that is the figure
 * the delete confirmation and the type lock are shown from. `type` needs no
 * check: it is the database enum, which lib/validation/categories.ts fails to
 * compile against if it ever differs from CategoryType.
 */
export function toCategoryListItem(row: CategoryListRow): CategoryListItem {
  const [usage] = row.transactions;
  if (row.transactions.length !== 1 || usage === undefined) {
    throw new Error('category row is missing its transaction count');
  }
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    color: row.color,
    icon: row.icon,
    isDefault: row.is_default,
    archivedAt: row.archived_at,
    createdAt: row.created_at,
    transactionCount: usage.count,
  };
}
