/** The timeline's contract (docs/domain/money-timeline.md#function-contract). */

import type { CalendarDate } from '../dates/calendar-date';
import type { SupportedCurrency } from '../money/currency';
import type { Minor } from '../money/parse';
import type { RecordableOccurrence } from '../recurrence';

/** By `sourceId`: the events a payment can be recorded for (M8-F06). */
export type RecordableEvents = Readonly<Record<string, RecordableOccurrence>>;

/** Days ahead a user can choose; 30 is the default. A bounded set on purpose. */
export const TIMELINE_HORIZONS = [7, 30, 60, 90] as const;

export type TimelineHorizonDays = (typeof TIMELINE_HORIZONS)[number];

/** `scheduled` is a recorded future-dated row; `recurring`, a projection. */
export type TimelineEventKind = 'scheduled' | 'recurring';

export type TimelineDirection = 'in' | 'out';

/**
 * One movement of spendable money still to come. The query leaves out what is
 * not one, by the same rules as Safe to Spend's ScheduledItem: a transfer
 * between two spendable accounts never appears here, and one into an excluded
 * account appears as money going `out`.
 */
export interface TimelineInputEvent {
  /** The transaction's id, or `<rule id>:<date>`: a rule yields many. */
  readonly sourceId: string;
  readonly sourceKind: TimelineEventKind;
  readonly date: CalendarDate;
  /** 'Salary', 'Rent'. */
  readonly label: string;
  /** Always positive; `direction` carries the sign. */
  readonly amountMinor: Minor;
  readonly direction: TimelineDirection;
  readonly currency: string;
  readonly accountId: string;
  readonly categoryId: string | null;
  /** The rule this came from, for drill-through. */
  readonly recurringTransactionId: string | null;
}

export interface TimelineEvent extends TimelineInputEvent {
  /** Positive for `in`, negative for `out`. */
  readonly signedAmountMinor: Minor;
  readonly projectedBalanceAfterMinor: Minor;
}

/** A day with at least one event; empty days are left out. */
export interface TimelineDay {
  readonly date: CalendarDate;
  readonly events: readonly TimelineEvent[];
  readonly endOfDayBalanceMinor: Minor;
}

/** Each list keeps only what it names. Absent or empty means no filter. */
export interface TimelineFilters {
  readonly accountIds?: readonly string[];
  readonly categoryIds?: readonly string[];
  readonly kinds?: readonly TimelineEventKind[];
  readonly directions?: readonly TimelineDirection[];
}

export interface TimelineInput {
  /** The user's local today. Injected; lib/core reads no clock. */
  readonly today: CalendarDate;
  readonly horizonDays: TimelineHorizonDays;
  /** The spendable balance today. May be negative. */
  readonly openingBalanceMinor: Minor;
  /** The profile currency. Every event must already be in it. */
  readonly currency: SupportedCurrency;
  /** Future-dated transactions and recurring occurrences, deduplicated. */
  readonly events: readonly TimelineInputEvent[];
  readonly filters?: TimelineFilters;
  /** Defaults to MAX_TIMELINE_EVENTS. */
  readonly maxEvents?: number;
}

export interface TimelineResult {
  readonly days: readonly TimelineDay[];
  /** With `horizon.from`, the "today" row the list starts from. */
  readonly openingBalanceMinor: Minor;
  readonly endingBalanceMinor: Minor;
  /**
   * The first day the balance is below zero: today, if it already is. Null
   * when it never is; exactly zero is not a shortfall.
   */
  readonly shortfallDate: CalendarDate | null;
  /** The lowest balance from today on, the opening one included. */
  readonly minProjectedBalanceMinor: Minor;
  readonly minProjectedBalanceDate: CalendarDate;
  /** Both ends inclusive. */
  readonly horizon: { readonly from: CalendarDate; readonly to: CalendarDate };
  /** The projection covers only part of the user's money: the UI must say so. */
  readonly isFiltered: boolean;
  /** The latest events were dropped: the UI must say so. */
  readonly truncated: boolean;
  readonly currency: SupportedCurrency;
}

/** What the dashboard's widget shows (M8-F05): the forecast, or why not. */
export type DashboardUpcoming =
  | {
      readonly kind: 'ready';
      readonly result: TimelineResult;
      readonly recordable: RecordableEvents;
      /** The ECB rate date when any amount was converted; else null. */
      readonly convertedAt: string | null;
    }
  | { readonly kind: 'no_accounts' }
  /** Every open account is left out, so nothing of theirs is counted. */
  | { readonly kind: 'all_excluded' }
  /** An amount needs an exchange rate and none is stored. */
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'error' };
