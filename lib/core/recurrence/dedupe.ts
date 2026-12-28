/**
 * Drops projected occurrences that a recorded payment already settles
 * (M8-B03), per docs/domain/recurrence.md#deduplication.
 *
 * Safe to Spend and the Money Timeline must both call this, and neither may
 * reimplement it. Two versions would drift, and the day they did, the
 * dashboard would show two different answers about the same bill.
 */

import { toDayNumber, type CalendarDate } from '../dates/calendar-date';
import type { Minor } from '../money/parse';
import { monthNumber, STEPS } from './expand';
import type { RecurrenceRule } from './types';

/** '2026-09' | '2026-Q3' | '2026' | 'k=118'. One occurrence per key. */
export type PeriodKey = string;

/** A recorded transaction, as far as matching it to a rule goes. */
export interface MaterializedActual {
  readonly id: string;
  readonly recurringTransactionId: string | null;
  /** The occurrence this settles. Set whenever the rule is. */
  readonly occurrenceOn: CalendarDate | null;
  /** When the money moved: reported to the user, never matched on. */
  readonly date: CalendarDate;
  readonly amountMinor: Minor;
}

export interface ProjectedOccurrence {
  readonly ruleId: string;
  readonly date: CalendarDate;
}

export interface DedupeResult<T extends ProjectedOccurrence> {
  /** Occurrences nothing settles: still upcoming, in the order given. */
  readonly remaining: readonly T[];
  /** Occurrences already paid, each with the payment that settled it. */
  readonly suppressed: readonly {
    readonly occurrence: T;
    readonly byActualId: string;
    readonly periodKey: PeriodKey;
  }[];
}

/**
 * The period of `rule` a date falls in. Quarters and years are counted from
 * the start month, so a quarterly rule from November has its Q1 in November.
 * Weeks have no calendar key two people agree on, so they are numbered.
 */
export function periodKeyFor(
  rule: RecurrenceRule,
  date: CalendarDate,
): PeriodKey {
  const step = STEPS[rule.frequency];
  if (step.unit === 'day') {
    const days = toDayNumber(date) - toDayNumber(rule.startOn);
    return `k=${String(Math.floor(days / step.size))}`;
  }
  if (rule.frequency === 'monthly') return date.slice(0, 7);
  const months = monthNumber(date) - monthNumber(rule.startOn);
  const year = Number(rule.startOn.slice(0, 4)) + Math.floor(months / 12);
  if (rule.frequency === 'yearly') return String(year);
  const intoYear = months - Math.floor(months / 12) * 12;
  return `${String(year)}-Q${String(Math.floor(intoYear / 3) + 1)}`;
}

/** Whichever payment came first, so the answer never depends on row order. */
function earlier(
  a: MaterializedActual,
  b: MaterializedActual,
): MaterializedActual {
  if (a.date !== b.date) return a.date < b.date ? a : b;
  return a.id < b.id ? a : b;
}

/**
 * Splits `occurrences` into those still to come and those already recorded.
 * A payment settles the occurrence it names, whatever day it was made and
 * whatever it came to. Two payments for one period settle it once; both stay
 * real money. A payment linked to no rule, or to one not in `rules`, settles
 * nothing.
 */
export function dedupeMaterialized<T extends ProjectedOccurrence>(
  occurrences: readonly T[],
  actuals: readonly MaterializedActual[],
  rules: readonly RecurrenceRule[],
): DedupeResult<T> {
  const ruleById = new Map(rules.map((rule) => [rule.id, rule]));

  // Rule id, then period key, to the payment that settles it.
  const paid = new Map<string, Map<PeriodKey, MaterializedActual>>();
  for (const actual of actuals) {
    const rule = ruleById.get(actual.recurringTransactionId ?? '');
    if (rule === undefined) continue;
    if (actual.occurrenceOn === null) {
      throw new RangeError(
        `transaction ${actual.id} names a rule but not its occurrence`,
      );
    }
    const key = periodKeyFor(rule, actual.occurrenceOn);
    const byPeriod = paid.get(rule.id) ?? new Map<PeriodKey, typeof actual>();
    const other = byPeriod.get(key);
    byPeriod.set(key, other === undefined ? actual : earlier(actual, other));
    paid.set(rule.id, byPeriod);
  }

  const remaining: T[] = [];
  const suppressed: DedupeResult<T>['suppressed'][number][] = [];
  for (const occurrence of occurrences) {
    const rule = ruleById.get(occurrence.ruleId);
    if (rule === undefined) {
      throw new RangeError(
        `occurrence of an unknown rule: ${occurrence.ruleId}`,
      );
    }
    const periodKey = periodKeyFor(rule, occurrence.date);
    const by = paid.get(rule.id)?.get(periodKey);
    if (by === undefined) remaining.push(occurrence);
    else suppressed.push({ occurrence, byActualId: by.id, periodKey });
  }
  return { remaining, suppressed };
}
