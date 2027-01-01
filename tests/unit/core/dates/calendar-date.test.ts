import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  addDays,
  assertCalendarDate,
  daysInclusive,
  endOfMonth,
  fromDayNumber,
  toDayNumber,
} from '@/lib/core/dates/calendar-date';

describe('calendar-date', () => {
  it('numbers days from 1970-01-01', () => {
    expect(toDayNumber('1970-01-01')).toBe(0);
    expect(toDayNumber('2000-03-01')).toBe(11_017);
    expect(fromDayNumber(-1)).toBe('1969-12-31');
  });

  it('steps across month, year and leap-day boundaries', () => {
    expect(addDays('2026-09-30', 1)).toBe('2026-10-01');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2027-02-28', 1)).toBe('2027-03-01');
    expect(addDays('2100-02-28', 1)).toBe('2100-03-01');
    expect(addDays('2000-02-28', 1)).toBe('2000-02-29');
  });

  it('counts inclusive days', () => {
    expect(daysInclusive('2026-09-01', '2026-09-01')).toBe(1);
    expect(daysInclusive('2026-09-01', '2026-09-30')).toBe(30);
  });

  it('finds the end of a month', () => {
    expect(endOfMonth('2028-02-10')).toBe('2028-02-29');
    expect(endOfMonth('2027-02-01')).toBe('2027-02-28');
    expect(endOfMonth('2026-12-15')).toBe('2026-12-31');
    expect(endOfMonth('2026-04-30')).toBe('2026-04-30');
  });

  it('accepts real dates and rejects malformed or impossible ones', () => {
    expect(() => {
      assertCalendarDate('2028-02-29');
    }).not.toThrow();
    for (const bad of [
      '2027-02-29',
      '2026-13-01',
      '2026-09-15T00:00:00Z',
      '26-09-15',
      '',
    ]) {
      expect(() => {
        assertCalendarDate(bad, 'today');
      }).toThrow(RangeError);
    }
  });

  it('round-trips every day number across four centuries', async () => {
    await fc.assert(
      fc.property(fc.integer({ min: -200_000, max: 200_000 }), (n) => {
        expect(toDayNumber(fromDayNumber(n))).toBe(n);
        expect(addDays(fromDayNumber(n), 1) > fromDayNumber(n)).toBe(true);
      }),
    );
  });
});
