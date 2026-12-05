// Category reads (M3-B08).
//
// MAY BE IMPORTED BY: app/ Server Components, lib/server/actions/**.
//
// The user comes from the verified session, never from an argument, and RLS
// scopes every read to that same user. Throws on an infrastructure failure —
// reads do not return an envelope (docs/architecture/api-and-data-access.md).

import type { CategoryListItem } from '@/lib/core/types';
import { sessionUserId } from '@/lib/server/auth/session';
import {
  CATEGORY_LIST_COLUMNS,
  toCategoryListItem,
} from '@/lib/server/mappers/categories';
import { createServerSupabaseClient } from '@/lib/server/supabase/server';

export interface ListCategoriesOptions {
  /** Archived categories are hidden unless asked for. */
  readonly includeArchived?: boolean;
}

/**
 * The user's categories, each with its transaction count, ordered by type (in
 * the enum's declared order: income, then expense) and then by name. One
 * query, however many categories.
 *
 * The count is what Settings > Categories (M3-F05) shows before a delete
 * ("3 transactions will become uncategorised") and what decides whether the
 * type can still change (data-model.md#categories). It is a snapshot: the
 * action re-checks at the moment of the write.
 */
export async function listCategories(
  options: ListCategoriesOptions = {},
): Promise<CategoryListItem[]> {
  const supabase = await createServerSupabaseClient();
  const userId = await sessionUserId(supabase);
  if (!userId) return [];

  let query = supabase
    .from('categories')
    .select(CATEGORY_LIST_COLUMNS)
    .eq('user_id', userId);
  if (!options.includeArchived) query = query.is('archived_at', null);

  const { data, error } = await query
    .order('type', { ascending: true })
    .order('name', { ascending: true });
  if (error) throw new Error(`categories read failed: ${error.code}`);

  return data.map(toCategoryListItem);
}
