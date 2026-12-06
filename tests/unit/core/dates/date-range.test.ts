import { describe, expect, it } from 'vitest';

import { DATE_RANGE_PRESETS, presetRange } from '@/lib/core/dates/date-range';

/**
 * M3-F03: spec §16's date presets as calendar-date ranges, inclusive, with
 * `today` injected (docs/domain/date-ranges.md).
 */

describe('presetRange', () => {
  it('lists the spec §16 presets, custom excluded (it has no fixed range)', () => {
    expect(DATE_RANGE_PRESETS).toEqual([
      'this-month',
      'last-month',
      'last-3-months',
      'last-6-months',
      'this-year',
    ]);
  });

  it('this month is the whole month, so later scheduled rows count', () => {
    expect(presetRange('this-month', '2026-11-20')).toEqual({
      from: '2026-11-01',
      to: '2026-11-30',
    });
  });

  it('knows month lengths, leap February included', () => {
    expect(presetRange('this-month', '2028-02-10').to).toBe('2028-02-29');
    expect(presetRange('this-month', '2026-02-10').to).toBe('2026-02-28');
    expect(presetRange('this-month', '2026-12-31').to).toBe('2026-12-31');
  });

  it('last month is the whole previous month, across a year boundary', () => {
    expect(presetRange('last-month', '2026-01-15')).toEqual({
      from: '2025-12-01',
      to: '2025-12-31',
    });
    expect(presetRange('last-month', '2026-03-31')).toEqual({
      from: '2026-02-01',
      to: '2026-02-28',
    });
  });

  it('last 3 and 6 months include this month and run to its end', () => {
    expect(presetRange('last-3-months', '2026-11-20')).toEqual({
      from: '2026-09-01',
      to: '2026-11-30',
    });
    expect(presetRange('last-6-months', '2026-02-05')).toEqual({
      from: '2025-09-01',
      to: '2026-02-28',
    });
  });

  it('this year is January 1 to December 31', () => {
    expect(presetRange('this-year', '2026-06-15')).toEqual({
      from: '2026-01-01',
      to: '2026-12-31',
    });
  });
});
