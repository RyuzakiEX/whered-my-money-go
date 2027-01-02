/**
 * Occurrences whose day has passed with nothing recorded (M8-F06), per
 * docs/domain/recurrence.md#overdue-occurrences. A list to act on, never an
 * input to a balance: the app cannot tell a bill that was paid but not
 * recorded from one that was missed.
 */

import { addDays, type CalendarDate } from '../dates/calendar-date';
import type { MaterializedActual } from './dedupe';
import type { RecurrenceRule } from './types';
import { upcomingOccurrences, type UpcomingOccurrence } from './upcoming';

/** How far back to look: at least one of a monthly rule's dates. */
export const UNRECORDED_DAYS = 31;

/** The last 31 days' unpaid occurrences, the most recent first. */
export function unrecordedOccurrences<R extends RecurrenceRule>(
  rules: readonly R[],
  payments: readonly MaterializedActual[],
  today: CalendarDate,
): readonly UpcomingOccurrence<R>[] {
  return [
    ...upcomingOccurrences(
      rules,
      payments,
      addDays(today, -UNRECORDED_DAYS),
      // Today's own is still projected.
      addDays(today, -1),
    ),
  ].sort((a, b) =>
    a.date !== b.date
      ? a.date < b.date
        ? 1
        : -1
      : a.rule.id < b.rule.id
        ? -1
        : 1,
  );
}
