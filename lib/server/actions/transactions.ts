'use server';

// Transaction Server Actions (M3-B07), and createTransfer (M3-B09).
//
// MAY BE IMPORTED BY: the Add Transaction sheet and the row actions (M3-F01,
// M3-F02, M3-F04).
//
// The documented order (docs/architecture/api-and-data-access.md#server-actions):
// the user from the SESSION, then the input, then the ownership re-checks,
// then the write. The re-checks run even though RLS and the cross-table
// policies also enforce ownership — the three-layer rule
// (docs/security/security-model.md#the-three-layer-rule): RLS answers "may
// this user touch this row", not "does this write make sense" or "what should
// they be told". Another user's account, category, or transaction answers
// `not_found`, exactly like an id that never existed, so ids cannot be probed.
//
// Writes name every column. Client input is never spread into a row, and
// `user_id` comes from the session only: the schemas are strict, so a
// client-supplied `user_id` is refused before anything is read.
//
// Logs carry ids and outcomes, never an amount or description beside the user
// id (docs/architecture/observability.md).

import { randomUUID } from 'node:crypto';

import { SessionError, sessionUserId } from '@/lib/server/auth/session';
import {
  revalidateForGoalContribution,
  revalidateForTransactionChange,
  revalidateForTransferCreation,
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
  TRANSACTION_MESSAGES,
  createTransactionSchema,
  createTransferSchema,
  restoreTransactionSchema,
  transactionIdSchema,
  updateTransactionSchema,
} from '@/lib/validation/transactions';

type ServerClient = Awaited<ReturnType<typeof createServerSupabaseClient>>;
type TransactionAction =
  | 'createTransaction'
  | 'updateTransaction'
  | 'deleteTransaction'
  | 'createTransfer'
  | 'restoreTransaction';

/** What every transaction action returns: the transaction it acted on. */
export interface TransactionRef {
  id: string;
}

/** What createTransfer returns: the pair it wrote. */
export interface TransferRef {
  transferGroupId: string;
  /** The leg on the source account. */
  outId: string;
  /** The leg on the destination account. */
  inId: string;
}

/** A step either produces its value or the envelope to return instead. */
type Step<T> = { value: T } | { failure: ActionResult<never> };

const ACCOUNT_NOT_FOUND = fail({ kind: 'not_found', entity: 'account' });
const CATEGORY_NOT_FOUND = fail({ kind: 'not_found', entity: 'category' });
const TRANSACTION_NOT_FOUND = fail({
  kind: 'not_found',
  entity: 'transaction',
});
const ACCOUNT_ARCHIVED = fail({
  kind: 'conflict',
  reason: 'account_archived',
  message: TRANSACTION_MESSAGES.accountArchived,
});

interface Context {
  supabase: ServerClient;
  requestId: string;
  action: TransactionAction;
  userId: string;
}

/**
 * Logs an infrastructure failure and answers with a correlation id only —
 * never the driver's message, which can quote values from the row.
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
 * A write whose answer was lost, or could not be read. It may well have
 * happened: the caller must hear that, not "nothing was saved".
 */
function unconfirmed(ctx: Context, errorCode: string): ActionResult<never> {
  revalidateForTransactionChange(ctx.userId);
  logger.error('transaction.write_unconfirmed', {
    requestId: ctx.requestId,
    userId: ctx.userId,
    action: ctx.action,
    outcome: 'failure',
    errorCode,
  });
  return fail({ kind: 'unconfirmed' });
}

/** Step 1: the session's user. */
async function start(action: TransactionAction): Promise<Step<Context>> {
  const base = {
    supabase: await createServerSupabaseClient(),
    requestId: newRequestId(),
    action,
  };
  let userId: string | null;
  try {
    userId = await sessionUserId(base.supabase);
  } catch (error) {
    // Auth itself failed: not "signed out", which would send the user to log
    // in again for nothing. Anything else is our bug, and should surface.
    if (!(error instanceof SessionError)) throw error;
    return { failure: unexpected(base, 'transaction.auth_failed', error.code) };
  }
  if (!userId) return { failure: fail({ kind: 'unauthenticated' }) };
  return { value: { ...base, userId } };
}

