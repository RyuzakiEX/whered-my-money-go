import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { addDays, toDayNumber } from '@/lib/core/dates/calendar-date';
import {
  balanceSeries,
  buildMoneyTimeline,
  paymentToReconsider,
  upcomingPayments,
  type TimelineInput,
} from '@/lib/core/timeline';

import {
  event,
  input,
  TIMELINE_FIXTURE_ALL_INCOME,
  TIMELINE_FIXTURE_EMPTY,
  TIMELINE_FIXTURE_EXACT_ZERO,
  TIMELINE_FIXTURE_MULTI_CROSSING,
  TIMELINE_FIXTURE_OPENING_NEGATIVE,
  TIMELINE_FIXTURE_SHORTFALL,
  TIMELINE_FIXTURE_SPEC_S10,
  TIMELINE_FIXTURE_TRUNCATED,
  TODAY,
} from './fixtures';

/**
 * M8-F03: what the shortfall banner suggests and the chart draws
 * (docs/domain/money-timeline.md#acting-on-a-shortfall).
 */

const suggested = (i: TimelineInput) =>
  paymentToReconsider(buildMoneyTimeline(i))?.label ?? null;

describe('paymentToReconsider', () => {
  it('is null with no shortfall, a balance of exactly zero included', () => {
    expect(suggested(TIMELINE_FIXTURE_SPEC_S10)).toBeNull();
    expect(suggested(TIMELINE_FIXTURE_EXACT_ZERO)).toBeNull();
    expect(suggested(TIMELINE_FIXTURE_EMPTY)).toBeNull();
  });

  it('can be the payment that causes the shortfall', () => {
    expect(suggested(TIMELINE_FIXTURE_SHORTFALL)).toBe('Rent');
  });

  it('is the largest up to the first crossing, not one after it', () => {
    // Tuition is larger, but on the 20th it is too late for the 12th.
    expect(suggested(TIMELINE_FIXTURE_MULTI_CROSSING)).toBe('Rent');
    expect(
      suggested(
        input(
          [
            event('2026-09-10', 'Laptop', 'out', 900_000),
            event('2026-09-11', 'Salary', 'in', 2_000_000),
            event('2026-09-12', 'Rent', 'out', 2_200_000),
            event('2026-09-12', 'Water', 'out', 50_000),
          ],
          { openingBalanceMinor: 1_000_000 },
        ),
      ),
    ).toBe('Rent');
    expect(
      suggested(
        input(
          [
            event('2026-09-10', 'Laptop', 'out', 900_000),
            event('2026-09-12', 'Water', 'out', 200_000),
          ],
          { openingBalanceMinor: 1_000_000 },
        ),
      ),
    ).toBe('Laptop');
  });

  it('takes the earliest of two the same size', () => {
    expect(
      suggested(
        input(
          [
            event('2026-09-12', 'Second', 'out', 600_000),
            event('2026-09-10', 'First', 'out', 600_000),
          ],
          { openingBalanceMinor: 1_000_000 },
        ),
      ),
    ).toBe('First');
  });

  it('already below zero: the largest anywhere in the horizon', () => {
    expect(suggested(TIMELINE_FIXTURE_OPENING_NEGATIVE)).toBe('Rent');
  });

  it('already below zero with no payment coming: none', () => {
    expect(suggested(input([], { openingBalanceMinor: -200_000 }))).toBeNull();
    expect(
      suggested({
        ...TIMELINE_FIXTURE_ALL_INCOME,
        openingBalanceMinor: -200_000,
      }),
    ).toBeNull();
  });

  it('short today by a bill due today is not "already below zero"', () => {
    const due = event(TODAY, 'Netflix', 'out', 54_900, {
      sourceId: `rule-netflix:${TODAY}`,
      sourceKind: 'recurring',
      recurringTransactionId: 'rule-netflix',
    });
    expect(
      suggested(
        input([due, event('2026-09-12', 'Rent', 'out', 1_500_000)], {
          openingBalanceMinor: 10_000,
        }),
      ),
    ).toBe('Netflix');
  });
});

