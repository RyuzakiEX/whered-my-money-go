'use server';

// Transaction Server Actions (M3-B07), createTransfer (M3-B09), and
// recordRecurringPayment (M8-B09), which writes an ordinary transaction.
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

import { addDays, toCalendarDate } from '@/lib/core/dates/calendar-date';
import {
  dedupeMaterialized,
  expandOccurrences,
  type RecurrenceRule,
} from '@/lib/core/recurrence';
import { SessionError, sessionUserId } from '@/lib/server/auth/session';
import {
  revalidateForGoalContribution,
  revalidateForRecurringPayment,
  revalidateForTransactionChange,
  revalidateForTransferCreation,
} from '@/lib/server/cache/revalidate';
import { logger, newRequestId } from '@/lib/server/logger';
import {
  fail,
  ok,
  outcomeUnknown,
  validationError,
  type ActionError,
  type ActionResult,
} from '@/lib/server/result';
import { createServerSupabaseClient } from '@/lib/server/supabase/server';
import { formatCalendarDate } from '@/lib/utils/format-date';
import { formatMoney } from '@/lib/utils/format-money';
import {
  RECURRING_MESSAGES,
  recordPaymentSchema,
} from '@/lib/validation/recurring';
import {
  TRANSACTION_MESSAGES,
  createTransactionSchema,
  createTransferSchema,
  restoreTransactionSchema,
  transactionIdSchema,
  updateTransactionSchema,
  type CreateTransaction,
  type RestoreTransaction,
} from '@/lib/validation/transactions';

