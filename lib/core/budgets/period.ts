/**
 * Budget periods (M5-B06): which calendar month a date is in, how months
 * step, and which periods can take new budgets.
 *
 * Pure: `today` is the user's local date (docs/domain/recurrence.md#the-timezone-rule),
 * resolved from their timezone at the edge and injected here — so a Manila
 * user's new month begins at their midnight, never UTC's.
 */

import { assertCalendarDate, endOfMonth } from '../dates/calendar-date';

export interface BudgetPeriodBounds {
  readonly periodStart: string;
  readonly periodEnd: string;
}

/**
 * Where a period stands relative to today. `past` is read-only: what was
 * budgeted then is history. `current` and `next` take new budgets — next, so
 * a user can plan (or copy last month) before the month turns. `beyond` is
 * further ahead than that, and takes none.
 */
export type BudgetPeriodAccess = 'past' | 'current' | 'next' | 'beyond';

function assertPeriodStart(periodStart: string): void {
  assertCalendarDate(periodStart, 'periodStart');
  if (!periodStart.endsWith('-01')) {
    throw new RangeError(`periodStart must be the 1st: ${periodStart}`);
  }
}

/** The monthly period `today` falls in. */
export function budgetPeriodOf(today: string): BudgetPeriodBounds {
  assertCalendarDate(today, 'today');
  const periodStart = `${today.slice(0, 7)}-01`;
  return { periodStart, periodEnd: endOfMonth(periodStart) };
}

/** The period `months` after `periodStart` (before, when negative). */
export function shiftPeriod(periodStart: string, months: number): string {
  assertPeriodStart(periodStart);
  const index =
    Number(periodStart.slice(0, 4)) * 12 +
    (Number(periodStart.slice(5, 7)) - 1) +
    months;
  const year = Math.floor(index / 12);
  const month = index - year * 12 + 1;
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-01`;
}

export function budgetPeriodAccess(
  periodStart: string,
  today: string,
): BudgetPeriodAccess {
  assertPeriodStart(periodStart);
  const current = budgetPeriodOf(today).periodStart;
  // Fixed-width YYYY-MM-DD strings order the same as the dates they name.
  if (periodStart < current) return 'past';
  if (periodStart === current) return 'current';
  return periodStart === shiftPeriod(current, 1) ? 'next' : 'beyond';
}

/** Whether a period can take new budgets: this month or next. */
export function isWritablePeriod(periodStart: string, today: string): boolean {
  const access = budgetPeriodAccess(periodStart, today);
  return access === 'current' || access === 'next';
}
