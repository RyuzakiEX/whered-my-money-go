/**
 * A calendar date field: `YYYY-MM-DD`, a real day, inside a fixed range.
 *
 * A calendar date, never an instant (docs/domain/recurrence.md#the-timezone-rule):
 * `2026-11-16T00:00:00Z` is refused, because it names a moment, and a Manila
 * evening is already the next UTC day.
 *
 * The range is fixed rather than relative to today, so the schema reads no
 * clock (and client and server cannot disagree about "today"). It is wide
 * enough for any real history or schedule, and narrow enough that a typo such
 * as year 20260 is caught at the field instead of stored.
 */

import { z } from 'zod';

export const EARLIEST_DATE = '2000-01-01';
export const LATEST_DATE = '2099-12-31';

const SHAPE = /^(\d{4})-(\d{2})-(\d{2})$/;

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

/** Pure arithmetic: no Date object, so no timezone can shift the answer. */
export function isCalendarDateInRange(text: string): boolean {
  const match = SHAPE.exec(text);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12) return false;
  if (day < 1 || day > daysInMonth(year, month)) return false;
  // Fixed-width YYYY-MM-DD strings order the same as the dates they name.
  return text >= EARLIEST_DATE && text <= LATEST_DATE;
}

export function calendarDate(message: string) {
  return z.string().refine(isCalendarDateInRange, { error: message });
}
