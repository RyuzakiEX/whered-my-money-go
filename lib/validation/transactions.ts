/**
 * Transaction input schemas (M3-B05) — the contract between the Add
 * Transaction sheet (M3-F01), edit and delete (M3-F04), and the transaction
 * actions (M3-B07) and createTransfer (M3-B09).
 *
 * Strict, so a submitted `user_id` is an error: ownership comes from the
 * session, never from input.
 *
 * `currency` IS an input here, unlike an account's: the amount is parsed in
 * the currency of the account it is recorded against, which the form knows
 * from the account picker. The action re-reads the account and refuses a
 * mismatch (docs/architecture/api-and-data-access.md#ownership-re-checks), so
 * a tampered currency cannot reach the ledger.
 *
 * Transfers have their own schema. A transfer is two rows written together
 * (M3-B09); a lone `transfer` row from createTransactionSchema would be an
 * orphan leg, so that schema accepts income and expense only.
 *
 * Mirrors the database checks on `public.transactions`, which stay as the
 * backstop; these produce the field errors a user actually sees.
 */

import { z } from 'zod';

import {
  SUPPORTED_CURRENCIES,
  isSupportedCurrency,
} from '@/lib/core/money/currency';
import { TRANSACTION_TYPES, type TransactionType } from '@/lib/core/types';
import { calendarDate } from '@/lib/validation/calendar-date';
import { parsePositiveAmount } from '@/lib/validation/money';
import type { SameSet } from '@/lib/validation/same-set';
import type { Database } from '@/types/database';

/**
 * `TRANSACTION_TYPES`, typed so this file stops compiling when the domain
 * union and the generated database enum differ in either direction.
 */
const transactionTypes: SameSet<
  TransactionType,
  Database['public']['Enums']['transaction_type']
> extends true
  ? typeof TRANSACTION_TYPES
  : never = TRANSACTION_TYPES;

export const TRANSACTION_MESSAGES = {
  accountRequired: 'Pick an account.',
  fromAccountRequired: 'Pick the account the money leaves.',
  toAccountRequired: 'Pick the account the money goes to.',
  transferSameAccount: 'Pick two different accounts.',
  categoryInvalid: "We couldn't find that category.",
  typeUnknown: 'Pick income or expense.',
  currencyUnknown: "That currency isn't supported.",
  dateInvalid: 'Enter a real date between 2000 and 2099.',
  descriptionTooLong: "That note's a bit long. 200 characters max, please.",
  idInvalid: "We couldn't find that transaction.",
} as const;

/** Every transaction type, for filters (M3-B06) rather than for writes. */
export const transactionTypeSchema = z.enum(transactionTypes, {
  error: TRANSACTION_MESSAGES.typeUnknown,
});

/** What createTransactionSchema accepts: a transfer goes through its own. */
const INCOME_OR_EXPENSE = [
  'income',
  'expense',
] as const satisfies readonly TransactionType[];

const transactionId = z.uuid({ error: TRANSACTION_MESSAGES.idInvalid });

/** The fields every money movement shares. */
const movementFields = {
  /** Decimal text as typed; parsed into `amountMinor` below. */
  amount: z.string(),
  currency: z.enum(SUPPORTED_CURRENCIES, {
    error: TRANSACTION_MESSAGES.currencyUnknown,
  }),
  occurredOn: calendarDate(TRANSACTION_MESSAGES.dateInvalid),
  /** Optional. Blank is no description, stored as null. */
  description: z
    .string()
    .trim()
    .max(200, { error: TRANSACTION_MESSAGES.descriptionTooLong })
    .nullish()
    .transform((text) => (text?.length ? text : null)),
};

const incomeOrExpenseFields = {
  accountId: z.uuid({ error: TRANSACTION_MESSAGES.accountRequired }),
  type: z.enum(INCOME_OR_EXPENSE, { error: TRANSACTION_MESSAGES.typeUnknown }),
  /** Optional: an uncategorised transaction is allowed. */
  categoryId: z
    .uuid({ error: TRANSACTION_MESSAGES.categoryInvalid })
    .nullish()
    .transform((id) => id ?? null),
};

