/**
 * The dates a recurring rule fires on (M8-B01), per docs/domain/recurrence.md.
 *
 * Occurrence k is a pure function of the start date, the frequency and k. It is
 * never stepped from the occurrence before it: that clamps the 31st to
 * February 28 and then keeps the 28th for good.
 */

import {
  endOfMonth,
  fromDayNumber,
  toDayNumber,
  type CalendarDate,
} from '../dates/calendar-date';
import type { ExpansionResult, Frequency, RecurrenceRule } from './types';

/** Hard ceiling per rule per expansion. Weekly over 90 days is 13. */
export const MAX_OCCURRENCES_PER_RULE = 400;

export type Step =
  | { readonly unit: 'day'; readonly size: number }
  | { readonly unit: 'month'; readonly size: number };

export const STEPS: Readonly<Record<Frequency, Step>> = {
  weekly: { unit: 'day', size: 7 },
  biweekly: { unit: 'day', size: 14 },
  monthly: { unit: 'month', size: 1 },
  quarterly: { unit: 'month', size: 3 },
  yearly: { unit: 'month', size: 12 },
};

/** Months since year 0, so stepping a month is integer addition. */
export function monthNumber(date: string): number {
  return Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
}

/** `YYYY-MM-DD` ends here; a later occurrence does not exist. */
const LAST_DATE = '9999-12-31';

/** The k-th occurrence as a day number, or Infinity past LAST_DATE. */
function occurrenceDay(rule: RecurrenceRule, k: number): number {
  const step = STEPS[rule.frequency];
  if (step.unit === 'day') {
    const day = toDayNumber(rule.startOn) + k * step.size;
    return day > toDayNumber(LAST_DATE) ? Infinity : day;
  }
  const target = monthNumber(rule.startOn) + k * step.size;
  if (target > monthNumber(LAST_DATE)) return Infinity;
  const year = String(Math.floor(target / 12)).padStart(4, '0');
  const month = String((target % 12) + 1).padStart(2, '0');
  const first = `${year}-${month}-01`;
  const anchorDay = Number(rule.startOn.slice(8, 10));
  const lastDay = Number(endOfMonth(first).slice(8, 10));
  return toDayNumber(first) + Math.min(anchorDay, lastDay) - 1;
}

/**
 * The first k whose occurrence is on or after `date`, which must not be before
 * the start. Closed form: a weekly rule from 2015 costs the same as a new one.
 */
function firstIndex(rule: RecurrenceRule, date: CalendarDate): number {
  const step = STEPS[rule.frequency];
  const target = toDayNumber(date);
  if (step.unit === 'day') {
    return Math.ceil((target - toDayNumber(rule.startOn)) / step.size);
  }
  const k = Math.floor(
    (monthNumber(date) - monthNumber(rule.startOn)) / step.size,
  );
  // k lands in `date`'s month or an earlier one, and k + 1 in a later month,
  // so one step is always enough.
  return occurrenceDay(rule, k) < target ? k + 1 : k;
}

/** The k-th occurrence, counting from 0. Ignores `endOn` and `isActive`. */
export function occurrenceAt(rule: RecurrenceRule, k: number): CalendarDate {
  if (!Number.isSafeInteger(k) || k < 0) {
    throw new RangeError(
      `occurrence index must be a whole number: ${String(k)}`,
    );
  }
  const day = occurrenceDay(rule, k);
  if (day === Infinity) {
    throw new RangeError(`occurrence ${String(k)} is past ${LAST_DATE}`);
  }
  return fromDayNumber(day);
}

/**
 * Every date `rule` fires on within [from, to], both ends INCLUSIVE,
 * ascending. Nothing before `startOn` or after `endOn`, which is inclusive
 * too. A paused rule and a window that runs backwards are both empty.
 */
export function expandOccurrencesDetailed(
  rule: RecurrenceRule,
  from: CalendarDate,
  to: CalendarDate,
): ExpansionResult {
  const lo = from > rule.startOn ? from : rule.startOn;
  const hi = rule.endOn !== null && rule.endOn < to ? rule.endOn : to;
  const occurrences: CalendarDate[] = [];
  if (!rule.isActive || from > to || lo > hi) {
    return { occurrences, truncated: false };
  }
  const last = toDayNumber(hi);
  let k = firstIndex(rule, lo);
  let day = occurrenceDay(rule, k);
  while (day <= last) {
    if (occurrences.length === MAX_OCCURRENCES_PER_RULE) {
      return { occurrences, truncated: true };
    }
    occurrences.push(fromDayNumber(day));
    k += 1;
    day = occurrenceDay(rule, k);
  }
  return { occurrences, truncated: false };
}

/** `expandOccurrencesDetailed` for a caller whose window cannot reach the cap. */
export function expandOccurrences(
  rule: RecurrenceRule,
  from: CalendarDate,
  to: CalendarDate,
): readonly CalendarDate[] {
  return expandOccurrencesDetailed(rule, from, to).occurrences;
}

/**
 * The next date the rule fires, `date` included; null once it has ended or
 * while it is paused. This is what `next_on` caches.
 */
export function firstOccurrenceOnOrAfter(
  rule: RecurrenceRule,
  date: CalendarDate,
): CalendarDate | null {
  if (!rule.isActive) return null;
  const lo = date > rule.startOn ? date : rule.startOn;
  const next = occurrenceDay(rule, firstIndex(rule, lo));
  return next > toDayNumber(rule.endOn ?? LAST_DATE)
    ? null
    : fromDayNumber(next);
}
