import { describe, expect, it } from 'vitest';

import { toCalendarDate } from '@/lib/core/dates/calendar-date';
import { MixedCurrencyError, MoneyError } from '@/lib/core/money/arithmetic';
import { dedupeMaterialized } from '@/lib/core/recurrence';
import {
  buildMoneyTimeline,
  InvalidHorizonError,
  InvalidTimelineInputError,
  type TimelineHorizonDays,
  type TimelineResult,
} from '@/lib/core/timeline';

import { RECURRENCE_FIXTURE_DEDUPE_RENT_PAID_EARLY } from '../recurrence/fixtures';
import * as fixtures from './fixtures';

const { event, input } = fixtures;
const flatten = (r: TimelineResult) => r.days.flatMap((d) => d.events);
const labels = (r: TimelineResult) => flatten(r).map((e) => e.label);

describe('buildMoneyTimeline', () => {
  it('reproduces spec §10 exactly', () => {
    const r = buildMoneyTimeline(fixtures.TIMELINE_FIXTURE_SPEC_S10);

    expect(r.days.map((d) => d.date)).toEqual([
      '2026-09-10',
      '2026-09-12',
      '2026-09-15',
      '2026-09-20',
      '2026-09-25',
    ]);
    expect(flatten(r).map((e) => e.projectedBalanceAfterMinor)).toEqual([
      7_700_000, 6_200_000, 5_350_000, 6_550_000, 6_370_000,
    ]);
    expect(r.openingBalanceMinor).toBe(4_200_000);
    expect(r.endingBalanceMinor).toBe(6_370_000);
    expect(r.shortfallDate).toBeNull();
    // It never falls below what the user has today.
    expect(r.minProjectedBalanceMinor).toBe(4_200_000);
    expect(r.minProjectedBalanceDate).toBe('2026-09-09');
    expect(r.horizon).toEqual({ from: '2026-09-09', to: '2026-10-09' });
    expect(r.isFiltered).toBe(false);
    expect(r.truncated).toBe(false);
  });

  it('gives the same answer whatever order the rows arrive in', () => {
    expect(
      JSON.stringify(buildMoneyTimeline(fixtures.TIMELINE_FIXTURE_SHUFFLED)),
    ).toBe(
      JSON.stringify(buildMoneyTimeline(fixtures.TIMELINE_FIXTURE_SPEC_S10)),
    );
  });

  it('has nothing to show for an empty horizon, and says so plainly', () => {
    expect(buildMoneyTimeline(fixtures.TIMELINE_FIXTURE_EMPTY)).toMatchObject({
      days: [],
      endingBalanceMinor: 4_200_000,
      minProjectedBalanceMinor: 4_200_000,
      minProjectedBalanceDate: '2026-09-09',
      shortfallDate: null,
    });
  });

  it('only rises on income alone', () => {
    const r = buildMoneyTimeline(fixtures.TIMELINE_FIXTURE_ALL_INCOME);
    expect(flatten(r).map((e) => e.projectedBalanceAfterMinor)).toEqual([
      7_700_000, 8_900_000,
    ]);
    expect(r.shortfallDate).toBeNull();
  });

  it('closes each day on its last event’s balance', () => {
    const r = buildMoneyTimeline(fixtures.TIMELINE_FIXTURE_SAME_DAY_TIE);
    expect(r.days).toHaveLength(1);
    expect(r.days[0]!.endOfDayBalanceMinor).toBe(2_000_000);
  });
});

describe('order within a day', () => {
  it('puts income first, so there is no dip that never happened', () => {
    const r = buildMoneyTimeline(fixtures.TIMELINE_FIXTURE_SAME_DAY_TIE);
    expect(labels(r)).toEqual(['Salary', 'Rent']);
    expect(r.shortfallDate).toBeNull();
  });

  it('then the larger amount, then the source id by code unit', () => {
    const on = '2026-09-12';
    const r = buildMoneyTimeline(
      input([
        event(on, 'small', 'out', 100, { sourceId: 'a' }),
        event(on, 'tie b', 'out', 900, { sourceId: 'b' }),
        event(on, 'tie B', 'out', 900, { sourceId: 'B' }),
      ]),
    );
    expect(labels(r)).toEqual(['tie B', 'tie b', 'small']);
  });
});

