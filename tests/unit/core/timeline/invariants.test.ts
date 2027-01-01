import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { addDays, toCalendarDate } from '@/lib/core/dates/calendar-date';
import { computeSafeToSpend } from '@/lib/core/safe-to-spend';
import {
  buildMoneyTimeline,
  TIMELINE_HORIZONS,
  type TimelineInput,
  type TimelineInputEvent,
  type TimelineResult,
} from '@/lib/core/timeline';

/** docs/domain/money-timeline.md#invariants-for-property-tests, by number. */

const RUNS = { numRuns: 300 };
/** The 1st of a 31-day month: 30 days on is its last day. */
const TODAY = toCalendarDate('2026-10-01');
const flatten = (r: TimelineResult) => r.days.flatMap((d) => d.events);
const total = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);

const eventsArb: fc.Arbitrary<TimelineInputEvent[]> = fc.uniqueArray(
  fc
    .record({
      sourceId: fc.uuid(),
      sourceKind: fc.constantFrom('scheduled', 'recurring'),
      offset: fc.integer({ min: -5, max: 100 }),
      // Few distinct amounts, so ties reach the last tiebreak.
      amountMinor: fc.oneof(
        fc.constantFrom(100, 200),
        fc.integer({ min: 1, max: 10_000_000_000 }),
      ),
      direction: fc.constantFrom('in', 'out'),
      accountId: fc.constantFrom('acc-a', 'acc-b'),
      categoryId: fc.constantFrom('cat-a', null),
    })
    .map(({ offset, ...rest }) => ({
      ...rest,
      date: addDays(TODAY, offset),
      label: 'x',
      currency: 'PHP',
      recurringTransactionId: null,
    })),
  { selector: (e) => e.sourceId, maxLength: 40 },
);

const inputArb: fc.Arbitrary<TimelineInput> = fc.record({
  today: fc.constant(TODAY),
  horizonDays: fc.constantFrom(...TIMELINE_HORIZONS),
  openingBalanceMinor: fc.integer({ min: -1_000_000_000, max: 1_000_000_000 }),
  currency: fc.constant('PHP' as const),
  events: eventsArb,
});

describe('timeline invariants', () => {
  it('1, 2, 6, 10: the balance is an exact running sum', async () => {
    await fc.assert(
      fc.property(inputArb, (input) => {
        const r = buildMoneyTimeline(input);
        const events = flatten(r);
        let balance = input.openingBalanceMinor;
        for (const e of events) {
          expect(e.signedAmountMinor).toBe(
            e.direction === 'in' ? e.amountMinor : -e.amountMinor,
          );
          balance += e.signedAmountMinor;
          expect(e.projectedBalanceAfterMinor).toBe(balance);
        }
        expect(r.endingBalanceMinor).toBe(balance);
        expect(r.minProjectedBalanceMinor).toBe(
          Math.min(
            input.openingBalanceMinor,
            ...events.map((e) => e.projectedBalanceAfterMinor),
          ),
        );
      }),
      RUNS,
    );
  });

  it('3, 4, 8, 9: total order, inside the horizon, no empty days', async () => {
    await fc.assert(
      fc.property(
        inputArb,
        fc.iterator(fc.nat(), { minLength: Number.POSITIVE_INFINITY }),
        (input, seeds) => {
          const r = buildMoneyTimeline(input);
          const shuffled = input.events
            .map((e) => [seeds.next().value!, e] as const)
            .sort((a, b) => a[0] - b[0])
            .map(([, e]) => e);
          expect(buildMoneyTimeline({ ...input, events: shuffled })).toEqual(r);
          r.days.forEach((d, i) => {
            expect(d.events.length).toBeGreaterThan(0);
            expect(d.events.every((e) => e.date === d.date)).toBe(true);
            if (i > 0) expect(d.date > r.days[i - 1]!.date).toBe(true);
            expect(d.date >= r.horizon.from && d.date <= r.horizon.to).toBe(
              true,
            );
          });
        },
      ),
      RUNS,
    );
  });

  it('5: a shortfall is the first day below zero, today included', async () => {
    await fc.assert(
      fc.property(inputArb, (input) => {
        const r = buildMoneyTimeline(input);
        const events = flatten(r);
        const expected =
          input.openingBalanceMinor < 0
            ? TODAY
            : events.find((e) => e.projectedBalanceAfterMinor < 0)?.date;
        expect(r.shortfallDate).toBe(expected ?? null);
        // The two never disagree about whether there is one.
        expect(r.minProjectedBalanceMinor < 0).toBe(r.shortfallDate !== null);
      }),
      RUNS,
    );
  });

  it('7: a filter only ever removes events', async () => {
    await fc.assert(
      fc.property(inputArb, (input) => {
        const all = new Set(
          flatten(buildMoneyTimeline(input)).map((e) => e.sourceId),
        );
        const some = flatten(
          buildMoneyTimeline({
            ...input,
            filters: { accountIds: ['acc-a'], directions: ['out'] },
          }),
        );
        expect(some.every((e) => all.has(e.sourceId))).toBe(true);
        expect(
          some.every((e) => e.accountId === 'acc-a' && e.direction === 'out'),
        ).toBe(true);
      }),
      RUNS,
    );
  });

  it('11: agrees with Safe to Spend over the same month', async () => {
    await fc.assert(
      fc.property(eventsArb, (events) => {
        const timeline = buildMoneyTimeline({
          today: TODAY,
          horizonDays: 30,
          openingBalanceMinor: 0,
          currency: 'PHP',
          events,
        });
        expect(timeline.horizon.to).toBe('2026-10-31');
        const sts = computeSafeToSpend({
          today: TODAY,
          horizon: timeline.horizon,
          currency: 'PHP',
          accounts: [],
          scheduled: events.map((e, i) => ({
            id: e.sourceId,
            label: e.label,
            date: e.date,
            amountMinor: e.amountMinor,
            currency: e.currency,
            direction: e.direction,
            isDebtPayment: e.direction === 'out' && i % 3 === 0,
            sourceKind:
              e.sourceKind === 'scheduled' ? 'transaction' : 'recurring',
          })),
          plannedSavings: [],
          receivedIncomeThisPeriodMinor: 0,
        });
        const term = (key: string) =>
          sts.terms.find((t) => t.key === key)!.totalMinor;
        const flow = (direction: 'in' | 'out') =>
          total(
            flatten(timeline)
              .filter((e) => e.direction === direction)
              .map((e) => e.amountMinor),
          );
        expect(flow('in')).toBe(term('expectedIncome'));
        expect(flow('out')).toBe(
          term('upcomingExpenses') + term('debtPayments'),
        );
        expect(timeline.endingBalanceMinor).toBe(sts.totalMinor);
      }),
      RUNS,
    );
  });
});
