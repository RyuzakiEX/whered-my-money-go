'use server';

// Goal Server Actions (M6-B06).
//
// MAY BE IMPORTED BY: the goals page, its dialogs and the contribution sheet
// (M6-F01..F03).
//
// Each action follows the documented order: the user from the SESSION, then
// the input, then an ownership re-check, then the write
// (docs/architecture/api-and-data-access.md#server-actions). Another user's
// goal or transaction answers `not_found`, exactly like an id that never
// existed, so ids cannot be probed. Every write is also scoped by user_id.
//
// A goal's status follows its contributions in the database
// (goals_sync_achieved, M6-B06's migration): reaching the target makes it
// `achieved`, falling back below makes it `active` again. No action writes
// the status itself.
//
// Writes name every column. Client input is never spread into a row.

import { z } from 'zod';

import { isSupportedCurrency } from '@/lib/core/money/currency';
import type { SupportedCurrency } from '@/lib/core/money/currency';
import type { GoalStatus } from '@/lib/core/types';
import { SessionError, sessionUserId } from '@/lib/server/auth/session';
import {
  revalidateForGoalChange,
  revalidateForGoalContribution,
} from '@/lib/server/cache/revalidate';
import { logger, newRequestId } from '@/lib/server/logger';
import {
  fail,
  ok,
  outcomeUnknown,
  validationError,
  type ActionResult,
} from '@/lib/server/result';
import { createServerSupabaseClient } from '@/lib/server/supabase/server';
import {
  GOAL_MESSAGES,
  contributionCreateSchema,
  goalCreateSchema,
  goalIdSchema,
  goalStatusSchema,
  goalUpdateSchema,
} from '@/lib/validation/goals';

type ServerClient = Awaited<ReturnType<typeof createServerSupabaseClient>>;
type GoalAction =
  'createGoal' | 'updateGoal' | 'deleteGoal' | 'addContribution';

/** What every goal action returns: the goal it acted on. */
export interface GoalRef {
  id: string;
}

/** What adding a contribution returns, so the sheet can celebrate a reached goal. */
export interface ContributionResult {
  id: string;
  goalId: string;
  /**
   * The goal's status after the contribution: `achieved` when it reached the
   * target. Null when it could not be read back — the contribution is saved
   * either way.
   */
  goalStatus: GoalStatus | null;
}

/** A step either produces its value or the envelope to return instead. */
type Step<T> = { value: T } | { failure: ActionResult<never> };

const GOAL_NOT_FOUND = fail({ kind: 'not_found', entity: 'goal' });
const TRANSACTION_NOT_FOUND = fail({
  kind: 'not_found',
  entity: 'transaction',
});

interface Context {
  supabase: ServerClient;
  requestId: string;
  action: GoalAction;
  userId: string;
}

/**
 * Logs an infrastructure failure and answers with a correlation id only.
 * Never the driver's message, and never an amount beside the user id
 * (docs/architecture/observability.md).
 */
function unexpected(
  ctx: Pick<Context, 'requestId' | 'action'> & { userId?: string },
  event: string,
  errorCode: string,
): ActionResult<never> {
  logger.error(event, {
    requestId: ctx.requestId,
    ...(ctx.userId ? { userId: ctx.userId } : {}),
    action: ctx.action,
    outcome: 'failure',
    errorCode,
  });
  return fail({ kind: 'unexpected', correlationId: ctx.requestId });
}

/**
 * A contribution whose answer was lost, or could not be read. It may well be
 * saved, so the caller must hear that and not "try again".
 */
function unconfirmed(ctx: Context, errorCode: string): ActionResult<never> {
  revalidateForGoalContribution(ctx.userId);
  logger.error('goal.contribution_write_unconfirmed', {
    requestId: ctx.requestId,
    userId: ctx.userId,
    action: ctx.action,
    outcome: 'failure',
    errorCode,
  });
  return fail({ kind: 'unconfirmed' });
}

async function start(action: GoalAction): Promise<Step<Context>> {
  const base = {
    supabase: await createServerSupabaseClient(),
    requestId: newRequestId(),
    action,
  };
  let userId: string | null;
  try {
    userId = await sessionUserId(base.supabase);
  } catch (error) {
    if (!(error instanceof SessionError)) throw error;
    return { failure: unexpected(base, 'goal.auth_failed', error.code) };
  }
  if (!userId) return { failure: fail({ kind: 'unauthenticated' }) };
  return { value: { ...base, userId } };
}

