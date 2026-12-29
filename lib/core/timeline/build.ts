/**
 * The Money Timeline (M8-B02), per docs/domain/money-timeline.md: what is
 * coming, in order, each event with the balance it leaves behind. Pure:
 * `today` is injected, and nothing rounds, because it only adds.
 */

import { addDays, assertCalendarDate } from '../dates/calendar-date';
import { assertSameCurrency, sumMinor } from '../money/arithmetic';
import { InvalidHorizonError, InvalidTimelineInputError } from './errors';
import {
  TIMELINE_HORIZONS,
  type TimelineDay,
  type TimelineEvent,
  type TimelineFilters,
  type TimelineHorizonDays,
  type TimelineInput,
  type TimelineInputEvent,
  type TimelineResult,
} from './types';

/** Past this many events the latest are dropped, and the result says so. */
export const MAX_TIMELINE_EVENTS = 500;

/** Throws InvalidHorizonError unless `days` is one of TIMELINE_HORIZONS. */
export function assertTimelineHorizon(
  days: number,
): asserts days is TimelineHorizonDays {
  if (!(TIMELINE_HORIZONS as readonly number[]).includes(days)) {
    throw new InvalidHorizonError(
      `horizon must be one of ${TIMELINE_HORIZONS.join(', ')} days, got ${String(days)}`,
    );
  }
}

function assertEvents(input: TimelineInput): void {
  const seen = new Set<string>();
  for (const event of input.events) {
    assertCalendarDate(event.date, `event ${event.sourceId} date`);
    // sumMinor refuses a fraction, on every event, in the horizon or not.
    if (sumMinor([event.amountMinor]) <= 0) {
      throw new InvalidTimelineInputError(
        `event ${event.sourceId}: amount must be positive, got ${String(event.amountMinor)}`,
      );
    }
    if (seen.has(event.sourceId)) {
      throw new InvalidTimelineInputError(
        `event ${event.sourceId} appears twice and would count twice`,
      );
    }
    seen.add(event.sourceId);
  }
  assertSameCurrency(input.currency, input.events, 'timeline events');
}

/**
 * A total order, so no two inputs with the same rows can differ: date, then
 * income before expense, then the larger amount, then `sourceId`. Income goes
 * first because a salary and a rent on one day must not show a dip below zero
 * that never happens.
 */
function compareEvents(a: TimelineInputEvent, b: TimelineInputEvent): number {
  if (a.date !== b.date) return a.date < b.date ? -1 : 1;
  if (a.direction !== b.direction) return a.direction === 'in' ? -1 : 1;
  if (a.amountMinor !== b.amountMinor) return b.amountMinor - a.amountMinor;
  return a.sourceId < b.sourceId ? -1 : 1;
}

/** An absent or empty choice keeps everything. */
function allows<T>(choice: readonly T[] | undefined, value: T): boolean {
  return choice === undefined || choice.length === 0 || choice.includes(value);
}

function matches(event: TimelineInputEvent, filters: TimelineFilters): boolean {
  return (
    allows(filters.accountIds, event.accountId) &&
    allows<string | null>(filters.categoryIds, event.categoryId) &&
    allows(filters.kinds, event.sourceKind) &&
    allows(filters.directions, event.direction)
  );
}

/**
 * At most `max` of the earliest events, cut between days. Part of a day would
 * be its income without its bills, which can hide a shortfall. A first day over
 * the cap by itself is kept whole.
 */
function wholeDays(
  sorted: readonly TimelineInputEvent[],
  max: number,
): readonly TimelineInputEvent[] {
  const cut = sorted[max]?.date;
  if (cut === undefined) return sorted;
  const kept = sorted.filter((event) => event.date < cut);
  return kept.length > 0 ? kept : sorted.filter((event) => event.date === cut);
}

export function buildMoneyTimeline(input: TimelineInput): TimelineResult {
  const { today, horizonDays, currency, filters = {} } = input;
  const maxEvents = input.maxEvents ?? MAX_TIMELINE_EVENTS;
  assertCalendarDate(today, 'today');
  assertTimelineHorizon(horizonDays);
  if (!Number.isSafeInteger(maxEvents) || maxEvents < 1) {
    throw new InvalidTimelineInputError(
      `maxEvents must be a positive whole number, got ${String(maxEvents)}`,
    );
  }
  assertEvents(input);

  const horizon = { from: today, to: addDays(today, horizonDays) };
  const included = input.events
    .filter(
      (event) =>
        // A transaction dated today is already in the opening balance.
        (event.sourceKind === 'recurring'
          ? event.date >= today
          : event.date > today) &&
        event.date <= horizon.to &&
        matches(event, filters),
    )
    .sort(compareEvents);

  const shown = wholeDays(included, maxEvents);

  const openingBalanceMinor = sumMinor([input.openingBalanceMinor]);
  let balance = openingBalanceMinor;
  const events = shown.map((event): TimelineEvent => {
    const signedAmountMinor =
      event.direction === 'in' ? event.amountMinor : -event.amountMinor;
    balance = sumMinor([balance, signedAmountMinor]);
    return { ...event, signedAmountMinor, projectedBalanceAfterMinor: balance };
  });

  const days: TimelineDay[] = [];
  for (const event of events) {
    const day = days.at(-1);
    const sameDay = day?.date === event.date;
    if (sameDay) days.pop();
    days.push({
      date: event.date,
      events: sameDay ? [...day.events, event] : [event],
      endOfDayBalanceMinor: event.projectedBalanceAfterMinor,
    });
  }

  // The opening balance is a point on the line too: someone already overdrawn
  // is short today, whatever payday brings.
  const points = [
    { date: today, balanceMinor: openingBalanceMinor },
    ...events.map((event) => ({
      date: event.date,
      balanceMinor: event.projectedBalanceAfterMinor,
    })),
  ];
  const lowest = points.reduce((low, point) =>
    point.balanceMinor < low.balanceMinor ? point : low,
  );
  const short = points.find((point) => point.balanceMinor < 0);

  return {
    days,
    openingBalanceMinor,
    endingBalanceMinor: balance,
    shortfallDate: short?.date ?? null,
    minProjectedBalanceMinor: lowest.balanceMinor,
    minProjectedBalanceDate: lowest.date,
    horizon,
    isFiltered: Object.values(filters).some(
      (choice: readonly string[] | undefined) => (choice?.length ?? 0) > 0,
    ),
    truncated: shown.length < included.length,
    currency,
  };
}
