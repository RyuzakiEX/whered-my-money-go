// Spec §16's date presets as inclusive calendar-date ranges
// (docs/domain/date-ranges.md). Pure: `today` is injected, and the math is
// on YYYY-MM-DD parts, never on Date instants, so no timezone can shift a
// boundary (docs/domain/recurrence.md#the-timezone-rule).

export const DATE_RANGE_PRESETS = [
  'this-month',
  'last-month',
  'last-3-months',
  'last-6-months',
  'this-year',
] as const;

export type DateRangePreset = (typeof DATE_RANGE_PRESETS)[number];

export interface DateRange {
  /** First day, inclusive, YYYY-MM-DD. */
  readonly from: string;
  /** Last day, inclusive, YYYY-MM-DD. */
  readonly to: string;
}

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    return leap ? 29 : 28;
  }
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

/** The month `back` months before (year, month), as [year, month]. */
function monthsBefore(year: number, month: number, back: number) {
  const index = year * 12 + (month - 1) - back;
  return [Math.floor(index / 12), (index % 12) + 1] as const;
}

const first = (y: number, m: number) => `${pad(y, 4)}-${pad(m)}-01`;
const last = (y: number, m: number) =>
  `${pad(y, 4)}-${pad(m)}-${pad(daysInMonth(y, m))}`;

/**
 * The range a preset names on `today`. Ranges that include this month run
 * to its end, not to today, so a scheduled row later this month is in them.
 */
export function presetRange(preset: DateRangePreset, today: string): DateRange {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  switch (preset) {
    case 'this-month':
      return { from: first(year, month), to: last(year, month) };
    case 'last-month': {
      const [y, m] = monthsBefore(year, month, 1);
      return { from: first(y, m), to: last(y, m) };
    }
    case 'last-3-months':
    case 'last-6-months': {
      const back = preset === 'last-3-months' ? 2 : 5;
      const [y, m] = monthsBefore(year, month, back);
      return { from: first(y, m), to: last(year, month) };
    }
    case 'this-year':
      return { from: `${pad(year, 4)}-01-01`, to: `${pad(year, 4)}-12-31` };
  }
}