/** The account as this user can see it; another user's is `not_found`. */
async function ownedAccount(
  ctx: Context,
  id: string,
): Promise<Step<{ currency: string; archived_at: string | null }>> {
  const { data, error } = await ctx.supabase
    .from('accounts')
    .select('currency, archived_at')
    .eq('id', id)
    .eq('user_id', ctx.userId)
    .maybeSingle();
  if (error) {
    return {
      failure: unexpected(ctx, 'transaction.account_read_failed', error.code),
    };
  }
  return data ? { value: data } : { failure: ACCOUNT_NOT_FOUND };
}

/** The category as this user can see it; another user's is `not_found`. */
async function ownedCategory(
  ctx: Context,
  id: string,
): Promise<Step<{ type: string; archived_at: string | null }>> {
  const { data, error } = await ctx.supabase
    .from('categories')
    .select('type, archived_at')
    .eq('id', id)
    .eq('user_id', ctx.userId)
    .maybeSingle();
  if (error) {
    return {
      failure: unexpected(ctx, 'transaction.category_read_failed', error.code),
    };
  }
  return data ? { value: data } : { failure: CATEGORY_NOT_FOUND };
}

const fieldError = (field: string, message: string) =>
  fail({ kind: 'validation', fields: { [field]: [message] } });

interface Placement {
  accountId: string;
  categoryId: string | null;
  type: 'income' | 'expense';
  currency: string;
}

/**
 * The re-checks a new placement must pass: the account is the user's, active,
 * and in the amount's currency; the category, if any, is the user's and of
 * the transaction's type, and — unless the row already had it — not archived.
 * An archived category stays on the transactions that already use it.
 */
async function checkPlacement(
  ctx: Context,
  next: Placement,
  keptCategoryId: string | null = null,
): Promise<ActionResult<never> | null> {
  const account = await ownedAccount(ctx, next.accountId);
  if ('failure' in account) return account.failure;
  if (account.value.archived_at !== null) return ACCOUNT_ARCHIVED;
  if (account.value.currency !== next.currency) {
    return fieldError(
      'currency',
      TRANSACTION_MESSAGES.currencyMismatch(account.value.currency),
    );
  }

  if (next.categoryId === null) return null;
  const category = await ownedCategory(ctx, next.categoryId);
  if ('failure' in category) return category.failure;
  if (category.value.type !== next.type) {
    return fieldError(
      'categoryId',
      TRANSACTION_MESSAGES.categoryWrongType(next.type),
    );
  }
  // Case-insensitive: z.uuid() accepts either case, and Postgres returns the
  // stored id in lowercase — the same category either way.
  if (
    category.value.archived_at !== null &&
    next.categoryId.toLowerCase() !== keptCategoryId?.toLowerCase()
  ) {
    return fieldError('categoryId', TRANSACTION_MESSAGES.categoryArchived);
  }
  return null;
}

/**
 * A write the database refused after the re-checks passed: something changed
 * in between.
 *
 * A reference that vanished arrives as 42501, not 23503: the cross-table
 * insert/update policies check that the account and category exist BEFORE
 * any foreign key fires (rls-policies.md#cross-table-ownership). The error
 * cannot say which one, so the re-checks run again and name it. A category
 * whose type changed trips transactions_category_type_matches, identified by
 * the trigger's message — the constraint name is a separate field PostgREST
 * does not return. Anything else, or a refusal the re-checks cannot explain,
 * is `unexpected`: the driver's message never reaches the caller.
 */
async function writeFailure(
  ctx: Context,
  error: { code: string; message: string },
  status: number,
  next: Placement,
  keptCategoryId: string | null = null,
): Promise<ActionResult<never>> {
  if (outcomeUnknown(error, status)) return unconfirmed(ctx, error.code);
  if (error.code === '42501' || error.code === '23503') {
    const explained = await checkPlacement(ctx, next, keptCategoryId);
    if (explained) return explained;
  }
  if (
    error.code === '23514' &&
    error.message.includes('does not match category type')
  ) {
    return fieldError(
      'categoryId',
      TRANSACTION_MESSAGES.categoryWrongType(next.type),
    );
  }
  return unexpected(ctx, 'transaction.write_failed', error.code);
}

