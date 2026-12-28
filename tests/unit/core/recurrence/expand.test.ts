import { afterEach, describe, expect, it } from 'vitest';

import { toCalendarDate, toDayNumber } from '@/lib/core/dates/calendar-date';
import {
  expandOccurrences,
  expandOccurrencesDetailed,
  firstOccurrenceOnOrAfter,
  MAX_OCCURRENCES_PER_RULE,
  occurrenceAt,
  type RecurrenceRule,
} from '@/lib/core/recurrence';

import {
  RECURRENCE_FIXTURE_BIWEEKLY_ANCHORED,
  RECURRENCE_FIXTURE_END_DATE_INCLUSIVE,
  RECURRENCE_FIXTURE_LEAP_FEB_29,
  RECURRENCE_FIXTURE_MONTHEND_ANCHOR_31,
  RECURRENCE_FIXTURE_WEEKLY_DST,
  rule,
} from './fixtures';

const expand = (r: RecurrenceRule, from: string, to: string) =>
  expandOccurrences(r, toCalendarDate(from), toCalendarDate(to));

describe('expandOccurrences: the canonical fixtures', () => {
  it.each([
    ['month end, anchor 31', RECURRENCE_FIXTURE_MONTHEND_ANCHOR_31],
    ['yearly from Feb 29', RECURRENCE_FIXTURE_LEAP_FEB_29],
    ['biweekly from its start', RECURRENCE_FIXTURE_BIWEEKLY_ANCHORED],
    ['weekly across DST changes', RECURRENCE_FIXTURE_WEEKLY_DST],
    ['an inclusive end date', RECURRENCE_FIXTURE_END_DATE_INCLUSIVE],
  ])('%s', (_name, f) => {
    expect(expand(f.rule, f.from, f.to)).toEqual(f.expectedIso);
  });

  it('returns to the 31st in March, not 28th', () => {
    const f = RECURRENCE_FIXTURE_MONTHEND_ANCHOR_31;
    expect(expand(f.rule, f.from, f.to)[2]).toBe('2026-03-31');
  });

  it('keeps exactly 14 days between biweekly dates, across a 53-week year', () => {
    const days = expand(
      rule('biweekly', '2026-01-02'),
      '2026-11-01',
      '2027-02-28',
    ).map(toDayNumber);
    expect(days.length).toBeGreaterThan(6);
    expect(days.slice(1).map((d, i) => d - days[i]!)).toEqual(
      days.slice(1).map(() => 14),
    );
  });

  it('stops before an end date one day short of the next occurrence', () => {
    expect(
      expand(
        rule('monthly', '2026-01-15', { endOn: '2026-03-14' }),
        '2026-01-01',
        '2026-12-31',
      ),
    ).toEqual(['2026-01-15', '2026-02-15']);
  });

  it('produces nothing while paused', () => {
    expect(
      expand(
        rule('monthly', '2026-01-15', { isActive: false }),
        '2020-01-01',
        '2035-01-01',
      ),
    ).toEqual([]);
  });
});

describe('expandOccurrences: month ends', () => {
  it.each([
    [
      'monthly on the 29th, leap',
      'monthly',
      '2027-12-29',
      '2028-02-01',
      '2028-03-31',
      ['2028-02-29', '2028-03-29'],
    ],
    [
      'monthly on the 29th, non-leap',
      'monthly',
      '2027-12-29',
      '2029-02-01',
      '2029-03-31',
      ['2029-02-28', '2029-03-29'],
    ],
    [
      'monthly on the 30th',
      'monthly',
      '2026-01-30',
      '2026-02-01',
      '2026-03-31',
      ['2026-02-28', '2026-03-30'],
    ],
    [
      'monthly on the 31st, leap',
      'monthly',
      '2026-01-31',
      '2028-02-01',
      '2028-03-31',
      ['2028-02-29', '2028-03-31'],
    ],
    [
      'quarterly from Nov 30',
      'quarterly',
      '2025-11-30',
      '2025-11-01',
      '2026-11-30',
      ['2025-11-30', '2026-02-28', '2026-05-30', '2026-08-30', '2026-11-30'],
    ],
    [
      'yearly on Dec 31',
      'yearly',
      '2024-12-31',
      '2026-01-01',
      '2027-12-31',
      ['2026-12-31', '2027-12-31'],
    ],
  ] as const)('%s', (_name, frequency, startOn, from, to, expected) => {
    expect(expand(rule(frequency, startOn), from, to)).toEqual(expected);
  });
});

