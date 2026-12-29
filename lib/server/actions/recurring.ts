'use server';

// Recurring rule Server Actions (M8-B07).
//
// MAY BE IMPORTED BY: the recurring rules screen (M8-F04).
//
// The documented order (docs/architecture/api-and-data-access.md#server-actions):
// the user from the SESSION, then the input, then the ownership re-checks,
// then the write. Another user's rule, account or category answers
// `not_found`, exactly like an id that never existed.
//
// `next_on` is a cache of the rule, computed here from the user's own today
// and never taken from the client
// (docs/domain/recurrence.md#the-next_on-field-is-a-cache-not-the-truth).
//
// Writes name every column. Client input is never spread into a row. Logs
// carry ids and outcomes, never an amount or description.

import { toCalendarDate } from '@/lib/core/dates/calendar-date';
import {
  firstOccurrenceOnOrAfter,
  type RecurrenceRule,
} from '@/lib/core/recurrence';
import { SessionError, sessionUserId } from '@/lib/server/auth/session';
import { revalidateForRecurringChange } from '@/lib/server/cache/revalidate';
import { logger, newRequestId } from '@/lib/server/logger';
import {
  fail,
  ok,
  outcomeUnknown,
  validationError,
  type ActionResult,
} from '@/lib/server/result';
import { createServerSupabaseClient } from '@/lib/server/supabase/server';
import { todayIn } from '@/lib/utils/today';
import { isCalendarDateInRange } from '@/lib/validation/calendar-date';
import {
  RECURRING_MESSAGES,
  createRecurringSchema,
  recurringIdSchema,
  updateRecurringSchema,
} from '@/lib/validation/recurring';
import { usableTimeZone } from '@/lib/validation/timezone';
import { TRANSACTION_MESSAGES } from '@/lib/validation/transactions';

type ServerClient = Awaited<ReturnType<typeof createServerSupabaseClient>>;
type RecurringAction =
  | 'createRecurring'
  | 'updateRecurring'
  | 'pauseRecurring'
  | 'resumeRecurring'
  | 'deleteRecurring';

/** What every recurring action returns: the rule it acted on. */
export interface RecurringRef {
  id: string;
}

/** A step either produces its value or the envelope to return instead. */
type Step<T> = { value: T } | { failure: ActionResult<never> };

const RULE_NOT_FOUND = fail({ kind: 'not_found', entity: 'recurring' });
const ACCOUNT_ARCHIVED = fail({
  kind: 'conflict',
  reason: 'account_archived',
  message: RECURRING_MESSAGES.accountArchived,
});

interface Context {
  supabase: ServerClient;
  requestId: string;
  action: RecurringAction;
  userId: string;
}

/** Logs an infrastructure failure; the caller gets a correlation id only. */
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

/** A write whose answer was lost may have happened: never "nothing saved". */
function unconfirmed(ctx: Context, errorCode: string): ActionResult<never> {
  revalidateForRecurringChange(ctx.userId);
  logger.error('recurring.write_unconfirmed', {
    requestId: ctx.requestId,
    userId: ctx.userId,
    action: ctx.action,
    outcome: 'failure',
    errorCode,
  });
  return fail({ kind: 'unconfirmed' });
}

async function start(action: RecurringAction): Promise<Step<Context>> {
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
    return { failure: unexpected(base, 'recurring.auth_failed', error.code) };
  }
  if (!userId) return { failure: fail({ kind: 'unauthenticated' }) };
  return { value: { ...base, userId } };
}

const fieldError = (field: string, message: string) =>
  fail({ kind: 'validation', fields: { [field]: [message] } });

/** The account as this user can see it, if a rule may be placed on it. */
async function activeAccount(
  ctx: Context,
  id: string,
): Promise<Step<{ currency: string }>> {
  const { data, error } = await ctx.supabase
    .from('accounts')
    .select('currency, archived_at')
    .eq('id', id)
    .eq('user_id', ctx.userId)
    .maybeSingle();
  if (error) {
    return {
      failure: unexpected(ctx, 'recurring.account_read_failed', error.code),
    };
  }
  if (!data) {
    return { failure: fail({ kind: 'not_found', entity: 'account' }) };
  }
  return data.archived_at === null
    ? { value: data }
    : { failure: ACCOUNT_ARCHIVED };
}

interface Placement {
  accountId: string;
  categoryId: string | null;
  type: 'income' | 'expense';
  currency: string;
}

/**
 * The same re-checks as a transaction's, because a payment recorded from the
 * rule must pass them: the account is the user's, active, and in the rule's
 * currency; the category is the user's, of the rule's type, and not archived
 * unless the rule already had it.
 */