function succeeded(ctx: Context, event: string, id: string) {
  revalidateForTransactionChange(ctx.userId);
  logger.info(event, {
    requestId: ctx.requestId,
    userId: ctx.userId,
    action: ctx.action,
    outcome: 'success',
  });
  return ok({ id });
}

export async function createTransaction(
  input: unknown,
): Promise<ActionResult<TransactionRef>> {
  const started = await start('createTransaction');
  if ('failure' in started) return started.failure;
  const ctx = started.value;

  const parsed = createTransactionSchema.safeParse(input);
  if (!parsed.success) return validationError(parsed.error);
  const t = parsed.data;

  const refused = await checkPlacement(ctx, t);
  if (refused) return refused;

  const { data, error, status } = await ctx.supabase
    .from('transactions')
    .insert({
      user_id: ctx.userId,
      account_id: t.accountId,
      category_id: t.categoryId,
      type: t.type,
      amount_minor: t.amountMinor,
      currency: t.currency,
      occurred_on: t.occurredOn,
      description: t.description,
    })
    .select('id')
    .single();
  if (error) return writeFailure(ctx, error, status, t);
  return succeeded(ctx, 'transaction.created', data.id);
}

/** The row being changed, as this user can see it. */
async function ownedTransaction(
  ctx: Context,
  id: string,
): Promise<
  Step<{
    account_id: string;
    category_id: string | null;
    transfer_group_id: string | null;
  }>
> {
  const { data, error } = await ctx.supabase
    .from('transactions')
    .select('account_id, category_id, transfer_group_id')
    .eq('id', id)
    .eq('user_id', ctx.userId)
    .maybeSingle();
  if (error) {
    return {
      failure: unexpected(ctx, 'transaction.read_failed', error.code),
    };
  }
  return data ? { value: data } : { failure: TRANSACTION_NOT_FOUND };
}

/** Whether the user's account is archived; a missing one is `not_found`. */
async function accountArchived(
  ctx: Context,
  accountId: string,
): Promise<Step<boolean>> {
  const account = await ownedAccount(ctx, accountId);
  if ('failure' in account) return account;
  return { value: account.value.archived_at !== null };
}

export async function updateTransaction(
  input: unknown,
): Promise<ActionResult<TransactionRef>> {
  const started = await start('updateTransaction');
  if ('failure' in started) return started.failure;
  const ctx = started.value;

  const parsed = updateTransactionSchema.safeParse(input);
  if (!parsed.success) return validationError(parsed.error);
  const t = parsed.data;

  const current = await ownedTransaction(ctx, t.id);
  if ('failure' in current) return current.failure;
  // A transfer is two rows that must change together; this schema is income
  // or expense, so editing one leg here would break the pair.
  if (current.value.transfer_group_id !== null) {
    return fail({
      kind: 'conflict',
      reason: 'transfer_leg',
      message: TRANSACTION_MESSAGES.transferLeg,
    });
  }
  // Moving a transaction out of an archived account would change that
  // account's balance, and an archived account is read-only.
  const from = await accountArchived(ctx, current.value.account_id);
  if ('failure' in from) return from.failure;
  if (from.value) return ACCOUNT_ARCHIVED;

  const refused = await checkPlacement(ctx, t, current.value.category_id);
  if (refused) return refused;

  const { data, error, status } = await ctx.supabase
    .from('transactions')
    .update({
      account_id: t.accountId,
      category_id: t.categoryId,
      type: t.type,
      amount_minor: t.amountMinor,
      currency: t.currency,
      occurred_on: t.occurredOn,
      description: t.description,
    })
    .eq('id', t.id)
    .eq('user_id', ctx.userId)
    // Turned into a transfer leg between the read and here: refuse, as above.
    .is('transfer_group_id', null)
    .select('id');
  if (error) {
    return writeFailure(ctx, error, status, t, current.value.category_id);
  }
  if (data.length === 0) return TRANSACTION_NOT_FOUND;
  return succeeded(ctx, 'transaction.updated', t.id);
}

