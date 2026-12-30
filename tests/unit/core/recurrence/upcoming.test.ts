import { describe, expect, it } from 'vitest';

import { toCalendarDate } from '@/lib/core/dates/calendar-date';
import {
  upcomingOccurrences,
  type MaterializedActual,
} from '@/lib/core/recurrence';

import { rule } from './fixtures';

/** M8-B10: what a rule still has to come, for Safe to Spend and the timeline. */

const from = toCalendarDate('2026-09-09');
const to = toCalendarDate('2026-10-31');
const paid = (
  ruleId: string,
  occurrenceOn: string,
  date: string,
): MaterializedActual => ({
  id: `${ruleId}-${occurrenceOn}`,
  recurringTransactionId: ruleId,
  occurrenceOn: toCalendarDate(occurrenceOn),
  date: toCalendarDate(date),
  amountMinor: 1,
});

describe('upcomingOccurrences', () => {
  it('lists each rule’s dates, both ends included', () => {
    const today = rule('monthly', '2026-01-09', { id: 'today' });
    const last = rule('monthly', '2026-01-31', { id: 'last' });
    expect(upcomingOccurrences([today, last], [], from, to)).toEqual([
      { rule: today, date: '2026-09-09' },
      { rule: today, date: '2026-10-09' },
      { rule: last, date: '2026-09-30' },
      { rule: last, date: '2026-10-31' },
    ]);
  });

  it('leaves out a bill already paid, and only that one', () => {
    const rent = rule('monthly', '2026-01-12', { id: 'rent' });
    const net = rule('monthly', '2026-01-12', { id: 'net' });
    const early = [
      paid('rent', '2026-10-12', '2026-09-01'),
      paid('gone', '2026-09-12', '2026-09-01'),
    ];
    expect(upcomingOccurrences([rent, net], early, from, to)).toEqual([
      { rule: rent, date: '2026-09-12' },
      { rule: net, date: '2026-09-12' },
      { rule: net, date: '2026-10-12' },
    ]);
  });

  it('is empty for a paused or ended rule, and for none', () => {
    const paused = rule('weekly', '2026-01-01', { id: 'p', isActive: false });
    const ended = rule('weekly', '2026-01-01', {
      id: 'e',
      endOn: '2026-09-02',
    });
    expect(upcomingOccurrences([paused, ended], [], from, to)).toEqual([]);
    expect(upcomingOccurrences([], [], from, to)).toEqual([]);
  });
});