type ServerClient = Awaited<ReturnType<typeof createServerSupabaseClient>>;
type TransactionAction =
  | 'createTransaction'
  | 'updateTransaction'
  | 'deleteTransaction'
  | 'createTransfer'
  | 'restoreTransaction'
  | 'recordRecurringPayment';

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
const RULE_NOT_FOUND = fail({ kind: 'not_found', entity: 'recurring' });
const RULE_CHANGED = fail({
  kind: 'conflict',
  reason: 'recurring_changed',
  message: RECURRING_MESSAGES.changedMeanwhile,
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

/** Every view this action's write makes stale. */
function refresh(ctx: Context): void {
  // An undo may put back a payment, and with it the bill it settled.
  if (
    ctx.action === 'recordRecurringPayment' ||
    ctx.action === 'restoreTransaction'
  ) {
    revalidateForRecurringPayment(ctx.userId);
  } else {
    revalidateForTransactionChange(ctx.userId);
  }
}

/**
 * A write whose answer was lost, or could not be read. It may well have
 * happened: the caller must hear that, not "nothing was saved".
 */
function unconfirmed(ctx: Context, errorCode: string): ActionResult<never> {
  refresh(ctx);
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
  // transactions_match_recurring_rule: a payment has its rule's type.
  if (
    error.code === '23514' &&
    error.message.includes('cannot settle a recurring')
  ) {
    return fieldError('type', TRANSACTION_MESSAGES.recurringType(next.type));
  }
  return unexpected(ctx, 'transaction.write_failed', error.code);
}

function succeeded(ctx: Context, event: string, id: string) {
  refresh(ctx);
  logger.info(event, {
    requestId: ctx.requestId,
    userId: ctx.userId,
    action: ctx.action,
    outcome: 'success',
  });
  return ok({ id });
}

/** The occurrence a transaction settles, and the rule as it was checked. */
interface CheckedLink {
  schedule: RecurrenceRule;
  occurrenceOn: string;
  /** Save it even if the occurrence has a payment already. */
  allowDuplicate: boolean;
}

const isMissingOrChanged = (error: { code: string }) => error.code === 'P0002';

/** Checks and writes one income or expense, for each action that adds one. */
async function insertTransaction(
  ctx: Context,
  t: CreateTransaction,
  link: CheckedLink | null = null,
  keptCategoryId: string | null = null,
): Promise<ActionResult<TransactionRef>> {
  const refused = await checkPlacement(ctx, t, keptCategoryId);
  if (refused) return refused;

  const { id, error, status } =
    link === null ? await insertRow(ctx, t) : await insertPayment(ctx, t, link);
  if (error) {
    if (link !== null && isMissingOrChanged(error)) {
      const rule = await ownedRule(ctx, link.schedule.id);
      return 'failure' in rule ? rule.failure : RULE_CHANGED;
    }
    // The other half of a double tap got there first.
    if (link !== null && error.code === '23505') {
      const { schedule, occurrenceOn } = link;
      const earlier = await alreadyRecorded(ctx, schedule, occurrenceOn);
      return earlier ?? RULE_CHANGED;
    }
    return writeFailure(ctx, error, status, t, keptCategoryId);
  }
  return succeeded(ctx, 'transaction.created', id);
}

async function insertRow(ctx: Context, t: CreateTransaction) {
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
  return error ? { error, status } : { id: data.id, error, status };
}

/**
 * Through the database function, which holds the rule while it writes and
 * refuses one that is no longer as it was checked: the payment would settle a
 * different bill. It takes the user from the session itself.
 *
 * It can deadlock with the rule's account or category being deleted. Postgres
 * then undoes the write, so sending it once more cannot save it twice.
 */
async function insertPayment(
  ctx: Context,
  t: CreateTransaction,
  { schedule, occurrenceOn, allowDuplicate }: CheckedLink,
) {
  const send = () =>
    ctx.supabase.rpc('record_recurring_payment', {
      p_rule_id: schedule.id,
      p_occurrence_on: occurrenceOn,
      p_start_on: schedule.startOn,
      p_frequency: schedule.frequency,
      p_type: t.type,
      p_account_id: t.accountId,
      p_amount_minor: t.amountMinor,
      p_currency: t.currency,
      p_occurred_on: t.occurredOn,
      p_allow_duplicate: allowDuplicate,
      ...(t.categoryId === null ? {} : { p_category_id: t.categoryId }),
      ...(t.description === null ? {} : { p_description: t.description }),
    });
  let answer = await send();
  if (answer.error?.code === '40P01') answer = await send();
  const { data, error, status } = answer;
  return error ? { error, status } : { id: data, error, status };
}

export async function createTransaction(
  input: unknown,
): Promise<ActionResult<TransactionRef>> {
  const started = await start('createTransaction');
  if ('failure' in started) return started.failure;

  const parsed = createTransactionSchema.safeParse(input);
  if (!parsed.success) return validationError(parsed.error);
  return insertTransaction(started.value, parsed.data);
}

interface OwnedRule {
  type: 'income' | 'expense';
  categoryId: string | null;
  schedule: RecurrenceRule;
}

/** The recurring rule as this user can see it; another's is `not_found`. */
async function ownedRule(ctx: Context, id: string): Promise<Step<OwnedRule>> {
  const { data, error } = await ctx.supabase
    .from('recurring_transactions')
    .select('id, type, category_id, frequency, start_on, end_on')
    .eq('id', id)
    .eq('user_id', ctx.userId)
    .maybeSingle();
  if (error) {
    return {
      failure: unexpected(ctx, 'transaction.rule_read_failed', error.code),
    };
  }
  // The table's check refuses a recurring transfer.
  if (!data || data.type === 'transfer') return { failure: RULE_NOT_FOUND };
  return {
    value: {
      type: data.type,
      categoryId: data.category_id,
      schedule: {
        id: data.id,
        frequency: data.frequency,
        startOn: toCalendarDate(data.start_on),
        endOn: data.end_on === null ? null : toCalendarDate(data.end_on),
        // A bill of a rule paused since can still have been paid.
        isActive: true,
      },
    },
  };
}

function isOccurrence(rule: RecurrenceRule, date: string): boolean {
  const on = toCalendarDate(date);
  return expandOccurrences(rule, on, on).length === 1;
}

/**
 * The refusal naming the payment that already settles this occurrence, or
 * null with none. Asks the module the timeline drops paid bills with, so the
 * two agree on what is paid.
 */
async function alreadyRecorded(
  ctx: Context,
  rule: RecurrenceRule,
  occurrenceOn: string,
): Promise<ActionResult<never> | null> {
  const date = toCalendarDate(occurrenceOn);
  const { data, error } = await ctx.supabase
    .from('transactions')
    .select('id, occurred_on, amount_minor, currency, recurring_occurrence_on')
    .eq('recurring_transaction_id', rule.id)
    .eq('user_id', ctx.userId)
    // No period is longer than a year.
    .gte('recurring_occurrence_on', addDays(date, -366))
    .lte('recurring_occurrence_on', addDays(date, 366));
  if (error) {
    return unexpected(ctx, 'transaction.payments_read_failed', error.code);
  }
  const { suppressed } = dedupeMaterialized(
    [{ ruleId: rule.id, date }],
    data.map((row) => ({
      id: row.id,
      recurringTransactionId: rule.id,
      occurrenceOn:
        row.recurring_occurrence_on === null
          ? null
          : toCalendarDate(row.recurring_occurrence_on),
      date: toCalendarDate(row.occurred_on),
      amountMinor: row.amount_minor,
    })),
    [rule],
  );
  const earlier = data.find((row) => row.id === suppressed[0]?.byActualId);
  if (!earlier) return null;
  return fail({
    kind: 'conflict',
    reason: 'occurrence_recorded',
    message: RECURRING_MESSAGES.alreadyRecorded(
      formatMoney(earlier.amount_minor, earlier.currency),
      formatCalendarDate(earlier.occurred_on),
    ),
  });
}

/**
 * Records that one of a rule's bills was paid (or its income received): an
 * ordinary transaction naming the rule and the occurrence, which is then no
 * longer projected (docs/domain/recurrence.md#deduplication). The type and
 * category are the rule's own; the rest is the user's to change.
 */
export async function recordRecurringPayment(
  input: unknown,
): Promise<ActionResult<TransactionRef>> {
  const started = await start('recordRecurringPayment');
  if ('failure' in started) return started.failure;
  const ctx = started.value;

  const parsed = recordPaymentSchema.safeParse(input);
  if (!parsed.success) return validationError(parsed.error);
  const { ruleId, occurrenceOn, confirmDuplicate, ...payment } = parsed.data;

  const rule = await ownedRule(ctx, ruleId);
  if ('failure' in rule) return rule.failure;
  const { type, categoryId, schedule } = rule.value;
  if (!isOccurrence(schedule, occurrenceOn)) {
    return fieldError('occurrenceOn', RECURRING_MESSAGES.occurrenceUnknown);
  }
  if (!confirmDuplicate) {
    const refused = await alreadyRecorded(ctx, schedule, occurrenceOn);
    if (refused) return refused;
  }
  return insertTransaction(
    ctx,
    { ...payment, type, categoryId },
    { schedule, occurrenceOn, allowDuplicate: confirmDuplicate },
    categoryId,
  );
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

/** Whether a linked insert was refused, so not saved, because of its rule. */
const ruleLost = (error: ActionError): boolean =>
  (error.kind === 'not_found' && error.entity === 'recurring') ||
  (error.kind === 'conflict' && error.reason === 'recurring_changed');

/** Recreates one income or expense, with the occurrence it settled. */
async function restoreSingle(
  input: unknown,
  link: RestoreTransaction['recurringLink'],
): Promise<ActionResult<TransactionRef & { recurringLinked: boolean }>> {
  const started = await start('restoreTransaction');
  if ('failure' in started) return started.failure;
  const ctx = started.value;

  const parsed = createTransactionSchema.safeParse(input);
  if (!parsed.success) return validationError(parsed.error);
  const t = parsed.data;

  let kept: CheckedLink | null = null;
  if (link) {
    const rule = await ownedRule(ctx, link.ruleId);
    if ('failure' in rule) {
      if (rule.failure !== RULE_NOT_FOUND) return rule.failure;
    } else if (
      // Deleting its only payment unlocked the rule, which may be another
      // bill on that date by now.
      rule.value.type === t.type &&
      rule.value.schedule.frequency === link.frequency &&
      rule.value.schedule.startOn === link.startOn &&
      // The end date may have moved since; the bill was paid all the same.
      isOccurrence({ ...rule.value.schedule, endOn: null }, link.occurrenceOn)
    ) {
      kept = {
        schedule: rule.value.schedule,
        occurrenceOn: link.occurrenceOn,
        // It was accepted once, and the money moved.
        allowDuplicate: true,
      };
    }
  }
  // The row had this category, so it keeps it even if archived.
  let created = await insertTransaction(ctx, t, kept, t.categoryId);
  if (!created.ok && kept !== null && ruleLost(created.error)) {
    // The money moved whatever became of the rule, so the row comes back.
    kept = null;
    created = await insertTransaction(ctx, t, null, t.categoryId);
  }
  if (!created.ok) return created;
  return ok({
    id: created.data.id,
    recurringLinked: link === undefined || kept !== null,
  });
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
 *
 * A recurring occurrence it settled is linked in the same write as the row, so
 * the bill is never counted beside its payment. If the rule is gone, or that
 * date is no longer on its schedule, the row comes back alone and
 * `recurringLinked` says so.
 */
export async function restoreTransaction(
  input: unknown,
): Promise<ActionResult<{ goalLinked: boolean; recurringLinked: boolean }>> {
  const parsed = restoreTransactionSchema.safeParse(input);
  if (!parsed.success) return validationError(parsed.error);
  const { kind, goalLinks, recurringLink } = parsed.data;

  let ids: Record<'out' | 'in', string>;
  let recurringLinked = true;
  if (kind === 'transfer') {
    const created = await createTransfer(parsed.data.input);
    if (!created.ok) return created;
    ids = { out: created.data.outId, in: created.data.inId };
  } else {
    const created = await restoreSingle(parsed.data.input, recurringLink);
    if (!created.ok) return created;
    recurringLinked = created.data.recurringLinked;
    ids = { out: created.data.id, in: created.data.id };
  }
  if (goalLinks.length === 0) return ok({ goalLinked: true, recurringLinked });

  const started = await start('restoreTransaction');
  if ('failure' in started) return ok({ goalLinked: false, recurringLinked });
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
  return ok({ goalLinked, recurringLinked });
}