function succeeded<T>(
  ctx: Context,
  event: string,
  data: T,
  revalidate: (userId: string) => void,
): ActionResult<T> {
  revalidate(ctx.userId);
  logger.info(event, {
    requestId: ctx.requestId,
    userId: ctx.userId,
    action: ctx.action,
    outcome: 'success',
  });
  return ok(data);
}

const fieldError = (field: string, message: string) =>
  fail({ kind: 'validation', fields: { [field]: [message] } });

/** A new goal takes the profile's currency, never the client's. */
async function profileCurrency(ctx: Context): Promise<Step<SupportedCurrency>> {
  const { data, error } = await ctx.supabase
    .from('profiles')
    .select('currency')
    .eq('id', ctx.userId)
    .maybeSingle();
  if (error || !data || !isSupportedCurrency(data.currency)) {
    return {
      failure: unexpected(
        ctx,
        'goal.profile_unreadable',
        error?.code ?? 'no_profile',
      ),
    };
  }
  return { value: data.currency };
}

/**
 * The ownership re-check: the goal as this user can see it. A missing goal
 * and another user's answer the same `not_found`.
 */
async function ownedGoal(
  ctx: Context,
  id: string,
): Promise<Step<{ currency: SupportedCurrency; accountId: string | null }>> {
  const { data, error } = await ctx.supabase
    .from('goals')
    .select('currency, account_id')
    .eq('id', id)
    .eq('user_id', ctx.userId)
    .maybeSingle();
  if (error) {
    return { failure: unexpected(ctx, 'goal.read_failed', error.code) };
  }
  if (!data) return { failure: GOAL_NOT_FOUND };
  // The column's check allows only supported currencies.
  if (!isSupportedCurrency(data.currency)) return { failure: GOAL_NOT_FOUND };
  return { value: { currency: data.currency, accountId: data.account_id } };
}

// A unique index's name is in a 23505's message.
const isTransactionTaken = (error: { code: string; message: string }) =>
  error.code === '23505' &&
  error.message.includes('goal_contributions_transaction_unique');

const isDuplicate = (error: { code: string; message: string }) =>
  error.code === '23505' && error.message.includes('goals_unique_name');

export async function createGoal(
  input: unknown,
): Promise<ActionResult<GoalRef>> {
  const started = await start('createGoal');
  if ('failure' in started) return started.failure;
  const ctx = started.value;

  const currency = await profileCurrency(ctx);
  if ('failure' in currency) return currency.failure;

  const parsed = goalCreateSchema(currency.value).safeParse(input);
  if (!parsed.success) return validationError(parsed.error);
  const { name, targetAmountMinor, targetDate, displayOrder } = parsed.data;

  const { data, error } = await ctx.supabase
    .from('goals')
    .insert({
      user_id: ctx.userId,
      name,
      target_amount_minor: targetAmountMinor,
      currency: currency.value,
      target_date: targetDate,
      display_order: displayOrder,
    })
    .select('id')
    .single();
  if (error) {
    if (isDuplicate(error)) return fieldError('name', GOAL_MESSAGES.duplicate);
    return unexpected(ctx, 'goal.write_failed', error.code);
  }
  return succeeded(
    ctx,
    'goal.created',
    { id: data.id },
    revalidateForGoalChange,
  );
}

/**
 * Changes the name, target, date or order. The amount is parsed in the goal's
 * own currency, which may differ from the profile's if that changed after the
 * goal was set. Raising the target above the saved amount reopens an achieved
 * goal; lowering it to the saved amount achieves an active one (the trigger).
 */
export async function updateGoal(
  input: unknown,
): Promise<ActionResult<GoalRef>> {
  const started = await start('updateGoal');
  if ('failure' in started) return started.failure;
  const ctx = started.value;

  const target = goalIdSchema.safeParse({
    id: (input as { id?: unknown } | null)?.id,
  });
  if (!target.success) return validationError(target.error);

  const owned = await ownedGoal(ctx, target.data.id);
  if ('failure' in owned) return owned.failure;

  const parsed = goalUpdateSchema(owned.value.currency).safeParse(input);
  if (!parsed.success) return validationError(parsed.error);
  const { id, name, targetAmountMinor, targetDate, displayOrder } = parsed.data;

  const { data, error } = await ctx.supabase
    .from('goals')
    .update({
      name,
      target_amount_minor: targetAmountMinor,
      target_date: targetDate,
      display_order: displayOrder,
    })
    .eq('id', id)
    .eq('user_id', ctx.userId)
    .select('id');
  if (error) {
    if (isDuplicate(error)) return fieldError('name', GOAL_MESSAGES.duplicate);
    return unexpected(ctx, 'goal.write_failed', error.code);
  }
  // Deleted between the re-check and the write.
  if (data.length !== 1) return GOAL_NOT_FOUND;
  return succeeded(ctx, 'goal.updated', { id }, revalidateForGoalChange);
}

