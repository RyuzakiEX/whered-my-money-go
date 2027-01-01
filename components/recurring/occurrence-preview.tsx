'use client';

// The next dates of the rule being typed (M8-F04), from lib/core's own
// calendar math: where "monthly on the 31st" can be seen to come back to the
// 31st after a shorter month, before anything is saved.

import { toCalendarDate } from '@/lib/core/dates/calendar-date';
import { nextOccurrences, type Frequency } from '@/lib/core/recurrence';
import { formatCalendarDate } from '@/lib/utils/format-date';
import { isCalendarDateInRange } from '@/lib/validation/calendar-date';

const COUNT = 5;

export function OccurrencePreview({
  frequency,
  startOn,
  endOn,
  today,
}: {
  frequency: Frequency;
  /** As typed: may be empty or not a date yet. */
  startOn: string;
  endOn: string;
  /** The user's calendar date. */
  today: string;
}) {
  const ready =
    isCalendarDateInRange(startOn) &&
    (endOn === '' || isCalendarDateInRange(endOn));
  const dates = ready
    ? nextOccurrences(
        {
          id: '',
          frequency,
          startOn: toCalendarDate(startOn),
          endOn: endOn === '' ? null : toCalendarDate(endOn),
          isActive: true,
        },
        toCalendarDate(today),
        COUNT,
      )
    : [];
  const byMonth = frequency !== 'weekly' && frequency !== 'biweekly';
  const shortened =
    byMonth && dates.some((date) => date.slice(8) !== startOn.slice(8));
  return (
    <div
      data-testid="occurrence-preview"
      aria-live="polite"
      className="flex flex-col gap-1 rounded-md border px-3 py-2 text-sm"
    >
      <p className="font-medium">Dates from today</p>
      {dates.length > 0 ? (
        <ol className="tabular-nums">
          {dates.map((date) => (
            <li key={date}>{formatCalendarDate(date)}</li>
          ))}
        </ol>
      ) : (
        <p className="text-muted-foreground">
          {ready
            ? 'None: it ends before its next date.'
            : 'Enter a start date to see them.'}
        </p>
      )}
      {dates.length > 0 && dates.length < COUNT ? (
        <p className="text-muted-foreground">Then it ends.</p>
      ) : null}
      {shortened ? (
        <p className="text-muted-foreground">
          When a month has no day {Number(startOn.slice(8))}, it falls on the
          month’s last day.
        </p>
      ) : null}
    </div>
  );
}