async function checkPlacement(
  ctx: Context,
  next: Placement,
  keptCategoryId: string | null = null,
): Promise<ActionResult<never> | null> {
  const account = await activeAccount(ctx, next.accountId);
  if ('failure' in account) return account.failure;
  if (account.value.currency !== next.currency) {
    return fieldError(
      'currency',
      TRANSACTION_MESSAGES.currencyMismatch(account.value.currency),
    );
  }

  if (next.categoryId === null) return null;
  const { data: category, error } = await ctx.supabase
    .from('categories')
    .select('type, archived_at')
    .eq('id', next.categoryId)
    .eq('user_id', ctx.userId)
    .maybeSingle();
  if (error) {
    return unexpected(ctx, 'recurring.category_read_failed', error.code);
  }
  if (!category) return fail({ kind: 'not_found', entity: 'category' });
  if (category.type !== next.type) {
    return fieldError(
      'categoryId',
      TRANSACTION_MESSAGES.categoryWrongType(next.type),
    );
  }
  // Case-insensitive: z.uuid() accepts either case, Postgres stores lowercase.
  if (
    category.archived_at !== null &&
    next.categoryId.toLowerCase() !== keptCategoryId
  ) {
    return fieldError('categoryId', TRANSACTION_MESSAGES.categoryArchived);
  }
  return null;
}

/**
 * What `next_on` caches for this rule: its first occurrence from the user's
 * today, or null when it has none, is paused, or the next one is past the
 * last date the column takes.
 */
async function nextOn(
  ctx: Context,
  rule: Omit<RecurrenceRule, 'id'>,
): Promise<Step<string | null>> {
  const { data, error } = await ctx.supabase
    .from('profiles')
    .select('timezone')
    .eq('id', ctx.userId)
    .maybeSingle();
  if (error || !data) {
    return {
      failure: unexpected(
        ctx,
        'recurring.profile_unreadable',
        error?.code ?? 'no_profile',
      ),
    };
  }
  const today = toCalendarDate(todayIn(usableTimeZone(data.timezone)));
  const next = firstOccurrenceOnOrAfter({ id: '', ...rule }, today);
  return { value: next !== null && isCalendarDateInRange(next) ? next : null };
}

/** The rule as this user can see it; another user's is `not_found`. */
async function ownedRule(ctx: Context, id: string) {
  const { data, error } = await ctx.supabase
    .from('recurring_transactions')
    .select('account_id, category_id, frequency, start_on, end_on, is_active')
    .eq('id', id)
    .eq('user_id', ctx.userId)
    .maybeSingle();
  if (error) {
    return { failure: unexpected(ctx, 'recurring.read_failed', error.code) };
  }
  return data ? { value: data } : { failure: RULE_NOT_FOUND };
}

interface WriteResult {
  error: { code: string; message: string } | null;
  status: number;
}

/**
 * Sends a write, and sends it once more if it lost a deadlock. A rule's write
 * locks its account and category, so it can deadlock with either being
 * deleted; Postgres then undoes the write, so repeating it cannot save twice.
 */
async function send<T extends WriteResult>(write: () => PromiseLike<T>) {
  const first = await write();
  return first.error?.code === '40P01' ? write() : first;
}

/**
 * A write the database refused after the re-checks passed. A reference that
 * vanished arrives as 42501, and the re-checks run again to name it. Trigger
 * refusals are matched by message: PostgREST does not return the constraint.
 */