describe('expandOccurrences: the window', () => {
  const monthly = rule('monthly', '2026-01-12');

  it('includes an occurrence on either end, and excludes a day either side', () => {
    expect(expand(monthly, '2026-02-12', '2026-03-12')).toEqual([
      '2026-02-12',
      '2026-03-12',
    ]);
    expect(expand(monthly, '2026-02-13', '2026-03-11')).toEqual([]);
  });

  it('answers a single day', () => {
    expect(expand(monthly, '2026-02-12', '2026-02-12')).toEqual(['2026-02-12']);
    expect(expand(monthly, '2026-02-13', '2026-02-13')).toEqual([]);
  });

  it('is empty when it runs backwards, or misses the rule entirely', () => {
    expect(expand(monthly, '2026-03-01', '2026-02-01')).toEqual([]);
    expect(expand(monthly, '2025-01-01', '2026-01-11')).toEqual([]);
    expect(
      expand(
        rule('monthly', '2026-01-12', { endOn: '2026-05-31' }),
        '2026-06-01',
        '2026-12-31',
      ),
    ).toEqual([]);
  });

  it('starts at the start date when the window opens before it', () => {
    expect(expand(monthly, '2020-01-01', '2026-02-11')).toEqual(['2026-01-12']);
  });

  it('stops at the last date YYYY-MM-DD can hold', () => {
    const yearly = rule('yearly', '9997-06-01');
    expect(expand(yearly, '9998-01-01', '9999-12-31')).toEqual([
      '9998-06-01',
      '9999-06-01',
    ]);
    expect(
      firstOccurrenceOnOrAfter(yearly, toCalendarDate('9999-06-02')),
    ).toBeNull();
    expect(() => occurrenceAt(yearly, 3)).toThrow(RangeError);
    const weekly = rule('weekly', '9999-12-20');
    expect(expand(weekly, '9999-12-01', '9999-12-31')).toEqual([
      '9999-12-20',
      '9999-12-27',
    ]);
    expect(() => occurrenceAt(weekly, 2)).toThrow(RangeError);
    expect(occurrenceAt(rule('weekly', '9999-12-24'), 1)).toBe('9999-12-31');
  });
});

describe('expandOccurrencesDetailed: the cap', () => {
  const weekly = rule('weekly', '2020-01-01');
  const from = toCalendarDate('2020-01-01');

  it('truncates a runaway window and says so', () => {
    const result = expandOccurrencesDetailed(
      weekly,
      from,
      toCalendarDate('2035-01-01'),
    );
    expect(result.occurrences).toHaveLength(MAX_OCCURRENCES_PER_RULE);
    expect(result.occurrences[0]).toBe('2020-01-01');
    expect(result.truncated).toBe(true);
  });

  it('does not claim truncation when the last one fits exactly', () => {
    const last = occurrenceAt(weekly, MAX_OCCURRENCES_PER_RULE - 1);
    const result = expandOccurrencesDetailed(weekly, from, last);
    expect(result.occurrences).toHaveLength(MAX_OCCURRENCES_PER_RULE);
    expect(result.truncated).toBe(false);
  });
});

describe('occurrenceAt', () => {
  it('refuses an index that is not a whole number from 0', () => {
    const r = rule('monthly', '2026-01-31');
    expect(occurrenceAt(r, 0)).toBe('2026-01-31');
    expect(() => occurrenceAt(r, -1)).toThrow(RangeError);
    expect(() => occurrenceAt(r, 1.5)).toThrow(RangeError);
  });
});

describe('firstOccurrenceOnOrAfter', () => {
  const first = (r: RecurrenceRule, date: string) =>
    firstOccurrenceOnOrAfter(r, toCalendarDate(date));

  it('finds the next date, today included', () => {
    const r = rule('monthly', '2026-01-31');
    expect(first(r, '2025-06-01')).toBe('2026-01-31');
    expect(first(r, '2026-02-28')).toBe('2026-02-28');
    expect(first(r, '2026-03-01')).toBe('2026-03-31');
  });

  it('is null once the rule has ended, or while it is paused', () => {
    const ended = rule('monthly', '2026-01-15', { endOn: '2026-03-20' });
    expect(first(ended, '2026-03-15')).toBe('2026-03-15');
    expect(first(ended, '2026-03-16')).toBeNull();
    expect(
      first(rule('weekly', '2026-01-01', { isActive: false }), '2026-01-01'),
    ).toBeNull();
  });
});

describe('the timezone rule', () => {
  const original = process.env['TZ'];
  afterEach(() => {
    if (original === undefined) delete process.env['TZ'];
    else process.env['TZ'] = original;
  });

  it('gives a Manila user the same dates on a server in any zone', () => {
    const offsets = new Set<number>();
    for (const zone of [
      'UTC',
      'Asia/Manila',
      'America/New_York',
      'Europe/Berlin',
      'America/Santiago',
    ]) {
      process.env['TZ'] = zone;
      offsets.add(new Date(2026, 0, 1).getTimezoneOffset());
      for (const f of [
        RECURRENCE_FIXTURE_WEEKLY_DST,
        RECURRENCE_FIXTURE_MONTHEND_ANCHOR_31,
        RECURRENCE_FIXTURE_LEAP_FEB_29,
      ]) {
        expect(expand(f.rule, f.from, f.to), zone).toEqual(f.expectedIso);
      }
    }
    // The zone really changed, or the loop above proved nothing.
    expect(offsets.size).toBeGreaterThan(3);
  });
});
