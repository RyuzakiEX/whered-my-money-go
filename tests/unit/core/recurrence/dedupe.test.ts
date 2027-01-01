import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  addDays,
  toCalendarDate,
  type CalendarDate,
} from '@/lib/core/dates/calendar-date';
import {
  dedupeMaterialized,
  expandOccurrences,
  FREQUENCIES,
  occurrenceAt,
  periodKeyFor,
  type MaterializedActual,
  type ProjectedOccurrence,
  type RecurrenceRule,
} from '@/lib/core/recurrence';

import { RECURRENCE_FIXTURE_DEDUPE_RENT_PAID_EARLY, rule } from './fixtures';

const occurrence = (date: string, ruleId = 'rule-rent') => ({
  ruleId,
  date: toCalendarDate(date),
});

/** A payment of the occurrence on `occurrenceOn`, made on `date`. */
const paid = (
  occurrenceOn: string | null,
  date: string,
  rest: Partial<MaterializedActual> = {},
): MaterializedActual => ({
  id: 'txn',
  recurringTransactionId: 'rule-rent',
  occurrenceOn: occurrenceOn === null ? null : toCalendarDate(occurrenceOn),
  date: toCalendarDate(date),
  amountMinor: 1_500_000,
  ...rest,
});

const dates = (items: readonly ProjectedOccurrence[]) =>
  items.map((o) => o.date);

describe('dedupeMaterialized', () => {
  const f = RECURRENCE_FIXTURE_DEDUPE_RENT_PAID_EARLY;
  const rent = [f.rule];

  it('drops rent that was paid three days early, and says by what', () => {
    expect(dedupeMaterialized(f.occurrences, f.actuals, rent)).toEqual(
      f.expected,
    );
  });

  it('counts rent due the 1st once when paid the month before', () => {
    const first = [rule('monthly', '2025-01-01')];
    const { remaining, suppressed } = dedupeMaterialized(
      [occurrence('2026-10-01'), occurrence('2026-11-01')],
      [paid('2026-10-01', '2026-09-30')],
      first,
    );
    expect(dates(remaining)).toEqual(['2026-11-01']);
    expect(suppressed.map((s) => s.periodKey)).toEqual(['2026-10']);
  });

  it('settles only the week it names when paid the day before', () => {
    const { remaining } = dedupeMaterialized(
      [occurrence('2026-09-07'), occurrence('2026-09-14')],
      [paid('2026-09-07', '2026-09-06')],
      [rule('weekly', '2026-08-31')],
    );
    expect(dates(remaining)).toEqual(['2026-09-14']);
  });

  it('keeps this month when the payment names the month before', () => {
    const { remaining, suppressed } = dedupeMaterialized(
      f.occurrences,
      [paid('2026-08-12', '2026-09-09')],
      rent,
    );
    expect(remaining).toEqual(f.occurrences);
    expect(suppressed).toEqual([]);
  });

  it('does not match on the amount: the landlord may have raised it', () => {
    const { remaining } = dedupeMaterialized(
      f.occurrences,
      [paid('2026-09-12', '2026-09-09', { amountMinor: 1_520_000 })],
      rent,
    );
    expect(remaining).toEqual([]);
  });

  it('settles by period, not by exact date, if a rule was edited', () => {
    const { remaining } = dedupeMaterialized(
      [occurrence('2026-09-15')],
      [paid('2026-09-12', '2026-09-12')],
      [rule('monthly', '2025-01-15')],
    );
    expect(remaining).toEqual([]);
  });

  it('never lets an ordinary transaction settle a bill', () => {
    const { remaining } = dedupeMaterialized(
      f.occurrences,
      [
        paid(null, '2026-09-12', { recurringTransactionId: null }),
        // Its rule was deleted: the date stays, the reference does not.
        paid('2026-09-12', '2026-09-12', { recurringTransactionId: null }),
      ],
      rent,
    );
    expect(remaining).toEqual(f.occurrences);
  });

  it('ignores a payment for a rule it was not given', () => {
    const { remaining } = dedupeMaterialized(
      f.occurrences,
      [paid('2026-09-12', '2026-09-12', { recurringTransactionId: 'gone' })],
      rent,
    );
    expect(remaining).toEqual(f.occurrences);
  });

  it('does not mix up two rules due the same day', () => {
    const { remaining } = dedupeMaterialized(
      [occurrence('2026-09-12'), occurrence('2026-09-12', 'rule-net')],
      [paid('2026-09-12', '2026-09-09')],
      [f.rule, rule('monthly', '2025-01-12', { id: 'rule-net' })],
    );
    expect(remaining).toEqual([occurrence('2026-09-12', 'rule-net')]);
  });

  it('drops one occurrence for two payments, and names the earliest', () => {
    const actuals = [
      paid('2026-09-12', '2026-09-11', { id: 'a-late' }),
      paid('2026-09-12', '2026-09-09', { id: 'c-early' }),
      paid('2026-09-12', '2026-09-09', { id: 'b-early' }),
    ];
    for (const order of [actuals, [...actuals].reverse()]) {
      const { remaining, suppressed } = dedupeMaterialized(
        f.occurrences,
        order,
        rent,
      );
      expect(remaining).toEqual([]);
      expect(suppressed.map((s) => s.byActualId)).toEqual(['b-early']);
    }
  });

  it('carries the caller’s own fields through', () => {
    const labelled = { ...occurrence('2026-10-12'), label: 'Rent' };
    const { remaining } = dedupeMaterialized([labelled], f.actuals, rent);
    expect(remaining[0]).toBe(labelled);
  });

  it('is the identity on empty lists', () => {
    expect(dedupeMaterialized([], f.actuals, rent)).toEqual({
      remaining: [],
      suppressed: [],
    });
    expect(dedupeMaterialized(f.occurrences, [], rent)).toEqual({
      remaining: f.occurrences,
      suppressed: [],
    });
  });

  it('refuses input it cannot key, rather than count a bill twice', () => {
    expect(() => dedupeMaterialized(f.occurrences, [], [])).toThrow(RangeError);
    expect(() =>
      dedupeMaterialized(f.occurrences, [paid(null, '2026-09-09')], rent),
    ).toThrow(RangeError);
  });
});