/**
 * Deletes a goal and, by the foreign key's cascade, its contributions. Linked
 * transactions are untouched: they are real money movements. The page shows
 * the contribution count before confirming (GoalListItem.contributionCount).
 */
export async function deleteGoal(
  input: unknown,
): Promise<ActionResult<GoalRef>> {
  const started = await start('deleteGoal');
  if ('failure' in started) return started.failure;
  const ctx = started.value;

  const parsed = goalIdSchema.safeParse(input);
  if (!parsed.success) return validationError(parsed.error);
  const { id } = parsed.data;

  const owned = await ownedGoal(ctx, id);
  if ('failure' in owned) return owned.failure;

  // Scoped by user_id as well as RLS: another user's id deletes nothing.
  const { data, error } = await ctx.supabase
    .from('goals')
    .delete()
    .eq('id', id)
    .eq('user_id', ctx.userId)
    .select('id');
  if (error) return unexpected(ctx, 'goal.write_failed', error.code);
  if (data.length !== 1) return GOAL_NOT_FOUND;
  return succeeded(ctx, 'goal.deleted', { id }, revalidateForGoalChange);
}

/**
 * Adds a contribution in the goal's currency. Three shapes:
 * - on its own: the user set money aside somewhere we don't track;
 * - linked to one of the user's own transactions (re-verified here even though
 *   the cross-table policy also refuses another user's), in the goal's
 *   currency, and not already backing a contribution;
 * - with `accountId` (M6-F03): the money moved from that account into
 *   `toAccountId`, or the goal's own account — recorded as a transfer, written
 *   with the contribution in one database call.
 */
export async function addContribution(
  input: unknown,
): Promise<ActionResult<ContributionResult>> {
  const started = await start('addContribution');
  if ('failure' in started) return started.failure;
  const ctx = started.value;

  // The goal first: its currency decides how the amount parses.
  const target = z
    .uuid()
    .safeParse((input as { goalId?: unknown } | null)?.goalId);
  if (!target.success) {
    return fieldError('goalId', GOAL_MESSAGES.goalRequired);
  }

  const owned = await ownedGoal(ctx, target.data);
  if ('failure' in owned) return owned.failure;
  const { currency } = owned.value;

  const parsed = contributionCreateSchema(currency).safeParse(input);
  if (!parsed.success) return validationError(parsed.error);
  const { goalId, amountMinor, occurredOn, note, accountId, transactionId } =
    parsed.data;

  if (accountId !== null) {
    const toAccountId = parsed.data.toAccountId ?? owned.value.accountId;
    if (toAccountId === null) {
      return fieldError('toAccountId', GOAL_MESSAGES.toAccountRequired);
    }
    if (toAccountId === accountId) {
      return fieldError('toAccountId', GOAL_MESSAGES.sameAccount);
    }
    return contributeWithTransfer(ctx, {
      goalId,
      currency,
      amountMinor,
      occurredOn,
      note,
      fromAccountId: accountId,
      toAccountId,
    });
  }

  if (transactionId !== null) {
    const { data, error } = await ctx.supabase
      .from('transactions')
      .select('currency')
      .eq('id', transactionId)
      .eq('user_id', ctx.userId)
      .maybeSingle();
    if (error)
      return unexpected(ctx, 'goal.transaction_read_failed', error.code);
    if (!data) return TRANSACTION_NOT_FOUND;
    // The contribution counts in the goal's currency: a linked movement in
    // another one would make the goal's progress disagree with the ledger.
    if (data.currency !== currency) {
      return fieldError(
        'transactionId',
        GOAL_MESSAGES.transactionCurrency(currency),
      );
    }
  }

  const { data, error, status } = await ctx.supabase
    .from('goal_contributions')
    .insert({
      user_id: ctx.userId,
      goal_id: goalId,
      amount_minor: amountMinor,
      currency,
      occurred_on: occurredOn,
      note,
      transaction_id: transactionId,
    })
    .select('id')
    .single();
  if (error) {
    if (isTransactionTaken(error)) {
      return fieldError('transactionId', GOAL_MESSAGES.transactionTaken);
    }
    // The goal or transaction vanished between the re-check and the write.
    if (error.code === '42501' || error.code === '23503') {
      const still = await ownedGoal(ctx, goalId);
      if ('failure' in still) return still.failure;
      if (transactionId !== null) return TRANSACTION_NOT_FOUND;
    }
    if (outcomeUnknown(error, status)) return unconfirmed(ctx, error.code);
    return unexpected(ctx, 'goal.contribution_write_failed', error.code);
  }
  return contributed(ctx, data.id, goalId);
}