/** True when an earlier issue already sits on one of `fields`. */
function hasIssueOn(
  issues: readonly { path?: readonly PropertyKey[] | undefined }[],
  fields: readonly string[],
): boolean {
  return issues.some((issue) => fields.includes(String(issue.path?.[0])));
}

/**
 * Parses `amount` in the object's own `currency` into `amountMinor`.
 *
 * Two steps, so an amount error is reported alongside every other field
 * error rather than only once they are fixed: the refinement runs even when
 * other fields have failed, and checks the amount; the transform (which runs
 * only on fully valid input) does the conversion.
 *
 * `when` keeps the refinement off input whose `amount` or `currency` has
 * already failed — a number where text belongs would otherwise reach the
 * parser, which expects a string, and throw instead of returning a field
 * error.
 */
function withAmountMinor<
  S extends z.ZodType<{ amount: string; currency: string }>,
>(schema: S) {
  return schema
    .superRefine(
      (value, ctx) => {
        if (!isSupportedCurrency(value.currency)) return;
        const parsed = parsePositiveAmount(value.amount, value.currency);
        if (!parsed.ok) {
          ctx.addIssue({
            code: 'custom',
            path: ['amount'],
            message: parsed.message,
            input: value.amount,
          });
        }
      },
      {
        when: (payload) => !hasIssueOn(payload.issues, ['amount', 'currency']),
      },
    )
    .transform(({ amount, ...rest }, ctx) => {
      const parsed = isSupportedCurrency(rest.currency)
        ? parsePositiveAmount(amount, rest.currency)
        : null;
      if (!parsed?.ok) {
        // Unreachable: the refinement above has already refused this input.
        ctx.issues.push({
          code: 'custom',
          path: ['amount'],
          message: parsed?.message ?? TRANSACTION_MESSAGES.currencyUnknown,
          input: amount,
        });
        return z.NEVER;
      }
      return { ...rest, amountMinor: parsed.minor };
    });
}

export const createTransactionSchema = withAmountMinor(
  z.strictObject({ ...incomeOrExpenseFields, ...movementFields }),
);

export const updateTransactionSchema = withAmountMinor(
  z.strictObject({
    id: transactionId,
    ...incomeOrExpenseFields,
    ...movementFields,
  }),
);

/** Delete names a transaction and nothing else. */
export const transactionIdSchema = z.strictObject({ id: transactionId });

/**
 * Both legs of a transfer (M3-B09). There is no category field at all: a
 * transfer is not income or expense, and `strictObject` refuses a
 * `categoryId` outright — the AC's "a transfer has no category_id".
 */
export const createTransferSchema = withAmountMinor(
  z
    .strictObject({
      fromAccountId: z.uuid({
        error: TRANSACTION_MESSAGES.fromAccountRequired,
      }),
      toAccountId: z.uuid({ error: TRANSACTION_MESSAGES.toAccountRequired }),
      ...movementFields,
    })
    .refine((value) => value.fromAccountId !== value.toAccountId, {
      path: ['toAccountId'],
      error: TRANSACTION_MESSAGES.transferSameAccount,
      when: (payload) =>
        !hasIssueOn(payload.issues, ['fromAccountId', 'toAccountId']),
    }),
);

export type CreateTransactionInput = z.input<typeof createTransactionSchema>;
export type CreateTransaction = z.output<typeof createTransactionSchema>;
export type UpdateTransactionInput = z.input<typeof updateTransactionSchema>;
export type UpdateTransaction = z.output<typeof updateTransactionSchema>;
export type TransactionIdInput = z.input<typeof transactionIdSchema>;
export type CreateTransferInput = z.input<typeof createTransferSchema>;
export type CreateTransfer = z.output<typeof createTransferSchema>;