describe('balanceSeries', () => {
  const series = (i: TimelineInput) => balanceSeries(buildMoneyTimeline(i));
  const plain = (i: TimelineInput) =>
    series(i).map((p) => [p.kind, p.date, p.balanceMinor]);

  it('is now, each day’s closing balance, then the end of the horizon', () => {
    expect(plain(TIMELINE_FIXTURE_SPEC_S10)).toEqual([
      ['now', '2026-09-09', 4_200_000],
      ['day', '2026-09-10', 7_700_000],
      ['day', '2026-09-12', 6_200_000],
      ['day', '2026-09-15', 5_350_000],
      ['day', '2026-09-20', 6_550_000],
      ['day', '2026-09-25', 6_370_000],
      ['end', '2026-10-09', 6_370_000],
    ]);
  });

  it('spaces points by days, so a gap in time is a gap on the chart', () => {
    const [now, first] = series(TIMELINE_FIXTURE_SPEC_S10);
    expect(now?.dayNumber).toBe(toDayNumber('2026-09-09'));
    expect(first?.dayNumber).toBe(toDayNumber('2026-09-10'));
  });

  it('stops where a cut list stops: what follows is unknown', () => {
    expect(plain(TIMELINE_FIXTURE_TRUNCATED).at(-1)).toEqual([
      'day',
      '2026-09-15',
      5_350_000,
    ]);
  });

  it('adds no end when the last event is on the last day', () => {
    const last = addDays(TODAY, 30);
    expect(
      plain(input([event(last, 'Rent', 'out', 100)])).map(([kind]) => kind),
    ).toEqual(['now', 'day']);
  });

  it('marks the first point below zero, and only that one', () => {
    const marked = (i: TimelineInput) =>
      series(i)
        .filter((p) => p.isShortfall)
        .map((p) => [p.kind, p.date]);
    expect(marked(TIMELINE_FIXTURE_MULTI_CROSSING)).toEqual([
      ['day', '2026-09-12'],
    ]);
    expect(marked(TIMELINE_FIXTURE_OPENING_NEGATIVE)).toEqual([['now', TODAY]]);
    expect(marked(TIMELINE_FIXTURE_SPEC_S10)).toEqual([]);
  });

  it('property: a shortfall is always drawn, and so is the lowest point', async () => {
    const inputs = fc
      .record({
        openingBalanceMinor: fc.integer({ min: -5_000, max: 5_000 }),
        rows: fc.array(
          fc.record({
            offset: fc.integer({ min: 0, max: 30 }),
            direction: fc.constantFrom('in' as const, 'out' as const),
            amountMinor: fc.integer({ min: 1, max: 4_000 }),
          }),
          { maxLength: 15 },
        ),
      })
      .map(({ openingBalanceMinor, rows }) =>
        input(
          rows.map((row, i) =>
            event(
              addDays(TODAY, row.offset),
              'x',
              row.direction,
              row.amountMinor,
              {
                sourceId: `row-${String(i)}`,
                sourceKind: 'recurring',
              },
            ),
          ),
          { openingBalanceMinor },
        ),
      );
    await fc.assert(
      fc.property(inputs, (i) => {
        const r = buildMoneyTimeline(i);
        const points = balanceSeries(r);
        expect(points.filter((p) => p.isShortfall).map((p) => p.date)).toEqual(
          r.shortfallDate === null ? [] : [r.shortfallDate],
        );
        expect(
          points.find((p) => p.isShortfall)?.balanceMinor ?? -1,
        ).toBeLessThan(0);
        // Income sorts first within a day, so no dip hides between points.
        expect(Math.min(...points.map((p) => p.balanceMinor))).toBe(
          r.minProjectedBalanceMinor,
        );
        const payment = paymentToReconsider(r);
        if (r.shortfallDate !== null && r.openingBalanceMinor >= 0) {
          expect(payment).not.toBeNull();
        }
      }),
      { numRuns: 300 },
    );
  });
});

describe('upcomingPayments', () => {
  const labels = (i: TimelineInput, limit: number) => {
    const { shown, more } = upcomingPayments(buildMoneyTimeline(i), limit);
    return { shown: shown.map((e) => e.label), more };
  };

  it('is what goes out, soonest first, and never income', () => {
    expect(labels(TIMELINE_FIXTURE_SPEC_S10, 5)).toEqual({
      shown: ['Rent', 'Credit Card', 'Internet'],
      more: 0,
    });
  });

  it('stops at the limit and counts the rest', () => {
    expect(labels(TIMELINE_FIXTURE_SPEC_S10, 2)).toEqual({
      shown: ['Rent', 'Credit Card'],
      more: 1,
    });
    expect(labels(TIMELINE_FIXTURE_SPEC_S10, 3).more).toBe(0);
  });

  it('is empty when nothing goes out', () => {
    expect(labels(TIMELINE_FIXTURE_EMPTY, 5)).toEqual({ shown: [], more: 0 });
  });
});
