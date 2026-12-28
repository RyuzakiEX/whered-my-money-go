import type { CalendarDate } from '../dates/calendar-date';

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

export interface ExpansionResult {
  readonly occurrences: readonly CalendarDate[];
  /** True when MAX_OCCURRENCES_PER_RULE cut the list short. */
  readonly truncated: boolean;
}
