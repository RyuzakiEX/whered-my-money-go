/**
 * What the pages say about a built forecast: which payment to look at when the
 * balance goes below zero, the payments coming next, and the chart's points
 * (docs/domain/money-timeline.md#acting-on-a-shortfall).
 */

import { toDayNumber, type CalendarDate } from '../dates/calendar-date';
import type { Minor } from '../money/parse';
import type { TimelineEvent, TimelineResult } from './types';

/**
 * The largest outflow up to the shortfall, that day included: it is often the
 * one that causes it. For a balance already below zero, nothing earlier is
 * left to move, so the largest in the whole horizon. The earliest wins a tie.
 * Null with no shortfall, or when nothing is going out.
 */
export function paymentToReconsider(
  result: TimelineResult,
): TimelineEvent | null {
  const { shortfallDate, openingBalanceMinor, days } = result;
  if (shortfallDate === null) return null;
  const alreadyShort = openingBalanceMinor < 0;
  return days
    .filter((day) => alreadyShort || day.date <= shortfallDate)
    .flatMap((day) => day.events)
    .filter((event) => event.direction === 'out')
    .reduce<TimelineEvent | null>(
      (largest, event) =>
        largest === null || event.amountMinor > largest.amountMinor
          ? event
          : largest,
      null,
    );
}

/** The next payments going out, soonest first, and how many follow them. */
export function upcomingPayments(
  result: TimelineResult,
  limit: number,
): { readonly shown: readonly TimelineEvent[]; readonly more: number } {
  const payments = result.days
    .flatMap((day) => day.events)
    .filter((event) => event.direction === 'out');
  const shown = payments.slice(0, limit);
  return { shown, more: payments.length - shown.length };
}

export interface BalancePoint {
  /** The balance now, a day's closing one, or the last one carried to the end. */
  readonly kind: 'now' | 'day' | 'end';
  readonly date: CalendarDate;
  /** `date` as a day count, so the chart can space points by time. */
  readonly dayNumber: number;
  readonly balanceMinor: Minor;
  /** The first point below zero. */
  readonly isShortfall: boolean;
}

/**
 * The balance line. Closing balances are enough: income sorts first within a
 * day, so a day's lowest balance is where it starts or where it ends. A cut
 * list ends at its last day, because what follows is not known.
 */
export function balanceSeries(result: TimelineResult): readonly BalancePoint[] {
  const { days, horizon, openingBalanceMinor, endingBalanceMinor } = result;
  const points: Omit<BalancePoint, 'dayNumber' | 'isShortfall'>[] = [
    { kind: 'now', date: horizon.from, balanceMinor: openingBalanceMinor },
    ...days.map((day) => ({
      kind: 'day' as const,
      date: day.date,
      balanceMinor: day.endOfDayBalanceMinor,
    })),
  ];
  if (!result.truncated && points.at(-1)?.date !== horizon.to) {
    points.push({
      kind: 'end',
      date: horizon.to,
      balanceMinor: endingBalanceMinor,
    });
  }
  const shortfall = points.findIndex((point) => point.balanceMinor < 0);
  return points.map((point, index) => ({
    ...point,
    dayNumber: toDayNumber(point.date),
    isShortfall: index === shortfall,
  }));
}
