import { toCalendarDate } from '@/lib/core/dates/calendar-date';
import type { Frequency, RecurrenceRule } from '@/lib/core/recurrence';

/** The canonical fixtures of docs/domain/recurrence.md, transcribed. */

export function rule(
  frequency: Frequency,
  startOn: string,
  rest: { id?: string; endOn?: string; isActive?: boolean } = {},
): RecurrenceRule {
  return {
    id: rest.id ?? 'rule-rent',
    frequency,
    startOn: toCalendarDate(startOn),
    endOn: rest.endOn === undefined ? null : toCalendarDate(rest.endOn),
    isActive: rest.isActive ?? true,
  };
}

export const RECURRENCE_FIXTURE_MONTHEND_ANCHOR_31 = {
  rule: rule('monthly', '2026-01-31'),
  from: '2026-01-01',
  to: '2027-02-28',
  expectedIso: [
    '2026-01-31',
    '2026-02-28',
    '2026-03-31',
    '2026-04-30',
    '2026-05-31',
    '2026-06-30',
    '2026-07-31',
    '2026-08-31',
    '2026-09-30',
    '2026-10-31',
    '2026-11-30',
    '2026-12-31',
    '2027-01-31',
    '2027-02-28',
  ],
};

export const RECURRENCE_FIXTURE_LEAP_FEB_29 = {
  rule: rule('yearly', '2028-02-29'),
  from: '2028-01-01',
  to: '2032-12-31',
  expectedIso: [
    '2028-02-29',
    '2029-02-28',
    '2030-02-28',
    '2031-02-28',
    '2032-02-29',
  ],
};

export const RECURRENCE_FIXTURE_BIWEEKLY_ANCHORED = {
  rule: rule('biweekly', '2026-01-02'),
  from: '2026-01-01',
  to: '2026-04-01',
  expectedIso: [
    '2026-01-02',
    '2026-01-16',
    '2026-01-30',
    '2026-02-13',
    '2026-02-27',
    '2026-03-13',
    '2026-03-27',
  ],
};

export const RECURRENCE_FIXTURE_WEEKLY_DST = {
  rule: rule('weekly', '2026-03-01'),
  from: '2026-03-01',
  to: '2026-04-05',
  expectedIso: [
    '2026-03-01',
    '2026-03-08',
    '2026-03-15',
    '2026-03-22',
    '2026-03-29',
    '2026-04-05',
  ],
};

export const RECURRENCE_FIXTURE_END_DATE_INCLUSIVE = {
  rule: rule('monthly', '2026-01-15', { endOn: '2026-03-15' }),
  from: '2026-01-01',
  to: '2026-12-31',
  expectedIso: ['2026-01-15', '2026-02-15', '2026-03-15'],
};

/** Shared with safe-to-spend.md and money-timeline.md: rent, paid early. */
export const RECURRENCE_FIXTURE_DEDUPE_RENT_PAID_EARLY = {
  today: toCalendarDate('2026-09-10'),
  rule: rule('monthly', '2025-01-12'),
  occurrences: [{ ruleId: 'rule-rent', date: toCalendarDate('2026-09-12') }],
  actuals: [
    {
      id: 'txn-early-rent',
      recurringTransactionId: 'rule-rent',
      occurrenceOn: toCalendarDate('2026-09-12'),
      date: toCalendarDate('2026-09-09'),
      amountMinor: 1_500_000,
    },
  ],
  expected: {
    remaining: [],
    suppressed: [
      {
        occurrence: { ruleId: 'rule-rent', date: '2026-09-12' },
        byActualId: 'txn-early-rent',
        periodKey: '2026-09',
      },
    ],
  },
};