/**
 * Deletes a transaction. A transfer leg takes its sibling with it, in the
 * same statement: one leg alone would leave money that left one account and
 * arrived nowhere, and every balance built on it would be wrong.
 */
export async function deleteTransaction(
  input: unknown,
): Promise<ActionResult<TransactionRef>> {
  const started = await start('deleteTransaction');
  if ('failure' in started) return started.failure;
  const ctx = started.value;

  const parsed = transactionIdSchema.safeParse(input);
  if (!parsed.success) return validationError(parsed.error);
  const { id } = parsed.data;

  const current = await ownedTransaction(ctx, id);
  if ('failure' in current) return current.failure;
  const group = current.value.transfer_group_id;

  // Every account the delete would touch must be active: both legs' for a
  // transfer.
  let accountIds = [current.value.account_id];
  if (group !== null) {
    const { data: legs, error } = await ctx.supabase
      .from('transactions')
      .select('account_id')
      .eq('transfer_group_id', group)
      .eq('user_id', ctx.userId);
    if (error) {
      return unexpected(ctx, 'transaction.read_failed', error.code);
    }
    accountIds = [...new Set(legs.map((leg) => leg.account_id))];
  }
  for (const accountId of accountIds) {
    const archived = await accountArchived(ctx, accountId);
    if ('failure' in archived) return archived.failure;
    if (archived.value) return ACCOUNT_ARCHIVED;
  }

  const target = ctx.supabase.from('transactions').delete();
  const { data, error, status } = await (
    group === null ? target.eq('id', id) : target.eq('transfer_group_id', group)
  )
    .eq('user_id', ctx.userId)
    .select('id');
  if (error) {
    return outcomeUnknown(error, status)
      ? unconfirmed(ctx, error.code)
      : unexpected(ctx, 'transaction.delete_failed', error.code);
  }
  if (data.length === 0) return TRANSACTION_NOT_FOUND;
  return succeeded(ctx, 'transaction.deleted', id);
}

interface TransferPlacement {
  fromAccountId: string;
  toAccountId: string;
  currency: string;
}

/**
 * The re-checks a transfer must pass: both accounts are the user's and
 * active, the source is in the amount's currency, and the destination is in
 * the same one, since the MVP has no exchange rate. Either account belonging
 * to someone else answers `not_found`, like one that does not exist.
 */
async function checkTransfer(
  ctx: Context,
  t: TransferPlacement,
): Promise<ActionResult<never> | null> {
  const from = await ownedAccount(ctx, t.fromAccountId);
  if ('failure' in from) return from.failure;
  const to = await ownedAccount(ctx, t.toAccountId);
  if ('failure' in to) return to.failure;
  if (from.value.archived_at !== null || to.value.archived_at !== null) {
    return ACCOUNT_ARCHIVED;
  }
  if (from.value.currency !== t.currency) {
    return fieldError(
      'currency',
      TRANSACTION_MESSAGES.currencyMismatch(from.value.currency),
    );
  }
  if (to.value.currency !== from.value.currency) {
    return fieldError(
      'toAccountId',
      TRANSACTION_MESSAGES.transferCurrencyMismatch(
        from.value.currency,
        to.value.currency,
      ),
    );
  }
  return null;
}

/**
 * Moves money between two of the user's accounts: two `transfer` rows, an
 * `out` leg on the source and an `in` leg on the destination, sharing a new
 * transfer_group_id (data-model.md#3-transfer_group_id-uuid-pairs-the-two-legs-of-a-transfer).
 *
 * Both legs go in ONE insert statement, which PostgREST runs as one database
 * transaction: if either row is refused, neither is written. The
 * transactions_transfer_group_balanced trigger checks the pair at commit, so
 * no other writer can leave half a transfer either.
 *
 * Balance-neutral by construction: the legs carry the same amount and cancel
 * out across the user's accounts. Deleting either leg deletes both
 * (deleteTransaction). There is no edit: delete and record it again.
 */
