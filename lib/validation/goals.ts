/**
 * Goal input schemas (M6-B03): the contract between the goal dialog and
 * contribution sheet (M6-F02, M6-F03) and the goal actions (M6-B06).
 *
 * Strict, so a submitted `user_id` is an error: ownership comes from the
 * session, never from input. So is a saved amount: it is the sum of the
 * contributions, never a field (data-model.md, decision 6). There is no
 * `currency` field: a goal takes the user's profile currency and a
 * contribution its goal's, chosen by the action, and each schema is built for
 * that currency because the amount is parsed in it. There is no `status`
 * field: `achieved` is the system's to set (M6-B06).
 *
 * Mirrors the database checks on `public.goals` and `public.goal_contributions`,
 * which stay as the backstop; these produce the field errors a user actually
 * sees. Whether a goal, account or transaction is the user's needs the row,
 * so the action checks that (M6-B06).
 */

import { z } from 'zod';

import type { SupportedCurrency } from '@/lib/core/money/currency';
import { GOAL_STATUSES, type GoalStatus } from '@/lib/core/types';
import type { Database } from '@/types/database';

import { isCalendarDateInRange } from '@/lib/validation/calendar-date';
import { AMOUNT_MESSAGES, parsePositiveAmount } from '@/lib/validation/money';
import type { SameSet } from '@/lib/validation/same-set';
import { readyToRefine } from '@/lib/validation/transactions';

/**
 * `GOAL_STATUSES`, typed so this file stops compiling when the domain union
 * and the generated database enum differ in either direction.
 */
const goalStatuses: SameSet<
  GoalStatus,
  Database['public']['Enums']['goal_status']
> extends true
  ? typeof GOAL_STATUSES
  : never = GOAL_STATUSES;

export const GOAL_MESSAGES = {
  nameRequired: 'Give your goal a name.',
  nameTooLong: 'Keep the name to 80 characters or fewer.',
  idInvalid: "We couldn't find that goal.",
  targetDateInvalid:
    'Pick a real date between 2000 and 2099, or leave it empty for no deadline.',
  displayOrderInvalid: 'Pick a whole number from 0 to 32767.',
  goalRequired: 'Pick a goal to add to.',
  contributionDateInvalid: 'Pick the date you set the money aside.',
  noteTooLong: 'Keep the note to 200 characters or fewer.',
  accountInvalid: "We couldn't find that account.",
  transactionInvalid: "We couldn't find that transaction.",
  accountOrTransaction:
    'Pick an account to move the money from, or link a transaction — not both.',
  // Server-side checks (M6-B06): they need the goal, account or transaction row.
  duplicate:
    'You already have a goal with this name. Pick another name, or edit that one.',
  // M6-F03: a contribution that moved money between two of the user's accounts.
  fromAccountRequired: 'Pick the account the money came from.',
  toAccountRequired: 'Pick the account the money went into.',
  sameAccount: 'Pick two different accounts: money has to move to count.',
  accountArchived: 'That account is archived. Pick an active one.',
  accountCurrency: (currency: string) =>
    `Pick an account in ${currency}, the goal's currency.`,
  transactionCurrency: (currency: string) =>
    `That transaction isn't in ${currency}, the goal's currency.`,
  transactionTaken:
    'That transaction already counts toward a goal. Each one can back only one contribution.',
} as const;

/** A goal row's status, for the goal mapper (M6-B06) rather than for input. */
export const goalStatusSchema = z.enum(goalStatuses);

const SMALLINT_MAX = 32_767;

const goalId = z.uuid({ error: GOAL_MESSAGES.idInvalid });

const name = z
  .string({ error: GOAL_MESSAGES.nameRequired })
  .trim()
  .min(1, { error: GOAL_MESSAGES.nameRequired })
  .max(80, { error: GOAL_MESSAGES.nameTooLong });

/**
 * Optional: blank, null or missing is a goal with no deadline. A date in the
 * past is accepted — a user may be behind, and the projection says so rather
 * than the form refusing it (M6-B03). The range is the fixed one of
 * calendar-date.ts, so the schema reads no clock.
 */
const targetDate = z
  .string({ error: GOAL_MESSAGES.targetDateInvalid })
  .nullish()
  .transform((text) => {
    const trimmed = text?.trim() ?? '';
    return trimmed === '' ? null : trimmed;
  })
  .refine((date) => date === null || isCalendarDateInRange(date), {
    error: GOAL_MESSAGES.targetDateInvalid,
  });

/** Ordering on the goals page (the backlog's "priority"); a `smallint`. */
const displayOrder = z
  .number({ error: GOAL_MESSAGES.displayOrderInvalid })
  .int({ error: GOAL_MESSAGES.displayOrderInvalid })
  .min(0, { error: GOAL_MESSAGES.displayOrderInvalid })
  .max(SMALLINT_MAX, { error: GOAL_MESSAGES.displayOrderInvalid });

