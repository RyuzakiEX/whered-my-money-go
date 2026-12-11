/**
 * Budget input schemas (M5-B03): the contract between the budget dialog
 * (M5-F02) and the budget actions (M5-B05, M5-B06).
 *
 * Strict, so a submitted `user_id` is an error: ownership comes from the
 * session, never from input. There is no `currency` field either: a budget
 * takes the user's profile currency, chosen by the action, and each schema is
 * built for that currency because the amount is parsed in it. There is no
 * `period` field: the MVP's only period is `monthly`, the database default.
 *
 * Mirrors the database checks on `public.budgets`, which stay as the
 * backstop; these produce the field errors a user actually sees. Whether the
 * category is the user's and is an expense category needs the row, so the
 * action checks that (M5-B05).
 */

import { z } from 'zod';

import type { SupportedCurrency } from '@/lib/core/money/currency';
import { BUDGET_PERIODS, type BudgetPeriod } from '@/lib/core/types';
import type { Database } from '@/types/database';

import { isCalendarDateInRange } from '@/lib/validation/calendar-date';
import { AMOUNT_MESSAGES, parsePositiveAmount } from '@/lib/validation/money';
import type { SameSet } from '@/lib/validation/same-set';

/**
 * `BUDGET_PERIODS`, typed so this file stops compiling when the domain union
 * and the generated database enum differ in either direction.
 */
const budgetPeriods: SameSet<
  BudgetPeriod,
  Database['public']['Enums']['budget_period']
> extends true
  ? typeof BUDGET_PERIODS
  : never = BUDGET_PERIODS;

export const BUDGET_MESSAGES = {
  categoryRequired: 'Pick a category to budget.',
  idInvalid: "We couldn't find that budget.",
  periodInvalid: 'Pick a month between 2000 and 2099.',
  periodNotMonthStart: 'Budgets run by calendar month. Pick the 1st.',
  // Server-side checks (M5-B05): they need the category or budget row.
  duplicate:
    'You already have a budget for this category this month. Edit that one instead.',
  categoryNotExpense:
    'That category is for income. Budgets are for spending, so pick a spending category.',
  categoryArchived: 'That category is archived. Pick another one.',
  // The writable window (M5-B06), decided in the user's timezone.
  periodClosed:
    "That month is over, so it can't take new budgets. Pick this month or next.",
  periodTooFar: 'You can plan one month ahead. Pick this month or next.',
  periodClosedForChanges:
    "That month is over, so its budgets can't change. They stay as a record of what you planned.",
  copySamePeriod: 'Pick a different month to copy from.',
} as const;

/** A budget row's period, for the budget mapper (M5-B05) rather than for input. */
export const budgetPeriodSchema = z.enum(budgetPeriods);

/**
 * True for `YYYY-MM-01`, a real date in range. Mirrors the database check
 * `budgets_period_start_is_month_start`.
 */
export function isMonthStart(text: string): boolean {
  return isCalendarDateInRange(text) && text.endsWith('-01');
}

const budgetId = z.uuid({ error: BUDGET_MESSAGES.idInvalid });
const categoryId = z.uuid({ error: BUDGET_MESSAGES.categoryRequired });

/**
 * A real date first, then the 1st of its month: `2026-12-02` is told to pick
 * the 1st, while `2026-02-30` is told only that it is not a date — the first
 * check aborts, so the field never shows two messages that contradict.
 */
const periodStart = z
  .string({ error: BUDGET_MESSAGES.periodInvalid })
  .refine(isCalendarDateInRange, {
    error: BUDGET_MESSAGES.periodInvalid,
    abort: true,
  })
  .refine(isMonthStart, { error: BUDGET_MESSAGES.periodNotMonthStart });

/**
 * Decimal text as typed, parsed once into positive integer minor units by the
 * shared parser (M3-B05). Zero and negatives are refused with a message the
 * dialog shows against the field.
 */
function amountMinor(currency: SupportedCurrency) {
  return z.string({ error: AMOUNT_MESSAGES.empty }).transform((text, ctx) => {
    const parsed = parsePositiveAmount(text, currency);
    if (!parsed.ok) {
      ctx.issues.push({ code: 'custom', message: parsed.message, input: text });
      return z.NEVER;
    }
    return parsed.minor;
  });
}

/**
 * Renames the parsed amount so the output carries the `Minor` suffix — the
 * review signal that the number is integer minor units (money-and-rounding.md).
 * Errors keep the form field's name, `amount`.
 */
function withMinorAmount<T extends { amount: number }>({
  amount,
  ...rest
}: T): Omit<T, 'amount'> & { amountMinor: number } {
  return { ...rest, amountMinor: amount };
}

export function budgetCreateSchema(currency: SupportedCurrency) {
  return z
    .strictObject({
      categoryId,
      amount: amountMinor(currency),
      periodStart,
    })
    .transform(withMinorAmount);
}

/**
 * Changes the limit or the category. Not the month: a budget for another
 * month is another budget, created there (or copied, M5-B06).
 */
export function budgetUpdateSchema(currency: SupportedCurrency) {
  return z
    .strictObject({ id: budgetId, categoryId, amount: amountMinor(currency) })
    .transform(withMinorAmount);
}

/**
 * Copy one period's budgets into another (M5-B06). The window — the target
 * must be this month or next — needs the user's today, so the action checks
 * it; this checks what the input alone can say.
 */
export const budgetCopySchema = z
  .strictObject({ fromPeriodStart: periodStart, toPeriodStart: periodStart })
  .refine((value) => value.fromPeriodStart !== value.toPeriodStart, {
    error: BUDGET_MESSAGES.copySamePeriod,
    path: ['fromPeriodStart'],
  });

/** Delete names a budget and nothing else. */
export const budgetIdSchema = z.strictObject({ id: budgetId });

export type BudgetCreateInput = z.input<ReturnType<typeof budgetCreateSchema>>;
export type BudgetCreate = z.output<ReturnType<typeof budgetCreateSchema>>;
export type BudgetUpdateInput = z.input<ReturnType<typeof budgetUpdateSchema>>;
export type BudgetUpdate = z.output<ReturnType<typeof budgetUpdateSchema>>;
export type BudgetIdInput = z.input<typeof budgetIdSchema>;
export type BudgetCopyInput = z.input<typeof budgetCopySchema>;
