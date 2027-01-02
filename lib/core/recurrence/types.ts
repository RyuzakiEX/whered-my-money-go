import type { CalendarDate } from '../dates/calendar-date';
import type { SupportedCurrency } from '../money/currency';
import type { Minor } from '../money/parse';

/**
 * Spec §15's five frequencies, a closed list. The database enum
 * `recurrence_frequency` (M8-B04) must match it exactly.
 */
export const FREQUENCIES = [
  'weekly',
  'biweekly',
  'monthly',
  'quarterly',
  'yearly',
] as const;

export type Frequency = (typeof FREQUENCIES)[number];

/** What the calendar math needs of a rule; its amount and label are not here. */
export interface RecurrenceRule {
  readonly id: string;
  readonly frequency: Frequency;
  /** The anchor: every occurrence is computed from it, never from the last. */
  readonly startOn: CalendarDate;
  /** The last date the rule may fire, inclusive. Null is open-ended. */
  readonly endOn: CalendarDate | null;
  readonly isActive: boolean;
}

/** One occurrence the user can record a payment for, as its form starts out. */
export interface RecordableOccurrence {
  readonly ruleId: string;
  /** The occurrence it settles, whatever day the money moves. */
  readonly occurrenceOn: CalendarDate;
  readonly label: string;
  readonly type: 'income' | 'expense';
  readonly accountId: string;
  /** The rule's own amount and currency: what is paid, never converted. */
  readonly amountMinor: Minor;
  readonly currency: SupportedCurrency;
  readonly categoryName: string | null;
  readonly description: string | null;
}

export interface ExpansionResult {
  readonly occurrences: readonly CalendarDate[];
  /** True when MAX_OCCURRENCES_PER_RULE cut the list short. */
  readonly truncated: boolean;
}
