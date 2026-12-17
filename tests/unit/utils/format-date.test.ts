import { describe, expect, it } from 'vitest';

import {
  formatBucketLabel,
  formatInstantAsDate,
  formatMonthDay,
} from '@/lib/utils/format-date';

/**
 * An instant shown as a calendar date in the USER's timezone — never the
 * server's, never UTC (docs/domain/recurrence.md: calendar dates, not
 * instants). The day can differ across zones, which is the point.
 */
describe('formatInstantAsDate', () => {
  it('uses the user timezone, not UTC', () => {
    // 17:30 UTC on 31 October is 01:30 on 1 November in Manila.
    const instant = '2026-10-31T17:30:00Z';
    expect(formatInstantAsDate(instant, 'Asia/Manila')).toBe('Nov 1, 2026');
    expect(formatInstantAsDate(instant, 'America/New_York')).toBe(
      'Oct 31, 2026',
    );
  });

  it('reads Postgres timestamptz text', () => {
    expect(
      formatInstantAsDate('2026-11-01 03:04:05.123456+00', 'Asia/Manila'),
    ).toBe('Nov 1, 2026');
  });

  it('completes a bare-hour offset after a time, and leaves a date alone', () => {
    expect(formatInstantAsDate('2026-11-01T01:00:00+08', 'Asia/Manila')).toBe(
      'Nov 1, 2026',
    );
    // A date-only string ends in digits too; it must not become `…-01:00`.
    expect(formatInstantAsDate('2026-11-01', 'Asia/Manila')).toBe(
      'Nov 1, 2026',
    );
  });

  it('throws on an unreadable instant rather than print "Invalid Date"', () => {
    expect(() => formatInstantAsDate('yesterday', 'Asia/Manila')).toThrow(
      RangeError,
    );
  });
});

describe('formatBucketLabel', () => {
  const plain = (s: string) => s.replace(/[   ]/g, ' ');
  it.each([
    ['2026-12-01', '2026-12-01', 'day', 'Dec 1'],
    ['2026-12-01', '2026-12-07', 'week', 'Dec 1 – 7'],
    ['2026-11-29', '2026-12-05', 'week', 'Nov 29 – Dec 5'],
    ['2026-12-29', '2026-12-31', 'week', 'Dec 29 – 31'],
    ['2026-12-31', '2026-12-31', 'week', 'Dec 31'],
    ['2026-12-01', '2026-12-31', 'month', 'Dec 2026'],
    ['2028-02-01', '2028-02-29', 'month', 'Feb 2028'],
  ] as const)('%s..%s (%s) → %s', (start, end, granularity, expected) => {
    expect(plain(formatBucketLabel(start, end, granularity))).toBe(expected);
  });

  it('never shifts a day, whatever the host timezone', () => {
    expect(plain(formatBucketLabel('2026-01-01', '2026-01-01', 'day'))).toBe(
      'Jan 1',
    );
  });

  it('throws on a date that is not a calendar date', () => {
    expect(() => formatBucketLabel('2026-02-30', '2026-03-01', 'week')).toThrow(
      RangeError,
    );
  });
});

describe('formatMonthLabel and formatMonthName (M5-F01)', () => {
  it('names the month of a calendar date, never shifted by a timezone', async () => {
    const { formatMonthLabel, formatMonthName } =
      await import('@/lib/utils/format-date');
    expect(formatMonthLabel('2026-12-01')).toBe('December 2026');
    expect(formatMonthLabel('2027-01-31')).toBe('January 2027');
    expect(formatMonthName('2026-11-01')).toBe('November');
  });

  it('refuses a date that is not one', async () => {
    const { formatMonthLabel } = await import('@/lib/utils/format-date');
    expect(() => formatMonthLabel('2026-02-30')).toThrow(RangeError);
  });
});

describe('formatMonthDay', () => {
  it('names the month and day, and never shifts a day', () => {
    expect(formatMonthDay('2026-09-30')).toBe('September 30');
    expect(formatMonthDay('2028-02-29')).toBe('February 29');
  });

  it('refuses what is not a date', () => {
    expect(() => formatMonthDay('2026-02-30')).toThrow(RangeError);
  });
});
