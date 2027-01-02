import { describe, expect, it } from 'vitest';

import { toCalendarDate } from '@/lib/core/dates/calendar-date';
import {
  unrecordedOccurrences,
  type MaterializedActual,
  type RecurrenceRule,
} from '@/lib/core/recurrence';

/** M8-F06: docs/domain/recurrence.md#overdue-occurrences. */

const TODAY = toCalendarDate('2026-09-15');

const rule = (
  id: string,
  startOn: string,
  rest: Partial<RecurrenceRule> = {},
): RecurrenceRule => ({
  id,
  frequency: 'monthly',
  startOn: toCalendarDate(startOn),
  endOn: null,
  isActive: true,
  ...rest,
});

const paid = (ruleId: string, on: string): MaterializedActual => ({
  id: `payment-${ruleId}-${on}`,
  recurringTransactionId: ruleId,
  occurrenceOn: toCalendarDate(on),
  date: toCalendarDate(on),
  amountMinor: 100,
});

const found = (
  rules: readonly RecurrenceRule[],
  payments: readonly MaterializedActual[] = [],
) =>
  unrecordedOccurrences(rules, payments, TODAY).map(
    (o) => `${o.rule.id} ${o.date}`,
  );

describe('unrecordedOccurrences', () => {
  it('reaches back 31 days and stops at yesterday', () => {
    expect(
      found([
        rule('today', '2026-09-15', { frequency: 'yearly' }),
        rule('yesterday', '2026-09-14', { frequency: 'yearly' }),
        rule('31-days', '2026-08-15', { frequency: 'yearly' }),
        rule('32-days', '2026-08-14', { frequency: 'yearly' }),
      ]),
    ).toEqual(['yesterday 2026-09-14', '31-days 2026-08-15']);
  });

  it('leaves out what a payment settles, and keeps the next one', () => {
    const weekly = rule('weekly', '2026-08-25', { frequency: 'weekly' });
    expect(found([weekly], [paid('weekly', '2026-09-01')])).toEqual([
      'weekly 2026-09-08',
      'weekly 2026-08-25',
    ]);
  });

  it('is the most recent first, then by rule, whatever order they come in', () => {
    const rules = [
      rule('b', '2026-09-01'),
      rule('c', '2026-09-10'),
      rule('a', '2026-09-01'),
    ];
    const expected = ['c 2026-09-10', 'a 2026-09-01', 'b 2026-09-01'];
    expect(found(rules)).toEqual(expected);
    expect(found([...rules].reverse())).toEqual(expected);
  });

  it('lists nothing for a paused rule, or after one has ended', () => {
    expect(
      found([
        rule('paused', '2026-09-01', { isActive: false }),
        rule('ended', '2026-07-20', { endOn: toCalendarDate('2026-08-19') }),
      ]),
    ).toEqual([]);
  });
});
