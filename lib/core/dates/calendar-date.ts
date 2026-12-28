// Calendar-date arithmetic on `YYYY-MM-DD` strings, with no Date and no
// timezone (docs/domain/recurrence.md#the-timezone-rule). A day number counts
// days since 1970-01-01 in the proleptic Gregorian calendar, so stepping a
// day is integer addition and a month end needs no lookup table.

/**
 * A real calendar date, 'YYYY-MM-DD'. Branded, so neither a timestamp nor an
 * unchecked string can be passed where one is required. Being a string, it
 * sorts chronologically and compares with `<`.
 */
export type CalendarDate = string & { readonly __brand: 'CalendarDate' };

const CALENDAR_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Throws RangeError unless `value` is a real `YYYY-MM-DD` date. */
export function assertCalendarDate(
  value: string,
  name = 'date',
): asserts value is CalendarDate {
  const match = CALENDAR_DATE.exec(value);
  if (match && fromDayNumber(toDayNumber(value)) === value) return;
  throw new RangeError(`${name} must be a YYYY-MM-DD calendar date: ${value}`);
}

/** The way in for a string from outside: checked once, then trusted. */
export function toCalendarDate(value: string, name?: string): CalendarDate {
  assertCalendarDate(value, name);
  return value;
}

/** Days since 1970-01-01 (H. Hinnant's days_from_civil). */
export function toDayNumber(date: string): number {
  let year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  const day = Number(date.slice(8, 10));
  year -= month <= 2 ? 1 : 0;
  const era = Math.floor(year / 400);
  const yoe = year - era * 400;
  const doy =
    Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146_097 + doe - 719_468;
}

/** The `YYYY-MM-DD` date of a day number (civil_from_days). */
export function fromDayNumber(dayNumber: number): CalendarDate {
  const z = dayNumber + 719_468;
  const era = Math.floor(z / 146_097);
  const doe = z - era * 146_097;
  const yoe = Math.floor(
    (doe -
      Math.floor(doe / 1460) +
      Math.floor(doe / 36_524) -
      Math.floor(doe / 146_096)) /
      365,
  );
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp + (mp < 10 ? 3 : -9);
  const year = yoe + era * 400 + (month <= 2 ? 1 : 0);
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}` as CalendarDate;
}

export function addDays(date: string, days: number): CalendarDate {
  return fromDayNumber(toDayNumber(date) + days);
}

/** Inclusive count of days from `from` to `to`: 1 when they are equal. */
export function daysInclusive(from: string, to: string): number {
  return toDayNumber(to) - toDayNumber(from) + 1;
}

/** The last day of `date`'s month. */
export function endOfMonth(date: string): CalendarDate {
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  const firstOfNext =
    month === 12
      ? `${String(year + 1).padStart(4, '0')}-01-01`
      : `${date.slice(0, 4)}-${String(month + 1).padStart(2, '0')}-01`;
  return addDays(firstOfNext, -1);
}