describe('shortfall', () => {
  it('names the day rent takes the balance below zero', () => {
    const r = buildMoneyTimeline(fixtures.TIMELINE_FIXTURE_SHORTFALL);
    expect(r.shortfallDate).toBe('2026-09-12');
    expect(r.minProjectedBalanceMinor).toBe(-500_000);
    expect(r.endingBalanceMinor).toBe(3_000_000);
  });

  it('is not one at exactly zero', () => {
    const r = buildMoneyTimeline(fixtures.TIMELINE_FIXTURE_EXACT_ZERO);
    expect(r.endingBalanceMinor).toBe(0);
    expect(r.shortfallDate).toBeNull();
  });

  it('reports the first crossing only', () => {
    const r = buildMoneyTimeline(fixtures.TIMELINE_FIXTURE_MULTI_CROSSING);
    expect(r.shortfallDate).toBe('2026-09-12');
    expect(r.minProjectedBalanceDate).toBe('2026-09-20');
  });

  it('is today when the user is already overdrawn, and says by how much', () => {
    const r = buildMoneyTimeline(fixtures.TIMELINE_FIXTURE_OPENING_NEGATIVE);
    // Payday repays it, which does not make it untrue now.
    expect(flatten(r)[0]!.projectedBalanceAfterMinor).toBe(3_300_000);
    expect(r.shortfallDate).toBe('2026-09-09');
    expect(r.minProjectedBalanceMinor).toBe(-200_000);
    expect(r.minProjectedBalanceDate).toBe('2026-09-09');
  });

  it('is today when overdrawn with nothing coming up at all', () => {
    const r = buildMoneyTimeline(input([], { openingBalanceMinor: -200_000 }));
    expect(r.shortfallDate).toBe('2026-09-09');
    expect(r.minProjectedBalanceMinor).toBe(-200_000);
  });

  it('dates the lowest point at the first day that reaches it', () => {
    const r = buildMoneyTimeline(
      input([
        event('2026-09-12', 'Rent', 'out', 100),
        event('2026-09-14', 'Refund', 'in', 100),
        event('2026-09-16', 'Internet', 'out', 100),
      ]),
    );
    expect(r.minProjectedBalanceDate).toBe('2026-09-12');
  });
});

describe('what counts as an event', () => {
  it('runs from today to the last day, and leaves today’s spending out', () => {
    const r = buildMoneyTimeline(fixtures.TIMELINE_FIXTURE_HORIZON_BOUNDARY);
    expect(labels(r)).toEqual(['Netflix', 'Rent']);
    expect(r.endingBalanceMinor).toBe(4_200_000 - 54_900 - 1_500_000);
  });

  it('shows rent paid early nowhere: the balance already has it', () => {
    const f = RECURRENCE_FIXTURE_DEDUPE_RENT_PAID_EARLY;
    const projected = [
      ...f.occurrences,
      { ruleId: 'rule-rent', date: toCalendarDate('2026-10-12') },
    ];
    const { remaining } = dedupeMaterialized(projected, f.actuals, [f.rule]);
    const r = buildMoneyTimeline(
      input(
        remaining.map((o) =>
          event(o.date, 'Rent', 'out', 1_500_000, {
            sourceId: `${o.ruleId}:${o.date}`,
            sourceKind: 'recurring',
            recurringTransactionId: o.ruleId,
          }),
        ),
        { today: f.today, horizonDays: 60 },
      ),
    );
    expect(r.days.map((d) => d.date)).toEqual(['2026-10-12']);
  });

  it('keeps the near future when there are too many, and says so', () => {
    const r = buildMoneyTimeline(fixtures.TIMELINE_FIXTURE_TRUNCATED);
    expect(labels(r)).toEqual(['Salary', 'Rent', 'Credit Card']);
    expect(r.truncated).toBe(true);
    expect(r.endingBalanceMinor).toBe(5_350_000);
  });

  it('never shows part of a day: the half shown would be the income', () => {
    const events = [
      event('2026-09-10', 'Coffee', 'out', 100),
      event('2026-09-12', 'Salary', 'in', 3_500_000),
      event('2026-09-12', 'Tuition', 'out', 4_000_000),
    ];
    const r = buildMoneyTimeline(
      input(events, { openingBalanceMinor: 100_000, maxEvents: 2 }),
    );
    expect(labels(r)).toEqual(['Coffee']);
    expect(r.truncated).toBe(true);
    // A first day over the cap on its own is kept whole.
    const first = buildMoneyTimeline(
      input(events.slice(1), { openingBalanceMinor: 100_000, maxEvents: 1 }),
    );
    expect(labels(first)).toEqual(['Salary', 'Tuition']);
    expect(first.truncated).toBe(false);
    expect(first.shortfallDate).toBe('2026-09-12');
  });

  it('does not count rows it was never going to show', () => {
    const r = buildMoneyTimeline(
      input(
        [
          event('2026-09-12', 'Rent', 'out', 100),
          event('2026-09-13', 'Salary', 'in', 100),
          event('2027-09-13', 'Far off', 'out', 100),
        ],
        { maxEvents: 1, filters: { directions: ['out'] } },
      ),
    );
    expect(labels(r)).toEqual(['Rent']);
    expect(r.truncated).toBe(false);
  });

  it('does not claim truncation when the last one just fits', () => {
    const r = buildMoneyTimeline({
      ...fixtures.TIMELINE_FIXTURE_SPEC_S10,
      maxEvents: 5,
    });
    expect(flatten(r)).toHaveLength(5);
    expect(r.truncated).toBe(false);
  });
});

