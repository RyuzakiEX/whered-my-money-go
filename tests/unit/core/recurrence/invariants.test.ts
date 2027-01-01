import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  addDays,
  endOfMonth,
  toCalendarDate,
  toDayNumber,
} from '@/lib/core/dates/calendar-date';
import {
  expandOccurrences,
  firstOccurrenceOnOrAfter,
  FREQUENCIES,
  occurrenceAt,
  type RecurrenceRule,
} from '@/lib/core/recurrence';

/** R1–R16 of docs/domain/recurrence.md#invariants-for-property-tests. */

const RUNS = { numRuns: 500 };
const BASE = toCalendarDate('2020-01-01');
const day = (d: string) => Number(d.slice(8, 10));

/** 2020 to 2035, so every anchor day and four leap years come up. */
const dateArb = fc
  .integer({ min: 0, max: 5843 })
  .map((offset) => addDays(BASE, offset));

const ruleArb: fc.Arbitrary<RecurrenceRule> = fc
  .record({
    frequency: fc.constantFrom(...FREQUENCIES),
    startOn: dateArb,
    lifetime: fc.option(fc.integer({ min: 0, max: 2000 })),
  })
  .map(({ frequency, startOn, lifetime }) => ({
    id: 'rule',
    frequency,
    startOn,
    endOn: lifetime === null ? null : addDays(startOn, lifetime),
    isActive: true,
  }));

/** Short enough that no expansion reaches the cap. */
const windowArb = fc
  .tuple(dateArb, fc.integer({ min: 0, max: 900 }))
  .map(([from, span]) => ({ from, to: addDays(from, span) }));

describe('recurrence invariants', () => {
  it('R1–R4: ascending, unique, inside the window and the rule', async () => {
    await fc.assert(
      fc.property(ruleArb, windowArb, (rule, { from, to }) => {
        const out = expandOccurrences(rule, from, to);
        out.forEach((d, i) => {
          if (i > 0) expect(d > out[i - 1]!).toBe(true);
          expect(d >= from && d <= to && d >= rule.startOn).toBe(true);
          if (rule.endOn !== null) expect(d <= rule.endOn).toBe(true);
        });
      }),
      RUNS,
    );
  });

  it('R5, R6: splitting a window loses and repeats nothing', async () => {
    await fc.assert(
      fc.property(
        ruleArb,
        windowArb,
        fc.integer({ min: 0, max: 900 }),
        (rule, { from, to }, cut) => {
          const mid = addDays(from, cut);
          if (mid >= to) return;
          expect([
            ...expandOccurrences(rule, from, mid),
            ...expandOccurrences(rule, addDays(mid, 1), to),
          ]).toEqual(expandOccurrences(rule, from, to));
        },
      ),
      RUNS,
    );
  });

  it('R7: agrees with counting up from the first occurrence', async () => {
    await fc.assert(
      fc.property(ruleArb, windowArb, (rule, { from, to }) => {
        const naive: string[] = [];
        for (let k = 0; ; k += 1) {
          const d = occurrenceAt(rule, k);
          if (d > to || (rule.endOn !== null && d > rule.endOn)) break;
          if (d >= from) naive.push(d);
        }
        expect(expandOccurrences(rule, from, to)).toEqual(naive);
      }),
      { numRuns: 200 },
    );
  });

  it('R8, R9: month steps clamp to the anchor day and never lose it', async () => {
    await fc.assert(
      fc.property(ruleArb, fc.nat(200), (rule, k) => {
        if (rule.frequency === 'weekly' || rule.frequency === 'biweekly')
          return;
        const d = occurrenceAt(rule, k);
        expect(day(d)).toBe(Math.min(day(rule.startOn), day(endOfMonth(d))));
      }),
      RUNS,
    );
  });

  it('R10: monthly fires once in every month', async () => {
    await fc.assert(
      fc.property(dateArb, fc.integer({ min: 1, max: 36 }), (startOn, n) => {
        const rule: RecurrenceRule = {
          id: 'rule',
          frequency: 'monthly',
          startOn,
          endOn: null,
          isActive: true,
        };
        const to = endOfMonth(occurrenceAt(rule, n));
        const months = expandOccurrences(rule, startOn, to).map((d) =>
          d.slice(0, 7),
        );
        expect(months).toHaveLength(n + 1);
        expect(new Set(months).size).toBe(n + 1);
      }),
      RUNS,
    );
  });

  it('R11, R15: fixed steps for weeks, strictly later for all', async () => {
    await fc.assert(
      fc.property(ruleArb, fc.nat(300), (rule, k) => {
        const gap =
          toDayNumber(occurrenceAt(rule, k + 1)) -
          toDayNumber(occurrenceAt(rule, k));
        if (rule.frequency === 'weekly') expect(gap).toBe(7);
        else if (rule.frequency === 'biweekly') expect(gap).toBe(14);
        else expect(gap).toBeGreaterThanOrEqual(28);
      }),
      RUNS,
    );
  });

  it('R14, R16: paused is empty, and the first occurrence is the first', async () => {
    await fc.assert(
      fc.property(ruleArb, dateArb, (rule, date) => {
        const far = addDays(date > rule.startOn ? date : rule.startOn, 400);
        expect(firstOccurrenceOnOrAfter(rule, date)).toBe(
          expandOccurrences(rule, date, far)[0] ?? null,
        );
        expect(
          expandOccurrences({ ...rule, isActive: false }, date, far),
        ).toEqual([]);
      }),
      RUNS,
    );
  });
});