describe('periodKeyFor', () => {
  const key = (r: RecurrenceRule, date: string) =>
    periodKeyFor(r, toCalendarDate(date));

  it.each([
    ['monthly', '2025-01-31', '2026-09-30', '2026-09'],
    ['quarterly', '2026-01-15', '2026-07-15', '2026-Q3'],
    // Quarters run from the anchor month, across the year end.
    ['quarterly', '2025-11-30', '2026-02-28', '2025-Q2'],
    ['quarterly', '2025-11-30', '2026-11-30', '2026-Q1'],
    ['quarterly', '2025-11-30', '2025-10-31', '2024-Q4'],
    ['yearly', '2025-11-15', '2026-11-15', '2026'],
    // November to October is one year: October still belongs to the last one.
    ['yearly', '2025-11-15', '2026-10-31', '2025'],
    ['weekly', '2026-01-02', '2026-01-02', 'k=0'],
    ['weekly', '2026-01-02', '2026-01-15', 'k=1'],
    ['biweekly', '2026-01-02', '2026-01-30', 'k=2'],
  ] as const)('%s from %s: %s is %s', (frequency, startOn, date, expected) => {
    expect(key(rule(frequency, startOn), date)).toBe(expected);
  });
});

/**
 * R17–R22 of docs/domain/recurrence.md#invariants-for-property-tests. R23 needs
 * no test: `periodKeyFor` takes no window.
 */
describe('dedupe invariants', () => {
  const RUNS = { numRuns: 500 };
  const BASE = toCalendarDate('2020-01-01');
  const dateArb = fc
    .integer({ min: 0, max: 5843 })
    .map((offset) => addDays(BASE, offset));
  const ruleArb = (id: string): fc.Arbitrary<RecurrenceRule> =>
    fc.record({
      id: fc.constant(id),
      frequency: fc.constantFrom(...FREQUENCIES),
      startOn: dateArb,
      endOn: fc.constant(null),
      isActive: fc.constant(true),
    });

  const caseArb = fc
    .tuple(
      ruleArb('a'),
      ruleArb('b'),
      dateArb,
      fc.array(
        fc.record({
          id: fc.uuid(),
          recurringTransactionId: fc.constantFrom('a', 'b', 'gone', null),
          k: fc.nat(60),
          lead: fc.integer({ min: -40, max: 40 }),
        }),
        { maxLength: 12 },
      ),
    )
    .map(([a, b, from, seeds]) => {
      const rules = [a, b];
      const occurrences = rules.flatMap((r) =>
        expandOccurrences(r, from, addDays(from, 400)).map((date) => ({
          ruleId: r.id,
          date,
        })),
      );
      const actuals = seeds.map(({ id, recurringTransactionId, k, lead }) => {
        const named = rules.find((r) => r.id === recurringTransactionId) ?? a;
        const occurrenceOn: CalendarDate = occurrenceAt(named, k);
        return {
          id,
          recurringTransactionId,
          occurrenceOn,
          date: addDays(occurrenceOn, lead),
          amountMinor: 100,
        };
      });
      return { rules, occurrences, actuals };
    });

  it('R17, R18: splits the list in two, keeping its order', async () => {
    await fc.assert(
      fc.property(caseArb, ({ rules, occurrences, actuals }) => {
        const { remaining, suppressed } = dedupeMaterialized(
          occurrences,
          actuals,
          rules,
        );
        const dropped = new Set(suppressed.map((s) => s.occurrence));
        expect(remaining.length + dropped.size).toBe(occurrences.length);
        expect(remaining).toEqual(occurrences.filter((o) => !dropped.has(o)));
      }),
      RUNS,
    );
  });

  it('drops exactly the occurrences a payment names', async () => {
    await fc.assert(
      fc.property(caseArb, ({ rules, occurrences, actuals }) => {
        const { remaining } = dedupeMaterialized(occurrences, actuals, rules);
        const named = (o: ProjectedOccurrence) =>
          actuals.some(
            (a) =>
              a.recurringTransactionId === o.ruleId &&
              a.occurrenceOn === o.date,
          );
        expect(remaining).toEqual(occurrences.filter((o) => !named(o)));
      }),
      RUNS,
    );
  });

  it('R19, R20, R21: idempotent, unordered, and only links count', async () => {
    await fc.assert(
      fc.property(caseArb, ({ rules, occurrences, actuals }) => {
        const once = dedupeMaterialized(occurrences, actuals, rules);
        expect(
          dedupeMaterialized(once.remaining, actuals, rules).remaining,
        ).toEqual(once.remaining);
        expect(
          dedupeMaterialized(occurrences, [...actuals].reverse(), rules),
        ).toEqual(once);
        expect(
          dedupeMaterialized(
            occurrences,
            actuals.filter((a) => a.recurringTransactionId !== null),
            rules,
          ),
        ).toEqual(once);
      }),
      RUNS,
    );
  });

  it('R22: no two occurrences of a rule share a period', async () => {
    await fc.assert(
      fc.property(ruleArb('a'), (r) => {
        const keys = Array.from({ length: 80 }, (_, k) =>
          periodKeyFor(r, occurrenceAt(r, k)),
        );
        expect(new Set(keys).size).toBe(80);
      }),
      RUNS,
    );
  });
});
