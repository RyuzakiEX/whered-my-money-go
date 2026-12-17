// Dates for display.
//
// An instant (a timestamptz such as accounts.created_at) is shown as the
// calendar date it was in the USER's timezone — the profile's — never the
// server's and never UTC: 17:30 UTC on 31 October is 1 November in Manila
// (docs/domain/recurrence.md). Display only; nothing here feeds date math.

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string, locale: string): Intl.DateTimeFormat {
  const key = `${locale}|${timeZone}`;
  let formatter = formatters.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, {
      dateStyle: 'medium',
      timeZone,
    });
    formatters.set(key, formatter);
  }
  return formatter;
}

/**
 * `Nov 1, 2026` from an ISO instant, or from Postgres's text form
 * (`2026-11-01 03:04:05.123456+00`). Throws RangeError on anything
 * unreadable, rather than render "Invalid Date" on someone's account.
 */
export function formatInstantAsDate(
  instant: string,
  timeZone: string,
  locale = 'en-PH',
): string {
  // Only a time's bare-hour offset (`…05.123+00`) gains its `:00`; a date
  // such as `2026-11-01` ends in digits too and must not.
  const iso = instant
    .replace(' ', 'T')
    .replace(/(T[\d:.]+[+-]\d{2})$/, '$1:00');
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    throw new RangeError(`not an instant: ${instant}`);
  }
  return formatterFor(timeZone, locale).format(date);
}

const calendarFormatters = new Map<string, Intl.DateTimeFormat>();

/**
 * `Fri, Nov 20, 2026` from a calendar date (`2026-11-20`), such as a
 * transaction's occurred_on. A calendar date has no timezone, so it is read
 * and written in UTC on both sides and can never shift a day. Throws
 * RangeError on anything that is not a real date.
 */
export function formatCalendarDate(date: string, locale = 'en-PH'): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const [year, month, day] = match
    ? [Number(match[1]), Number(match[2]), Number(match[3])]
    : [NaN, NaN, NaN];
  const value = new Date(Date.UTC(year, month - 1, day));
  // Date.UTC rolls an impossible day or month into a real one (Feb 30 is
  // Mar 2, month 13 is next January), so the parts must survive the trip.
  if (
    Number.isNaN(value.getTime()) ||
    value.getUTCMonth() !== month - 1 ||
    value.getUTCDate() !== day
  ) {
    throw new RangeError(`not a calendar date: ${date}`);
  }
  let formatter = calendarFormatters.get(locale);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC',
    });
    calendarFormatters.set(locale, formatter);
  }
  return formatter.format(value);
}

const bucketFormatters = new Map<string, Intl.DateTimeFormat>();

function utcFormatter(
  key: string,
  options: Intl.DateTimeFormatOptions,
  locale: string,
): Intl.DateTimeFormat {
  const id = `${locale}|${key}`;
  let formatter = bucketFormatters.get(id);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, {
      ...options,
      timeZone: 'UTC',
    });
    bucketFormatters.set(id, formatter);
  }
  return formatter;
}

function utcDate(date: string): Date {
  formatCalendarDate(date); // validates; throws RangeError on a bad date
  return new Date(`${date}T00:00:00Z`);
}

/**
 * A cash-flow bucket's label (M4-F02): `Dec 1` for a day, `Dec 1 – 7` or
 * `Nov 29 – Dec 5` for a week, `Dec 2026` for a month. Calendar dates, read
 * and written in UTC, so no timezone can shift a day.
 */
export function formatBucketLabel(
  start: string,
  end: string,
  granularity: 'day' | 'week' | 'month',
  locale = 'en-PH',
): string {
  if (granularity === 'month') {
    return utcFormatter(
      'month',
      { month: 'short', year: 'numeric' },
      locale,
    ).format(utcDate(start));
  }
  const day = utcFormatter('day', { month: 'short', day: 'numeric' }, locale);
  if (granularity === 'day' || start === end) return day.format(utcDate(start));
  return day.formatRange(utcDate(start), utcDate(end));
}

/**
 * A month's name and year, `December 2026`, from any calendar date in it
 * (the budget page's period, M5-F01). Read and written in UTC, so no
 * timezone can move it into the next or previous month.
 */
export function formatMonthLabel(date: string, locale = 'en-PH'): string {
  return utcFormatter(
    'month-long',
    { month: 'long', year: 'numeric' },
    locale,
  ).format(utcDate(date));
}

/**
 * A date's month and day, `September 30`, for copy where the year is obvious:
 * the end of the current month (Safe to Spend's horizon, M7-F01).
 */
export function formatMonthDay(date: string, locale = 'en-PH'): string {
  return utcFormatter(
    'month-day',
    { month: 'long', day: 'numeric' },
    locale,
  ).format(utcDate(date));
}

/** Just the month's name, `November`, for copy such as "Copied from November". */
export function formatMonthName(date: string, locale = 'en-PH'): string {
  return utcFormatter('month-name', { month: 'long' }, locale).format(
    utcDate(date),
  );
}
