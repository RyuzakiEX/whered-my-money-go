/**
 * The dates the recurring screen shows (M8-F04): a rule's next few, so the
 * user can check it before saving, and the next one still to be paid.
 */

import { addDays, type CalendarDate } from '../dates/calendar-date';
import { dedupeMaterialized, type MaterializedActual } from './dedupe';
import { firstOccurrenceOnOrAfter } from './expand';
import type { RecurrenceRule } from './types';

const LAST_DATE = '9999-12-31';

/**
 * Up to `count` dates from `from` on, `from` included. Fewer when the rule
 * ends first; none while it is paused.
 */
export function nextOccurrences(
  rule: RecurrenceRule,
  from: CalendarDate,
  count: number,
): readonly CalendarDate[] {
  const dates: CalendarDate[] = [];
  let next = firstOccurrenceOnOrAfter(rule, from);
  while (next !== null && dates.length < count) {
    dates.push(next);
    next =
      next === LAST_DATE
        ? null
        : firstOccurrenceOnOrAfter(rule, addDays(next, 1));
  }
  return dates;
}

/**
 * The next date with no payment recorded against it, `today` included, as the
 * timeline would show it. Null while paused, or once nothing is left.
 */
export function nextUnpaidOccurrence(
  rule: RecurrenceRule,
  payments: readonly MaterializedActual[],
  today: CalendarDate,
): CalendarDate | null {
  // Each payment settles one occurrence at most, so one more than that many
  // dates always holds an unpaid one, if there is any.
  const occurrences = nextOccurrences(rule, today, payments.length + 1).map(
    (date) => ({ ruleId: rule.id, date }),
  );
  return (
    dedupeMaterialized(occurrences, payments, [rule]).remaining[0]?.date ?? null
  );
}
