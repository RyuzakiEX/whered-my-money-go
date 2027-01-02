import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { addDays, toCalendarDate } from '@/lib/core/dates/calendar-date';
import {
  FREQUENCIES,
  nextOccurrences,
  nextUnpaidOccurrence,
  upcomingOccurrences,
  type MaterializedActual,
} from '@/lib/core/recurrence';

import { rule } from './fixtures';

/** M8-F04: the dates the recurring screen shows. */

const d = toCalendarDate;
const paid = (occurrenceOn: string, ruleId = 'rule-rent') => ({
  id: `${ruleId}-${occurrenceOn}`,
  recurringTransactionId: ruleId,
  occurrenceOn: d(occurrenceOn),
  date: d('2026-01-01'),
  amountMinor: 1,
});

describe('nextOccurrences', () => {
  it('comes back to the 31st after a short month', () => {
    expect(
      nextOccurrences(rule('monthly', '2027-01-31'), d('2027-01-02'), 5),
    ).toEqual([
      '2027-01-31',
      '2027-02-28',
      '2027-03-31',
      '2027-04-30',
      '2027-05-31',
    ]);
  });

  it('counts from the start, or from today once it has started', () => {
    const weekly = rule('weekly', '2026-01-01');
    expect(nextOccurrences(weekly, d('2025-06-01'), 2)).toEqual([
      '2026-01-01',
      '2026-01-08',
    ]);
    expect(nextOccurrences(weekly, d('2026-01-08'), 2)).toEqual([
      '2026-01-08',
      '2026-01-15',
    ]);
    expect(nextOccurrences(weekly, d('2026-01-09'), 1)).toEqual(['2026-01-15']);
  });

  it('stops at the end date, which is included', () => {
    const ending = rule('monthly', '2026-01-15', { endOn: '2026-03-15' });
    expect(nextOccurrences(ending, d('2026-02-01'), 5)).toEqual([
      '2026-02-15',
      '2026-03-15',
    ]);
    expect(nextOccurrences(ending, d('2026-03-16'), 5)).toEqual([]);
  });

  it('is empty while paused, and past the last date there is', () => {
    expect(
      nextOccurrences(
        rule('weekly', '2026-01-01', { isActive: false }),
        d('2026-01-01'),
        5,
      ),
    ).toEqual([]);
    expect(
      nextOccurrences(rule('yearly', '9998-06-01'), d('9998-01-01'), 5),
    ).toEqual(['9998-06-01', '9999-06-01']);
    expect(
      nextOccurrences(rule('weekly', '9999-12-31'), d('9999-01-01'), 5),
    ).toEqual(['9999-12-31']);
  });
});

describe('nextUnpaidOccurrence', () => {
  const rent = rule('monthly', '2026-01-12');

  it('is the next date, today included', () => {
    expect(nextUnpaidOccurrence(rent, [], d('2026-09-12'))).toBe('2026-09-12');
    expect(nextUnpaidOccurrence(rent, [], d('2026-09-13'))).toBe('2026-10-12');
  });

  it('skips the ones already paid, and no others', () => {
    expect(
      nextUnpaidOccurrence(
        rent,
        [paid('2026-09-12'), paid('2026-10-12'), paid('2026-12-12')],
        d('2026-09-09'),
      ),
    ).toBe('2026-11-12');
    expect(
      nextUnpaidOccurrence(rent, [paid('2026-08-12')], d('2026-09-09')),
    ).toBe('2026-09-12');
  });

  it('ignores another rule’s payment', () => {
    expect(
      nextUnpaidOccurrence(rent, [paid('2026-09-12', 'net')], d('2026-09-09')),
    ).toBe('2026-09-12');
  });

  it('is null when paused, ended, or paid to the end', () => {
    expect(
      nextUnpaidOccurrence({ ...rent, isActive: false }, [], d('2026-09-09')),
    ).toBeNull();
    const last = { ...rent, endOn: d('2026-09-12') };
    expect(nextUnpaidOccurrence(last, [], d('2026-09-13'))).toBeNull();
    expect(
      nextUnpaidOccurrence(last, [paid('2026-09-12')], d('2026-09-09')),
    ).toBeNull();
  });

  it('property: it is the first the timeline would show', async () => {
    const today = d('2026-09-09');
    await fc.assert(
      fc.property(
        fc.constantFrom(...FREQUENCIES),
        fc.integer({ min: -900, max: 60 }),
        fc.uniqueArray(fc.integer({ min: 0, max: 5 })),
        (frequency, startOffset, paidIndexes) => {
          const r = rule(frequency, addDays(today, startOffset));
          const ahead = nextOccurrences(r, today, 6);
          const payments: MaterializedActual[] = paidIndexes.flatMap((i) =>
            ahead[i] ? [paid(ahead[i])] : [],
          );
          expect(nextUnpaidOccurrence(r, payments, today)).toBe(
            upcomingOccurrences([r], payments, today, addDays(today, 3000))[0]
              ?.date,
          );
        },
      ),
      { numRuns: 300 },
    );
  });
});
