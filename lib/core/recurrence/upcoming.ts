/**
 * What a set of rules still has to come (M8-B10): expanded, then without what
 * is already paid.
 *
 * Safe to Spend and the Money Timeline both call this, and neither may
 * reimplement it, for the reason dedupe.ts gives.
 */

import type { CalendarDate } from '../dates/calendar-date';
import { dedupeMaterialized, type MaterializedActual } from './dedupe';
import { expandOccurrences } from './expand';
import type { RecurrenceRule } from './types';

export interface UpcomingOccurrence<R extends RecurrenceRule> {
  readonly rule: R;
  readonly date: CalendarDate;
}

/**
 * Every unpaid occurrence in `[from, to]`, both ends included: rules in the
 * order given, each one's dates ascending.
 */
export function upcomingOccurrences<R extends RecurrenceRule>(
  rules: readonly R[],
  payments: readonly MaterializedActual[],
  from: CalendarDate,
  to: CalendarDate,
): readonly UpcomingOccurrence<R>[] {
  const occurrences = rules.flatMap((rule) =>
    expandOccurrences(rule, from, to).map((date) => ({
      ruleId: rule.id,
      rule,
      date,
    })),
  );
  return dedupeMaterialized(occurrences, payments, rules).remaining.map(
    ({ rule, date }) => ({ rule, date }),
  );
}
