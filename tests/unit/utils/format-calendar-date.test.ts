import { describe, expect, it } from 'vitest';

import { formatCalendarDate } from '@/lib/utils/format-date';

/** A calendar date is shown as itself, whatever timezone the runtime is in. */
describe('formatCalendarDate', () => {
  it('names the weekday and the date', () => {
    expect(formatCalendarDate('2026-11-20')).toBe('Fri, Nov 20, 2026');
  });

  // The classic bug: new Date('2026-11-01') is midnight UTC, which is still
  // 31 October in any timezone west of Greenwich.
  it('never shifts the day', () => {
    expect(formatCalendarDate('2026-11-01')).toBe('Sun, Nov 1, 2026');
  });

  it('throws on a value that is not a calendar date', () => {
    expect(() => formatCalendarDate('2026-02-30')).toThrow(RangeError);
    // Date.UTC rolls month 13 into next January; that is not a date either.
    expect(() => formatCalendarDate('2026-13-01')).toThrow(RangeError);
    expect(() => formatCalendarDate('yesterday')).toThrow(RangeError);
  });
});
