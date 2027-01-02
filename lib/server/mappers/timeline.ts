// timeline_schedule's jsonb -> lib/core's timeline and recurrence inputs
// (M8-B06).
//
// MAY BE IMPORTED BY: lib/server/**.
//
// Parsed, not cast: a shape the code does not expect throws here rather than
// becoming a plausible wrong forecast.

import { z } from 'zod';

import {
  toCalendarDate,
  type CalendarDate,
} from '@/lib/core/dates/calendar-date';
import {
  SUPPORTED_CURRENCIES,
  type SupportedCurrency,
} from '@/lib/core/money/currency';
import type { Minor } from '@/lib/core/money/parse';
import type {
  MaterializedActual,
  RecordableOccurrence,
  RecurrenceRule,
} from '@/lib/core/recurrence';
import type {
  TimelineDirection,
  TimelineInputEvent,
} from '@/lib/core/timeline';
import { minor, scheduledLabel } from '@/lib/server/mappers/safe-to-spend';
import { frequencySchema } from '@/lib/validation/recurring';
import type { Json } from '@/types/database';

const date = z.iso.date().transform((d) => toCalendarDate(d));
const currency = z.enum(SUPPORTED_CURRENCIES);

const timelineSchema = z.object({
  scheduled: z.array(
    z.object({
      id: z.uuid(),
      occurred_on: date,
      amount_minor: minor,
      currency,
      description: z.string().nullable(),
      category_name: z.string().nullable(),
      to_account_name: z.string().nullable(),
      direction: z.enum(['in', 'out']),
      account_id: z.uuid(),
      category_id: z.uuid().nullable(),
      recurring_transaction_id: z.uuid().nullable(),
    }),
  ),
  complete_through: date.nullable(),
  rules: z.array(
    z.object({
      id: z.uuid(),
      account_id: z.uuid(),
      category_id: z.uuid().nullable(),
      type: z.enum(['income', 'expense']),
      amount_minor: minor,
      currency,
      description: z.string().nullable(),
      frequency: frequencySchema,
      start_on: date,
      end_on: date.nullable(),
      category_name: z.string().nullable(),
    }),
  ),
  payments: z.array(
    z.object({
      id: z.uuid(),
      recurring_transaction_id: z.uuid(),
      recurring_occurrence_on: date,
      occurred_on: date,
      amount_minor: minor,
    }),
  ),
});

/** A recurring rule with what each of its occurrences will show. */
export interface TimelineRule extends RecurrenceRule {
  readonly accountId: string;
  readonly categoryId: string | null;
  readonly label: string;
  readonly categoryName: string | null;
  readonly description: string | null;
  readonly direction: TimelineDirection;
  readonly amountMinor: Minor;
  readonly currency: SupportedCurrency;
}

export interface TimelineSchedule {
  readonly scheduled: readonly (TimelineInputEvent & {
    readonly currency: SupportedCurrency;
  })[];
  /** Set when there were too many rows: nothing after this day is complete. */
  readonly completeThrough: CalendarDate | null;
  readonly rules: readonly TimelineRule[];
  readonly payments: readonly MaterializedActual[];
}

/** As scheduledLabel: the user's words, else what it is. */
export function ruleLabel(row: {
  readonly description: string | null;
  readonly category_name: string | null;
  readonly type: 'income' | 'expense';
}): string {
  const description = row.description?.trim();
  if (description) return description;
  return (
    row.category_name ??
    (row.type === 'income' ? 'Recurring income' : 'Recurring expense')
  );
}

/** What recording one of the rule's dates starts from (M8-F06). */
export function toRecordable(
  rule: TimelineRule,
  occurrenceOn: CalendarDate,
): RecordableOccurrence {
  return {
    ruleId: rule.id,
    occurrenceOn,
    label: rule.label,
    type: rule.direction === 'in' ? 'income' : 'expense',
    accountId: rule.accountId,
    amountMinor: rule.amountMinor,
    currency: rule.currency,
    categoryName: rule.categoryName,
    description: rule.description,
  };
}

export function toTimelineSchedule(json: Json): TimelineSchedule {
  const parsed = timelineSchema.parse(json);
  return {
    scheduled: parsed.scheduled.map((row) => ({
      sourceId: row.id,
      sourceKind: 'scheduled',
      date: row.occurred_on,
      label: scheduledLabel(row),
      amountMinor: row.amount_minor,
      direction: row.direction,
      currency: row.currency,
      accountId: row.account_id,
      categoryId: row.category_id,
      recurringTransactionId: row.recurring_transaction_id,
    })),
    completeThrough: parsed.complete_through,
    rules: parsed.rules.map((row) => ({
      id: row.id,
      frequency: row.frequency,
      startOn: row.start_on,
      endOn: row.end_on,
      isActive: true, // the function returns no other
      accountId: row.account_id,
      categoryId: row.category_id,
      label: ruleLabel(row),
      categoryName: row.category_name,
      description: row.description,
      direction: row.type === 'income' ? 'in' : 'out',
      amountMinor: row.amount_minor,
      currency: row.currency,
    })),
    payments: parsed.payments.map((row) => ({
      id: row.id,
      recurringTransactionId: row.recurring_transaction_id,
      occurrenceOn: row.recurring_occurrence_on,
      date: row.occurred_on,
      amountMinor: row.amount_minor,
    })),
  };
}