/**
 * Reads the goal's status after a contribution and answers ok. Read after the
 * write, not embedded in it: PostgREST's insert-and-select is one statement,
 * whose read does not see the achieved trigger's update. The contribution is
 * already saved, so a failed read still answers ok — with the status unknown —
 * rather than inviting a retry that would count the money twice.
 */
async function contributed(
  ctx: Context,
  id: string,
  goalId: string,
): Promise<ActionResult<ContributionResult>> {
  const after = await ctx.supabase
    .from('goals')
    .select('status')
    .eq('id', goalId)
    .eq('user_id', ctx.userId)
    .maybeSingle();
  const status = goalStatusSchema.safeParse(after.data?.status);
  if (after.error || !status.success) {
    logger.warn('goal.status_unreadable', {
      requestId: ctx.requestId,
      userId: ctx.userId,
      action: ctx.action,
      errorCode: after.error?.code ?? 'bad_shape',
    });
  }
  return succeeded(
    ctx,
    'goal.contribution_added',
    { id, goalId, goalStatus: status.success ? status.data : null },
    revalidateForGoalContribution,
  );
}

interface TransferContribution {
  goalId: string;
  currency: SupportedCurrency;
  amountMinor: number;
  occurredOn: string;
  note: string | null;
  fromAccountId: string;
  toAccountId: string;
}

/**
 * The accounts a transfer contribution names, re-checked with field errors
 * the sheet can show: each is the user's (another user's reads as missing),
 * active, and in the goal's currency. The database function re-checks the
 * same, since it is callable directly.
 */
async function checkTransferAccounts(
  ctx: Context,
  t: TransferContribution,
): Promise<ActionResult<never> | null> {
  const { data, error } = await ctx.supabase
    .from('accounts')
    .select('id, currency, archived_at')
    .in('id', [t.fromAccountId, t.toAccountId])
    .eq('user_id', ctx.userId);
  if (error) return unexpected(ctx, 'goal.account_read_failed', error.code);
  for (const [field, id] of [
    ['accountId', t.fromAccountId],
    ['toAccountId', t.toAccountId],
  ] as const) {
    const account = data.find((row) => row.id === id);
    if (!account) return fieldError(field, GOAL_MESSAGES.accountInvalid);
    if (account.archived_at !== null) {
      return fieldError(field, GOAL_MESSAGES.accountArchived);
    }
    if (account.currency !== t.currency) {
      return fieldError(field, GOAL_MESSAGES.accountCurrency(t.currency));
    }
  }
  return null;
}

/**
 * A contribution that moved real money (M6-F03): a transfer between two of
 * the user's accounts and the contribution linked to its out leg, written in
 * one database call so neither can exist without the other.
 */
async function contributeWithTransfer(
  ctx: Context,
  t: TransferContribution,
): Promise<ActionResult<ContributionResult>> {
  const refused = await checkTransferAccounts(ctx, t);
  if (refused) return refused;

  const { data, error, status } = await ctx.supabase.rpc(
    'add_goal_contribution_with_transfer',
    {
      p_goal_id: t.goalId,
      p_from_account_id: t.fromAccountId,
      p_to_account_id: t.toAccountId,
      p_amount_minor: t.amountMinor,
      p_occurred_on: t.occurredOn,
      ...(t.note === null ? {} : { p_note: t.note }),
    },
  );
  if (error) {
    // Something changed between the re-checks and the call (P0002: a goal or
    // account gone; 23514: one archived): the re-checks name it.
    if (error.code === 'P0002' || error.code === '23514') {
      const goal = await ownedGoal(ctx, t.goalId);
      if ('failure' in goal) return goal.failure;
      const explained = await checkTransferAccounts(ctx, t);
      if (explained) return explained;
    }
    if (outcomeUnknown(error, status)) return unconfirmed(ctx, error.code);
    return unexpected(ctx, 'goal.contribution_write_failed', error.code);
  }
  const written = transferContributionSchema.safeParse(data);
  if (!written.success) {
    // Unreachable while the function returns what it wrote. If it did not,
    // the ids are unknown, and the caller must not be told it succeeded
    // (createTransfer's rule). It is logged, so the row can be found.
    return unconfirmed(ctx, 'shape');
  }
  return contributed(ctx, written.data.contribution_id, t.goalId);
}

/** What add_goal_contribution_with_transfer returns. */
const transferContributionSchema = z.object({
  contribution_id: z.uuid(),
  transfer_group_id: z.uuid(),
  out_id: z.uuid(),
  in_id: z.uuid(),
});