async function writeFailure(
  ctx: Context,
  error: { code: string; message: string },
  status: number,
  next: Placement,
  keptCategoryId: string | null = null,
): Promise<ActionResult<never>> {
  if (outcomeUnknown(error, status)) return unconfirmed(ctx, error.code);
  // limit_rows_per_user: 200 rules, or 20 for a demo.
  if (error.code === '53400') {
    return fail({
      kind: 'conflict',
      reason: 'recurring_limit',
      message: RECURRING_MESSAGES.limitReached,
    });
  }
  if (error.code === '23514' && error.message.includes('a paid rule keeps')) {
    return fail({
      kind: 'conflict',
      reason: 'recurring_paid',
      message: RECURRING_MESSAGES.paidScheduleLocked,
    });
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
  if (['42501', '23503', '23514'].includes(error.code)) {
    const explained = await checkPlacement(ctx, next, keptCategoryId);
    if (explained) return explained;
  }
  return unexpected(ctx, 'recurring.write_failed', error.code);
}

function succeeded(ctx: Context, event: string, id: string) {
  revalidateForRecurringChange(ctx.userId);
  logger.info(event, {
    requestId: ctx.requestId,
    userId: ctx.userId,
    action: ctx.action,
    outcome: 'success',
  });
  return ok({ id });
}

export async function createRecurring(
  input: unknown,
): Promise<ActionResult<RecurringRef>> {
  const started = await start('createRecurring');
  if ('failure' in started) return started.failure;
  const ctx = started.value;

  const parsed = createRecurringSchema.safeParse(input);
  if (!parsed.success) return validationError(parsed.error);
  const r = parsed.data;

  const refused = await checkPlacement(ctx, r);
  if (refused) return refused;
  const next = await nextOn(ctx, { ...r, isActive: true });
  if ('failure' in next) return next.failure;

  const { data, error, status } = await send(() =>
    ctx.supabase
      .from('recurring_transactions')
      .insert({
        user_id: ctx.userId,
        account_id: r.accountId,
        category_id: r.categoryId,
        type: r.type,
        amount_minor: r.amountMinor,
        currency: r.currency,
        description: r.description,
        frequency: r.frequency,
        start_on: r.startOn,
        end_on: r.endOn,
        next_on: next.value,
      })
      .select('id')
      .single(),
  );
  if (error) return writeFailure(ctx, error, status, r);
  return succeeded(ctx, 'recurring.created', data.id);
}

/**
 * Replaces every field but whether the rule is paused. Once a payment is
 * recorded, the database refuses a new type, start date or frequency: any of
 * them would match the payment to a different bill
 * (docs/domain/recurrence.md#period-keys).
 */
export async function updateRecurring(
  input: unknown,
): Promise<ActionResult<RecurringRef>> {
  const started = await start('updateRecurring');
  if ('failure' in started) return started.failure;
  const ctx = started.value;

  const parsed = updateRecurringSchema.safeParse(input);
  if (!parsed.success) return validationError(parsed.error);
  const r = parsed.data;

  const current = await ownedRule(ctx, r.id);
  if ('failure' in current) return current.failure;
  const { category_id: keptCategoryId, is_active: isActive } = current.value;

  const refused = await checkPlacement(ctx, r, keptCategoryId);
  if (refused) return refused;
  // Pausing at this very moment can leave the date stale. It is a cache, and
  // is_active alone decides whether the rule projects.
  const next = await nextOn(ctx, { ...r, isActive });
  if ('failure' in next) return next.failure;

  const { data, error, status } = await send(() =>
    ctx.supabase
      .from('recurring_transactions')
      .update({
        account_id: r.accountId,
        category_id: r.categoryId,
        type: r.type,
        amount_minor: r.amountMinor,
        currency: r.currency,
        description: r.description,
        frequency: r.frequency,
        start_on: r.startOn,
        end_on: r.endOn,
        next_on: next.value,
      })
      .eq('id', r.id)
      .eq('user_id', ctx.userId)
      .select('id'),
  );
  if (error) return writeFailure(ctx, error, status, r, keptCategoryId);
  if (data.length === 0) return RULE_NOT_FOUND;
  return succeeded(ctx, 'recurring.updated', r.id);
}

/** The answer to a write that names a rule and nothing else. */
function finish(
  ctx: Context,
  event: string,
  id: string,
  result: WriteResult & { data: readonly unknown[] | null },
): ActionResult<RecurringRef> {
  const { data, error, status } = result;
  if (error) {
    return outcomeUnknown(error, status)
      ? unconfirmed(ctx, error.code)
      : unexpected(ctx, 'recurring.write_failed', error.code);
  }
  if (!data?.length) return RULE_NOT_FOUND;
  return succeeded(ctx, event, id);
}

/** Stops the rule projecting. Allowed on an archived account. */
export async function pauseRecurring(
  input: unknown,
): Promise<ActionResult<RecurringRef>> {
  const started = await start('pauseRecurring');
  if ('failure' in started) return started.failure;
  const ctx = started.value;

  const parsed = recurringIdSchema.safeParse(input);
  if (!parsed.success) return validationError(parsed.error);
  const { id } = parsed.data;

  const result = await send(() =>
    ctx.supabase
      .from('recurring_transactions')
      .update({ is_active: false, next_on: null })
      .eq('id', id)
      .eq('user_id', ctx.userId)
      .select('id'),
  );
  return finish(ctx, 'recurring.paused', id, result);
}

/** Projects again from today: nothing missed while paused is made up. */
export async function resumeRecurring(
  input: unknown,
): Promise<ActionResult<RecurringRef>> {
  const started = await start('resumeRecurring');
  if ('failure' in started) return started.failure;
  const ctx = started.value;

  const parsed = recurringIdSchema.safeParse(input);
  if (!parsed.success) return validationError(parsed.error);
  const { id } = parsed.data;

  const current = await ownedRule(ctx, id);
  if ('failure' in current) return current.failure;
  const rule = current.value;
  const account = await activeAccount(ctx, rule.account_id);
  if ('failure' in account) return account.failure;
  const next = await nextOn(ctx, {
    frequency: rule.frequency,
    startOn: toCalendarDate(rule.start_on),
    endOn: rule.end_on === null ? null : toCalendarDate(rule.end_on),
    isActive: true,
  });
  if ('failure' in next) return next.failure;

  const result = await send(() =>
    ctx.supabase
      .from('recurring_transactions')
      .update({ is_active: true, next_on: next.value })
      .eq('id', id)
      .eq('user_id', ctx.userId)
      .select('id'),
  );
  return finish(ctx, 'recurring.resumed', id, result);
}

/**
 * Deletes the rule. Payments recorded against it are real history and stay:
 * the foreign key clears their link and nothing else.
 */
export async function deleteRecurring(
  input: unknown,
): Promise<ActionResult<RecurringRef>> {
  const started = await start('deleteRecurring');
  if ('failure' in started) return started.failure;
  const ctx = started.value;

  const parsed = recurringIdSchema.safeParse(input);
  if (!parsed.success) return validationError(parsed.error);
  const { id } = parsed.data;

  const result = await send(() =>
    ctx.supabase
      .from('recurring_transactions')
      .delete()
      .eq('id', id)
      .eq('user_id', ctx.userId)
      .select('id'),
  );
  return finish(ctx, 'recurring.deleted', id, result);
}
