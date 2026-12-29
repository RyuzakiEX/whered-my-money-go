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

import { FREQUENCIES } from '@/lib/core/recurrence';
import {
  SUPPORTED_CURRENCIES,
  isSupportedCurrency,
} from '@/lib/core/money/currency';
import {
  TRANSACTION_TYPES,
  TRANSFER_DIRECTIONS,
  type TransactionType,
  type TransferDirection,
} from '@/lib/core/types';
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

/**
 * `TRANSFER_DIRECTIONS`, under the same guard: account_balances signs a
 * transfer leg by this enum, so a value on one side only would mis-sign money.
 */
const transferDirections: SameSet<
  TransferDirection,
  Database['public']['Enums']['transfer_direction']
> extends true
  ? typeof TRANSFER_DIRECTIONS
  : never = TRANSFER_DIRECTIONS;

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
  // Server-side checks (M3-B07): they need the account or category row.
  categoryWrongType: (type: 'income' | 'expense') =>
    type === 'income'
      ? 'That category is for spending. Pick an income category.'
      : 'That category is for income. Pick a spending category.',
  categoryArchived: 'That category is archived. Pick another one.',
  currencyMismatch: (currency: string) =>
    `This account records ${currency}. Enter the amount in ${currency}.`,
  accountArchived:
    'That account is archived. Restore it to add or change its transactions.',
  transferLeg:
    'This is one side of a transfer. Delete the transfer and record it again to change it.',
  /** `type` is the refused one (M8-B09). */
  recurringType: (type: 'income' | 'expense') =>
    type === 'income'
      ? 'This pays a recurring expense, so it has to stay an expense.'
      : 'This records recurring income, so it has to stay income.',
  // createTransfer (M3-B09): there is no exchange rate in the MVP.
  transferCurrencyMismatch: (from: string, to: string) =>
    `That account records ${to}, and the money is leaving in ${from}. Transfers need both accounts in the same currency.`,
} as const;

/** Every transaction type, for filters (M3-B06) rather than for writes. */
export const transactionTypeSchema = z.enum(transactionTypes, {
  error: TRANSACTION_MESSAGES.typeUnknown,
});

/** A transfer leg's direction, for the transaction mapper (M3-B06/B07). */
export const transferDirectionSchema = z.enum(transferDirections);

/** What createTransactionSchema accepts: a transfer goes through its own. */
const INCOME_OR_EXPENSE = [
  'income',
  'expense',
] as const satisfies readonly TransactionType[];

const transactionId = z.uuid({ error: TRANSACTION_MESSAGES.idInvalid });

/** The fields every money movement shares. */
export const movementFields = {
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

/** Shared with recurring rules (M8-B05), which are never transfers either. */
export const incomeOrExpenseFields = {
  accountId: z.uuid({ error: TRANSACTION_MESSAGES.accountRequired }),
  type: z.enum(INCOME_OR_EXPENSE, { error: TRANSACTION_MESSAGES.typeUnknown }),
  /** Optional: an uncategorised transaction is allowed. */
  categoryId: z
    .uuid({ error: TRANSACTION_MESSAGES.categoryInvalid })
    .nullish()
    .transform((id) => id ?? null),
};

interface RefinementPayload {
  readonly value: unknown;
  readonly issues: readonly {
    readonly code?: string;
    readonly path?: readonly PropertyKey[] | undefined;
  }[];
}

/**
 * Whether a cross-field refinement may run: the input parsed as an object, and
 * none of `fields` has already failed.
 *
 * Zod 4 runs a refinement that has a custom `when` even after the object
 * itself failed, so `when` must rule that out itself. Otherwise a Server Action
 * called with no body (`undefined`) would throw on `value.currency` — a 500,
 * not a validation error — and a string body would collect invented field
 * errors.
 */
export function readyToRefine(
  payload: RefinementPayload,
  fields: readonly string[],
): boolean {
  const { value, issues } = payload;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  return !issues.some((issue) => {
    const head = issue.path?.[0];
    // An issue with no path is about the whole input — except an unknown key
    // (strictObject), which leaves every declared field parsed: skipping the
    // cross-field checks for it would hide their errors until it is removed.
    if (head === undefined) return issue.code !== 'unrecognized_keys';
    return fields.includes(String(head));
  });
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
export function withAmountMinor<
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
        when: (payload) => readyToRefine(payload, ['amount', 'currency']),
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
 *
 * One `currency` for both legs: there is no exchange rate in the MVP, so the
 * action must refuse a transfer unless BOTH accounts are in this currency.
 * Checking only the source would book the in-leg's minor units in the wrong
 * currency on the destination.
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
    // Case-insensitive: z.uuid() accepts either case, and Postgres reads
    // 'abc…' and 'ABC…' as one uuid — one account.
    .refine(
      (value) =>
        value.fromAccountId.toLowerCase() !== value.toAccountId.toLowerCase(),
      {
        path: ['toAccountId'],
        error: TRANSACTION_MESSAGES.transferSameAccount,
        when: (payload) =>
          readyToRefine(payload, ['fromAccountId', 'toAccountId']),
      },
    ),
);

/**
 * An undo's snapshot. `input` is unknown here because the create action it
 * goes to parses it with its own strict schema.
 */
export const restoreTransactionSchema = z
  .strictObject({
    kind: z.enum(['single', 'transfer']),
    input: z.unknown(),
    goalLinks: z
      .array(
        z.strictObject({
          contributionId: z.uuid(),
          leg: z.enum(['out', 'in']),
        }),
      )
      .max(2)
      .default([]),
    /** The bill it settled (M8-B09). A transfer settles none. */
    recurringLink: z
      .strictObject({
        ruleId: z.uuid(),
        occurrenceOn: calendarDate(TRANSACTION_MESSAGES.dateInvalid),
        /** The rule's schedule then: a new one makes the date another bill. */
        startOn: calendarDate(TRANSACTION_MESSAGES.dateInvalid),
        frequency: z.enum(FREQUENCIES),
      })
      .optional(),
  })
  .refine(
    ({ kind, recurringLink }) =>
      kind === 'single' || recurringLink === undefined,
    { path: ['recurringLink'] },
  );

export type CreateTransactionInput = z.input<typeof createTransactionSchema>;
export type CreateTransaction = z.output<typeof createTransactionSchema>;
export type UpdateTransactionInput = z.input<typeof updateTransactionSchema>;
export type UpdateTransaction = z.output<typeof updateTransactionSchema>;
export type RestoreTransaction = z.output<typeof restoreTransactionSchema>;
export type TransactionIdInput = z.input<typeof transactionIdSchema>;
export type CreateTransferInput = z.input<typeof createTransferSchema>;
export type CreateTransfer = z.output<typeof createTransferSchema>;
