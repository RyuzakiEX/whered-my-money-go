/**
 * Recurring transaction input schemas (M8-B05): the contract between the rule
 * form (M8-F04) and the recurring actions (M8-B07).
 *
 * Strict, so a submitted `user_id` is an error, and so is a `nextOn`: it is
 * computed from the rule, never typed. Pausing is its own action, so there is
 * no `isActive` either.
 *
 * The amount, currency, account, category and description are a transaction's
 * own fields: a payment recorded from a rule must pass the same checks. As
 * there, the action re-reads the account and refuses a currency that is not
 * the account's.
 *
 * Mirrors the database checks on `public.recurring_transactions`, which stay
 * as the backstop.
 */

import { z } from 'zod';

import { toCalendarDate } from '@/lib/core/dates/calendar-date';
import { FREQUENCIES, type Frequency } from '@/lib/core/recurrence';
import type { Database } from '@/types/database';

import {
  calendarDate,
  isCalendarDateInRange,
} from '@/lib/validation/calendar-date';
import type { SameSet } from '@/lib/validation/same-set';
import {
  incomeOrExpenseFields,
  movementFields,
  readyToRefine,
  withAmountMinor,
} from '@/lib/validation/transactions';

/**
 * `FREQUENCIES`, typed so this file stops compiling when the domain union and
 * the generated database enum differ in either direction.
 */
const frequencies: SameSet<
  Frequency,
  Database['public']['Enums']['recurrence_frequency']
> extends true
  ? typeof FREQUENCIES
  : never = FREQUENCIES;

export const RECURRING_MESSAGES = {
  frequencyUnknown: 'Pick how often it repeats.',
  startInvalid: 'Enter a real start date between 2000 and 2099.',
  endInvalid:
    'Enter a real end date between 2000 and 2099, or leave it empty if it keeps going.',
  endBeforeStart: "The end date can't be before the start date.",
  idInvalid: "We couldn't find that recurring transaction.",
  // Server-side checks (M8-B07): they need the account's or a payment's row.
  accountArchived:
    'That account is archived. Restore it, or pick another account for this recurring transaction.',
  paidScheduleLocked:
    "You've already recorded a payment for this, so its type, start date and frequency can't change. Give it an end date and start a new one instead.",
  limitReached:
    "That's as many recurring transactions as you can have. Delete one you no longer need to add another.",
  // Recording a payment (M8-B09).
  occurrenceUnknown: "That isn't one of this recurring transaction's dates.",
  alreadyRecorded: (amount: string, date: string) =>
    `You already recorded ${amount} for this one on ${date}. Record another payment for it?`,
  changedMeanwhile:
    'This recurring transaction changed while you were saving, so nothing was recorded. Check its dates and try again.',
  // The delete confirmation (M8-F04).
  deleteKeepsPayments:
    'Transactions you already recorded stay. Only future ones stop showing up.',
} as const;

/** How often a rule repeats, for the form and for the row mapper. */
export const frequencySchema = z.enum(frequencies, {
  error: RECURRING_MESSAGES.frequencyUnknown,
});

const recurringId = z.uuid({ error: RECURRING_MESSAGES.idInvalid });

const { amount, currency, description } = movementFields;

const recurringFields = {
  ...incomeOrExpenseFields,
  amount,
  currency,
  description,
  frequency: frequencySchema,
  /** The anchor, so "the 31st" is a start on a 31st. May be in the past. */
  startOn: z
    .string({ error: RECURRING_MESSAGES.startInvalid })
    .refine(isCalendarDateInRange, {
      error: RECURRING_MESSAGES.startInvalid,
      abort: true,
    })
    .transform((date) => toCalendarDate(date)),
  /** Optional, inclusive. Blank, null or missing is a rule with no end. */
  endOn: z
    .string({ error: RECURRING_MESSAGES.endInvalid })
    .nullish()
    .transform((text) => (text?.trim() ? text.trim() : null))
    .refine((date) => date === null || isCalendarDateInRange(date), {
      error: RECURRING_MESSAGES.endInvalid,
      abort: true,
    })
    .transform((date) => (date === null ? null : toCalendarDate(date))),
};

interface Span {
  readonly startOn: string;
  readonly endOn: string | null;
}

// `YYYY-MM-DD` strings order as the dates they name. Equal is one occurrence.
const endsAfterStart = ({ startOn, endOn }: Span) =>
  endOn === null || endOn >= startOn;

const endBeforeStart = {
  error: RECURRING_MESSAGES.endBeforeStart,
  path: ['endOn'],
  // Runs even when other fields failed, so every error shows at once.
  when: (payload: Parameters<typeof readyToRefine>[0]) =>
    readyToRefine(payload, ['startOn', 'endOn']),
};

export const createRecurringSchema = withAmountMinor(
  z.strictObject(recurringFields).refine(endsAfterStart, endBeforeStart),
);

/** An edit replaces every field, so none can be left out by accident. */
export const updateRecurringSchema = withAmountMinor(
  z
    .strictObject({ id: recurringId, ...recurringFields })
    .refine(endsAfterStart, endBeforeStart),
);

/** Pause, resume and delete name a rule and nothing else. */
export const recurringIdSchema = z.strictObject({ id: recurringId });

/**
 * A payment against one of a rule's occurrences (M8-B09). Its type and
 * category are the rule's, so a submitted one is an error.
 */
export const recordPaymentSchema = withAmountMinor(
  z.strictObject({
    ruleId: recurringId,
    /** The occurrence it settles; `occurredOn` is the day the money moved. */
    occurrenceOn: calendarDate(RECURRING_MESSAGES.occurrenceUnknown).transform(
      (date) => toCalendarDate(date),
    ),
    accountId: incomeOrExpenseFields.accountId,
    ...movementFields,
    /** Set once the user has been shown the earlier payment. */
    confirmDuplicate: z.boolean().default(false),
  }),
);

export type CreateRecurringInput = z.input<typeof createRecurringSchema>;
export type CreateRecurring = z.output<typeof createRecurringSchema>;
export type UpdateRecurringInput = z.input<typeof updateRecurringSchema>;
export type UpdateRecurring = z.output<typeof updateRecurringSchema>;
export type RecurringIdInput = z.input<typeof recurringIdSchema>;
export type RecordPaymentInput = z.input<typeof recordPaymentSchema>;