export async function createTransfer(
  input: unknown,
): Promise<ActionResult<TransferRef>> {
  const started = await start('createTransfer');
  if ('failure' in started) return started.failure;
  const ctx = started.value;

  const parsed = createTransferSchema.safeParse(input);
  if (!parsed.success) return validationError(parsed.error);
  const t = parsed.data;

  const refused = await checkTransfer(ctx, t);
  if (refused) return refused;

  const transferGroupId = randomUUID();
  const leg = {
    user_id: ctx.userId,
    category_id: null,
    type: 'transfer' as const,
    amount_minor: t.amountMinor,
    currency: t.currency,
    occurred_on: t.occurredOn,
    description: t.description,
    transfer_group_id: transferGroupId,
  };
  const { data, error, status } = await ctx.supabase
    .from('transactions')
    .insert([
      { ...leg, account_id: t.fromAccountId, transfer_direction: 'out' },
      { ...leg, account_id: t.toAccountId, transfer_direction: 'in' },
    ])
    .select('id, transfer_direction');
  if (error) {
    if (outcomeUnknown(error, status)) return unconfirmed(ctx, error.code);
    // An account vanished or was archived between the re-checks and here:
    // the cross-table policy refuses with 42501, which cannot say which, so
    // the re-checks run again and name it.
    if (error.code === '42501' || error.code === '23503') {
      const explained = await checkTransfer(ctx, t);
      if (explained) return explained;
    }
    return unexpected(ctx, 'transaction.write_failed', error.code);
  }
  // Written: every view of the balances is stale from here, whatever follows.
  revalidateForTransferCreation(ctx.userId);
  const outId = data.find((row) => row.transfer_direction === 'out')?.id;
  const inId = data.find((row) => row.transfer_direction === 'in')?.id;
  if (data.length !== 2 || outId === undefined || inId === undefined) {
    // Unreachable while the insert returns what it wrote. If it did not, the
    // pair's ids are unknown, and the caller must not be told it succeeded.
    return unconfirmed(ctx, 'legs');
  }
  logger.info('transfer.created', {
    requestId: ctx.requestId,
    userId: ctx.userId,
    action: ctx.action,
    outcome: 'success',
  });
  return ok({ transferGroupId, outId, inId });
}

/**
 * Puts a deleted transaction back from its recreateInput snapshot (M3-F04's
 * undo), and links it to the goal contribution it carried. Deleting the row
 * cleared that link, and a contribution without one counts as money that
 * never moved: Safe to Spend would set the month's savings aside again.
 *
 * The row is created by the same action, with the same checks, as any new
 * one. The link is a second write, so `goalLinked` says when it failed and
 * the user can be told, rather than left with a figure that is too low.
 */
export async function restoreTransaction(
  input: unknown,
): Promise<ActionResult<{ goalLinked: boolean }>> {
  const parsed = restoreTransactionSchema.safeParse(input);
  if (!parsed.success) return validationError(parsed.error);
  const { kind, goalLinks } = parsed.data;

  let ids: Record<'out' | 'in', string>;
  if (kind === 'transfer') {
    const created = await createTransfer(parsed.data.input);
    if (!created.ok) return created;
    ids = { out: created.data.outId, in: created.data.inId };
  } else {
    const created = await createTransaction(parsed.data.input);
    if (!created.ok) return created;
    ids = { out: created.data.id, in: created.data.id };
  }
  if (goalLinks.length === 0) return ok({ goalLinked: true });

  const started = await start('restoreTransaction');
  if ('failure' in started) return ok({ goalLinked: false });
  const ctx = started.value;
  let goalLinked = true;
  for (const { contributionId, leg } of goalLinks) {
    // No row matching is fine: the contribution or its goal is gone since.
    const { error } = await ctx.supabase
      .from('goal_contributions')
      .update({ transaction_id: ids[leg] })
      .eq('id', contributionId)
      .eq('user_id', ctx.userId)
      .is('transaction_id', null);
    if (error) {
      goalLinked = false;
      unexpected(ctx, 'transaction.goal_relink_failed', error.code);
    }
  }
  revalidateForGoalContribution(ctx.userId);
  return ok({ goalLinked });
}
