// Recurring rule reads (M8-F04).
//
// MAY BE IMPORTED BY: app/ Server Components.
//
// The user comes from the verified session, never from an argument, and RLS
// scopes every read, the embedded rows included, to that same user. Throws on
// an infrastructure failure (docs/architecture/api-and-data-access.md).

import { addDays, toCalendarDate } from '@/lib/core/dates/calendar-date';
import type { RecurringListItem } from '@/lib/core/types';
import {
  RECURRING_LIST_COLUMNS,
  toRecurringListItem,
} from '@/lib/server/mappers/recurring';
import { sessionUserId } from '@/lib/server/auth/session';
import { getProfile } from '@/lib/server/queries/profile';
import { createServerSupabaseClient } from '@/lib/server/supabase/server';
import { todayIn } from '@/lib/utils/today';

export interface RecurringView {
  /** The user's local today: every next date is as of this date. */
  readonly today: string;
  /** Soonest first, then those with no next date; by name within a day. */
  readonly items: readonly RecurringListItem[];
}

/**
 * Every rule the user has, paused and finished ones included. One query: a
 * user has at most 200 (limit_rows_per_user). Null without a session or
 * profile.
 */
export async function listRecurring(): Promise<RecurringView | null> {
  const profile = await getProfile();
  if (!profile) return null;
  const today = toCalendarDate(todayIn(profile.timezone));

  const supabase = await createServerSupabaseClient();
  const { data, error } = await supabase
    .from('recurring_transactions')
    .select(RECURRING_LIST_COLUMNS)
    .eq('user_id', profile.id)
    // As far back as timeline_schedule looks, so the two agree: a payment
    // settles its whole period, and the longest is a year.
    .gte('settled.recurring_occurrence_on', addDays(today, -366));
  if (error) throw new Error(`recurring read failed: ${error.code}`);

  const last = '9999-12-31';
  return {
    today,
    items: data
      .map((row) => toRecurringListItem(row, today))
      .sort(
        (a, b) =>
          (a.nextUnpaidOn ?? last).localeCompare(b.nextUnpaidOn ?? last) ||
          a.label.localeCompare(b.label) ||
          a.rule.id.localeCompare(b.rule.id),
      ),
  };
}

/**
 * How many rules each account has, by account id: paused and finished ones
 * included, since deleting the account deletes those too. An account with
 * none is absent. One query, however many accounts.
 */
export async function countRecurringByAccount(): Promise<
  ReadonlyMap<string, number>
> {
  const supabase = await createServerSupabaseClient();
  const userId = await sessionUserId(supabase);
  if (!userId) return new Map();

  const { data, error } = await supabase
    .from('recurring_transactions')
    .select('account_id')
    .eq('user_id', userId);
  if (error) throw new Error(`recurring count failed: ${error.code}`);

  const counts = new Map<string, number>();
  for (const { account_id: id } of data) {
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}