describe('filters', () => {
  const events = [
    event('2026-09-10', 'Salary', 'in', 3_500_000, { categoryId: 'cat-pay' }),
    event('2026-09-12', 'Rent', 'out', 1_500_000, {
      categoryId: 'cat-home',
      sourceKind: 'recurring',
    }),
    event('2026-09-15', 'Coffee', 'out', 20_000, { accountId: 'acc-cash' }),
  ];

  it.each([
    [{ accountIds: ['acc-cash'] }, ['Coffee']],
    [{ categoryIds: ['cat-pay', 'cat-home'] }, ['Salary', 'Rent']],
    [{ kinds: ['recurring'] }, ['Rent']],
    [{ directions: ['out'] }, ['Rent', 'Coffee']],
    [{ directions: ['out'], kinds: ['scheduled'] }, ['Coffee']],
  ] as const)('%j keeps %j', (filters, expected) => {
    const r = buildMoneyTimeline(input(events, { filters }));
    expect(labels(r)).toEqual(expected);
    expect(r.isFiltered).toBe(true);
  });

  it('projects from the rows shown, so the column still adds up', () => {
    const r = buildMoneyTimeline(
      input(events, { filters: { directions: ['out'] } }),
    );
    expect(r.endingBalanceMinor).toBe(4_200_000 - 1_520_000);
  });

  it('tells "nothing matches" from "nothing is coming"', () => {
    const r = buildMoneyTimeline(fixtures.TIMELINE_FIXTURE_FILTERED_EMPTY);
    expect(r.days).toEqual([]);
    expect(r.isFiltered).toBe(true);
  });

  it('treats an empty choice as no filter', () => {
    const r = buildMoneyTimeline(
      input(events, { filters: { accountIds: [], kinds: [] } }),
    );
    expect(flatten(r)).toHaveLength(3);
    expect(r.isFiltered).toBe(false);
  });
});

describe('refuses rather than guesses', () => {
  const rent = event('2026-09-12', 'Rent', 'out', 1_500_000);

  it('a horizon that is not on offer', () => {
    expect(() =>
      buildMoneyTimeline(input([], { horizonDays: 45 as TimelineHorizonDays })),
    ).toThrow(InvalidHorizonError);
  });

  it('an amount in another currency, even past the horizon', () => {
    expect(() =>
      buildMoneyTimeline(
        input([
          rent,
          event('2027-01-01', 'Hotel', 'out', 1, { currency: 'USD' }),
        ]),
      ),
    ).toThrow(MixedCurrencyError);
  });

  it.each([0, -1])('an amount of %d', (amountMinor) => {
    expect(() => buildMoneyTimeline(input([{ ...rent, amountMinor }]))).toThrow(
      InvalidTimelineInputError,
    );
  });

  it('a fraction of a centavo, or a balance past exact integers', () => {
    expect(() =>
      buildMoneyTimeline(input([{ ...rent, amountMinor: 10.5 }])),
    ).toThrow(MoneyError);
    expect(() =>
      buildMoneyTimeline(
        input([{ ...rent, direction: 'in' }], {
          openingBalanceMinor: Number.MAX_SAFE_INTEGER,
        }),
      ),
    ).toThrow(MoneyError);
    expect(() =>
      buildMoneyTimeline(input([], { openingBalanceMinor: 0.5 })),
    ).toThrow(MoneyError);
  });

  it('the same event twice, which would charge it twice', () => {
    expect(() => buildMoneyTimeline(input([rent, rent]))).toThrow(
      InvalidTimelineInputError,
    );
  });

  it.each([0, 2.5])('a cap of %d events', (maxEvents) => {
    expect(() => buildMoneyTimeline(input([rent], { maxEvents }))).toThrow(
      InvalidTimelineInputError,
    );
  });
});