/**
 * Decimal text as typed, parsed once into positive integer minor units by the
 * shared parser (M3-B05). Zero and negatives are refused: a target has to be
 * something, and a withdrawal is not a negative contribution.
 */
function positiveAmount(currency: SupportedCurrency) {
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
 * Renames the parsed target so the output carries the `Minor` suffix — the
 * review signal that the number is integer minor units (money-and-rounding.md).
 * Errors keep the form field's name, `targetAmount`.
 */
function withMinorTarget<T extends { targetAmount: number }>({
  targetAmount,
  ...rest
}: T): Omit<T, 'targetAmount'> & { targetAmountMinor: number } {
  return { ...rest, targetAmountMinor: targetAmount };
}

function goalFields(currency: SupportedCurrency) {
  return { name, targetAmount: positiveAmount(currency), targetDate };
}

/** A new goal. Unset, `displayOrder` is 0, the database default. */
export function goalCreateSchema(currency: SupportedCurrency) {
  return z
    .strictObject({
      ...goalFields(currency),
      displayOrder: displayOrder.optional().transform((order) => order ?? 0),
    })
    .transform(withMinorTarget);
}

/**
 * An edit. `displayOrder` is required, so an edit that leaves it out cannot
 * silently move the goal back to the top.
 */
export function goalUpdateSchema(currency: SupportedCurrency) {
  return z
    .strictObject({ id: goalId, ...goalFields(currency), displayOrder })
    .transform(withMinorTarget);
}

/** Delete names a goal and nothing else; its contributions go with it. */
export const goalIdSchema = z.strictObject({ id: goalId });

/**
 * A contribution, parsed in its goal's currency. With an `accountId` the
 * action also records the money movement from that account (M6-F03); with a
 * `transactionId` it links one already recorded; with neither it is a
 * contribution only. Never both: that would be two movements for one
 * contribution.
 */
export function contributionCreateSchema(currency: SupportedCurrency) {
  return z
    .strictObject({
      goalId: z.uuid({ error: GOAL_MESSAGES.goalRequired }),
      amount: positiveAmount(currency),
      occurredOn: z
        .string({ error: GOAL_MESSAGES.contributionDateInvalid })
        .refine(isCalendarDateInRange, {
          error: GOAL_MESSAGES.contributionDateInvalid,
        }),
      /** Optional. Blank is no note, stored as null. */
      note: z
        .string()
        .trim()
        .max(200, { error: GOAL_MESSAGES.noteTooLong })
        .nullish()
        .transform((text) => (text?.length ? text : null)),
      /** The account the money came from: set, the action records a transfer. */
      accountId: z
        .uuid({ error: GOAL_MESSAGES.accountInvalid })
        .nullish()
        .transform((id) => id ?? null),
      /**
       * The account it went into (M6-F03). Optional with a source: the action
       * falls back to the goal's own account, and asks when there is none.
       */
      toAccountId: z
        .uuid({ error: GOAL_MESSAGES.accountInvalid })
        .nullish()
        .transform((id) => id ?? null),
      transactionId: z
        .uuid({ error: GOAL_MESSAGES.transactionInvalid })
        .nullish()
        .transform((id) => id ?? null),
    })
    .refine(
      (value) => value.accountId === null || value.transactionId === null,
      {
        error: GOAL_MESSAGES.accountOrTransaction,
        path: ['accountId'],
        // Runs even when other fields failed, so every error shows at once.
        when: (payload) =>
          readyToRefine(payload, ['accountId', 'transactionId']),
      },
    )
    .refine((value) => value.toAccountId === null || value.accountId !== null, {
      error: GOAL_MESSAGES.fromAccountRequired,
      path: ['accountId'],
      when: (payload) => readyToRefine(payload, ['accountId', 'toAccountId']),
    })
    .refine(
      (value) =>
        value.toAccountId === null || value.toAccountId !== value.accountId,
      {
        error: GOAL_MESSAGES.sameAccount,
        path: ['toAccountId'],
        when: (payload) => readyToRefine(payload, ['accountId', 'toAccountId']),
      },
    )
    .transform(({ amount, ...rest }) => ({ ...rest, amountMinor: amount }));
}

export type GoalCreateInput = z.input<ReturnType<typeof goalCreateSchema>>;
export type GoalCreate = z.output<ReturnType<typeof goalCreateSchema>>;
export type GoalUpdateInput = z.input<ReturnType<typeof goalUpdateSchema>>;
export type GoalUpdate = z.output<ReturnType<typeof goalUpdateSchema>>;
export type GoalIdInput = z.input<typeof goalIdSchema>;
export type ContributionCreateInput = z.input<
  ReturnType<typeof contributionCreateSchema>
>;
export type ContributionCreate = z.output<
  ReturnType<typeof contributionCreateSchema>
>;
