// The recurring form's values and what the action receives (M8-F04). No
// directive, deliberately, as in components/goals/goal-values.ts: the form
// (client) and the page's Server Action adapter (server) both use this.

import type { Frequency } from '@/lib/core/recurrence';

/** What the form edits and sends, as typed. The id is bound by the page. */
export interface RecurringFormValues {
  type: 'income' | 'expense';
  /** Decimal text, e.g. `15,000`. */
  amount: string;
  accountId: string;
  /** The account's, which the action checks. */
  currency: string;
  /** Empty for uncategorised. */
  categoryId: string;
  description: string;
  frequency: Frequency;
  /** `YYYY-MM-DD`. */
  startOn: string;
  /** `YYYY-MM-DD`, or empty when it keeps going. */
  endOn: string;
}

export type RecurringSaveResult =
  | { ok: true }
  | { ok: false; fields?: Record<string, string[]>; message?: string };

export type RecurringActionResult =
  { ok: true } | { ok: false; message: string };

export const FREQUENCY_LABEL: Readonly<Record<Frequency, string>> = {
  weekly: 'Every week',
  biweekly: 'Every 2 weeks',
  monthly: 'Every month',
  quarterly: 'Every 3 months',
  yearly: 'Every year',
};

/** It may have saved before the answer was lost: adding it again doubles it. */
export const RECURRING_UNCONFIRMED =
  "We couldn't confirm that went through. Check your list before trying again.";

/** The values as the action's schema takes them, named one by one. */
export function recurringPayload(values: RecurringFormValues) {
  return {
    type: values.type,
    amount: values.amount,
    accountId: values.accountId,
    currency: values.currency,
    categoryId: values.categoryId === '' ? null : values.categoryId,
    description: values.description.trim() === '' ? null : values.description,
    frequency: values.frequency,
    startOn: values.startOn,
    endOn: values.endOn,
  };
}
