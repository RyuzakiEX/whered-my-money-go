'use server';

// Budget Server Actions (M5-B05).
//
// MAY BE IMPORTED BY: the budget page and its dialog (M5-F01, M5-F02).
//
// Each action follows the documented order: the user from the SESSION, then
// the input, then an ownership re-check, then the write
// (docs/architecture/api-and-data-access.md#server-actions). Another user's
// budget or category answers `not_found`, exactly like an id that never
// existed, so ids cannot be probed. Every write is also scoped by user_id.
//
// The category is re-verified here — the user's, and an expense category —
// even though the database enforces both (the cross-table policies and the
// budgets_category_must_be_expense trigger): the database's refusal is a
// backstop, and this produces the message a user can act on.
//
// Writes name every column. Client input is never spread into a row.

import { z } from 'zod';

import { isSupportedCurrency } from '@/lib/core/money/currency';
import type { SupportedCurrency } from '@/lib/core/money/currency';
import { budgetPeriodAccess } from '@/lib/core/budgets/period';
import { SessionError, sessionUserId } from '@/lib/server/auth/session';
import { revalidateForBudgetChange } from '@/lib/server/cache/revalidate';
import { logger, newRequestId } from '@/lib/server/logger';
import {
  fail,
  ok,
  validationError,
  type ActionResult,
} from '@/lib/server/result';
import { createServerSupabaseClient } from '@/lib/server/supabase/server';
import { todayIn } from '@/lib/utils/today';
import {
  BUDGET_MESSAGES,
  budgetCopySchema,
  budgetCreateSchema,
  budgetIdSchema,
  budgetUpdateSchema,
} from '@/lib/validation/budgets';

type ServerClient = Awaited<ReturnType<typeof createServerSupabaseClient>>;
type BudgetAction =
  'createBudget' | 'updateBudget' | 'deleteBudget' | 'copyBudgetsFromPeriod';

/** What every budget action returns: the budget it acted on. */
export interface BudgetRef {
  id: string;
}

/** What copying a period returns, for the UI to report. */
export interface BudgetCopyResult {
  /** Budgets created in the target period. */
  copied: number;
  /**
   * Source budgets not copied: the category was already budgeted in the
   * target, or is no longer an active expense category, or the budget is in
   * a currency other than the profile's.
   */
  skipped: number;
}

/** A step either produces its value or the envelope to return instead. */
type Step<T> = { value: T } | { failure: ActionResult<never> };

const BUDGET_NOT_FOUND = fail({ kind: 'not_found', entity: 'budget' });
const CATEGORY_NOT_FOUND = fail({ kind: 'not_found', entity: 'category' });

interface Context {
  supabase: ServerClient;
  requestId: string;
  action: BudgetAction;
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

async function start(action: BudgetAction): Promise<Step<Context>> {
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
    return { failure: unexpected(base, 'budget.auth_failed', error.code) };
  }
  if (!userId) return { failure: fail({ kind: 'unauthenticated' }) };
  return { value: { ...base, userId } };
}

function succeeded<T>(ctx: Context, event: string, data: T): ActionResult<T> {
  revalidateForBudgetChange(ctx.userId);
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

/** A past month is read-only: its budgets are a record of what was planned. */
const PERIOD_CLOSED = fail({
  kind: 'conflict',
  reason: 'period_closed',
  message: BUDGET_MESSAGES.periodClosedForChanges,
});

/**
 * A new budget takes the profile's currency, never the client's, and the
 * profile's timezone decides the user's today — so which months are writable
 * turns over at the user's midnight, not the server's.
 */
async function profileSettings(
  ctx: Context,
): Promise<Step<{ currency: SupportedCurrency; today: string }>> {
  const { data, error } = await ctx.supabase
    .from('profiles')
    .select('currency, timezone')
    .eq('id', ctx.userId)
    .maybeSingle();
  if (error || !data || !isSupportedCurrency(data.currency)) {
    return {
      failure: unexpected(
        ctx,
        'budget.profile_unreadable',
        error?.code ?? 'no_profile',
      ),
    };
  }
  let today: string;
  try {
    today = todayIn(data.timezone);
  } catch {
    // A zone the database accepts but this runtime's ICU does not know
    // (pg_timezone_names includes aliases such as posix/...).
    return {
      failure: unexpected(ctx, 'budget.timezone_unknown', 'bad_timezone'),
    };
  }
  return { value: { currency: data.currency, today } };
}

/**
 * The user's today, for update and delete: only the timezone matters there,
 * so a profile whose currency is unreadable does not block removing a budget.
 */
async function userToday(ctx: Context): Promise<Step<string>> {
  const { data, error } = await ctx.supabase
    .from('profiles')
    .select('timezone')
    .eq('id', ctx.userId)
    .maybeSingle();
  if (error || !data) {
    return {
      failure: unexpected(
        ctx,
        'budget.profile_unreadable',
        error?.code ?? 'no_profile',
      ),
    };
  }
  try {
    return { value: todayIn(data.timezone) };
  } catch {
    return {
      failure: unexpected(ctx, 'budget.timezone_unknown', 'bad_timezone'),
    };
  }
}

/**
 * An existing budget can change only while its month is writable: a past
 * month is history, and a month beyond next (reachable only by a direct API
 * write) is not plannable yet — the same months the page shows read-only.
 */
function lockedBudget(
  periodStart: string,
  today: string,
): ActionResult<never> | null {
  switch (budgetPeriodAccess(periodStart, today)) {
    case 'past':
      return PERIOD_CLOSED;
    case 'beyond':
      return fail({
        kind: 'conflict',
        reason: 'period_closed',
        message: BUDGET_MESSAGES.periodTooFar,
      });
    default:
      return null;
  }
}

/**
 * The writable window for new budgets: this month or next. A past month is
 * history, and a month further ahead is not plannable yet (M5-B06).
 */
function closedPeriod(
  periodStart: string,
  today: string,
  field: string,
): ActionResult<never> | null {
  switch (budgetPeriodAccess(periodStart, today)) {
    case 'past':
      return fieldError(field, BUDGET_MESSAGES.periodClosed);
    case 'beyond':
      return fieldError(field, BUDGET_MESSAGES.periodTooFar);
    default:
      return null;
  }
}

/**
 * The ownership re-check: the budget as this user can see it. A missing
 * budget and another user's answer the same `not_found`.
 */
async function ownedBudget(
  ctx: Context,
  id: string,
): Promise<
  Step<{ category_id: string; currency: string; period_start: string }>
> {
  const { data, error } = await ctx.supabase
    .from('budgets')
    .select('category_id, currency, period_start')
    .eq('id', id)
    .eq('user_id', ctx.userId)
    .maybeSingle();
  if (error) {
    return { failure: unexpected(ctx, 'budget.read_failed', error.code) };
  }
  return data ? { value: data } : { failure: BUDGET_NOT_FOUND };
}

/**
 * The category re-check: the user's own (another user's is `not_found`), an
 * expense category, and — unless the budget already had it — not archived.
 * An archived category keeps the budgets it already has.
 */
async function checkCategory(
  ctx: Context,
  categoryId: string,
  keptCategoryId: string | null = null,
): Promise<ActionResult<never> | null> {
  const { data, error } = await ctx.supabase
    .from('categories')
    .select('type, archived_at')
    .eq('id', categoryId)
    .eq('user_id', ctx.userId)
    .maybeSingle();
  if (error) return unexpected(ctx, 'budget.category_read_failed', error.code);
  if (!data) return CATEGORY_NOT_FOUND;
  if (data.type !== 'expense') {
    return fieldError('categoryId', BUDGET_MESSAGES.categoryNotExpense);
  }
  // Case-insensitive: z.uuid() accepts either case, and Postgres returns the
  // stored id in lowercase — the same category either way.
  if (
    data.archived_at !== null &&
    categoryId.toLowerCase() !== keptCategoryId?.toLowerCase()
  ) {
    return fieldError('categoryId', BUDGET_MESSAGES.categoryArchived);
  }
  return null;
}

// The unique constraint's name is in a 23505's message; a 23514 from the
// expense-only trigger carries its constraint in a field PostgREST does not
// return, so the trigger's own message text identifies it.
const isDuplicate = (error: { code: string; message: string }) =>
  error.code === '23505' && error.message.includes('budgets_unique_period');
const isNotExpense = (error: { code: string; message: string }) =>
  error.code === '23514' &&
  error.message.includes('a budget needs an expense category');

/**
 * A write the database refused after the re-checks passed: something changed
 * in between. A category that vanished arrives as 42501 from the cross-table
 * policy, so the re-check runs again and names it. Anything it cannot explain
 * is `unexpected`: the driver's message never reaches the caller.
 */
async function writeFailure(
  ctx: Context,
  error: { code: string; message: string },
  categoryId: string,
  keptCategoryId: string | null = null,
): Promise<ActionResult<never>> {
  if (isDuplicate(error)) {
    return fieldError('categoryId', BUDGET_MESSAGES.duplicate);
  }
  if (isNotExpense(error)) {
    return fieldError('categoryId', BUDGET_MESSAGES.categoryNotExpense);
  }
  if (error.code === '42501' || error.code === '23503') {
    const explained = await checkCategory(ctx, categoryId, keptCategoryId);
    if (explained) return explained;
  }
  return unexpected(ctx, 'budget.write_failed', error.code);
}

export async function createBudget(
  input: unknown,
): Promise<ActionResult<BudgetRef>> {
  const started = await start('createBudget');
  if ('failure' in started) return started.failure;
  const ctx = started.value;

  const settings = await profileSettings(ctx);
  if ('failure' in settings) return settings.failure;
  const { currency, today } = settings.value;

  const parsed = budgetCreateSchema(currency).safeParse(input);
  if (!parsed.success) return validationError(parsed.error);
  const { categoryId, amountMinor, periodStart } = parsed.data;

  const closed = closedPeriod(periodStart, today, 'periodStart');
  if (closed) return closed;

  const refused = await checkCategory(ctx, categoryId);
  if (refused) return refused;

  const { data, error } = await ctx.supabase
    .from('budgets')
    .insert({
      user_id: ctx.userId,
      category_id: categoryId,
      amount_minor: amountMinor,
      currency,
      period: 'monthly',
      period_start: periodStart,
    })
    .select('id')
    .single();
  if (error) return writeFailure(ctx, error, categoryId);
  return succeeded(ctx, 'budget.created', { id: data.id });
}

/**
 * Changes the limit or the category; never the month, and nothing in a month
 * that is over. The amount is parsed in the budget's own currency, which may
 * differ from the profile's if that changed after the budget was set.
 */
export async function updateBudget(
  input: unknown,
): Promise<ActionResult<BudgetRef>> {
  const started = await start('updateBudget');
  if ('failure' in started) return started.failure;
  const ctx = started.value;

  const target = budgetIdSchema.safeParse({
    id: (input as { id?: unknown } | null)?.id,
  });
  if (!target.success) return validationError(target.error);

  const owned = await ownedBudget(ctx, target.data.id);
  if ('failure' in owned) return owned.failure;
  const current = owned.value;
  if (!isSupportedCurrency(current.currency)) return BUDGET_NOT_FOUND;

  const today = await userToday(ctx);
  if ('failure' in today) return today.failure;
  const locked = lockedBudget(current.period_start, today.value);
  if (locked) return locked;

  const parsed = budgetUpdateSchema(current.currency).safeParse(input);
  if (!parsed.success) return validationError(parsed.error);
  const { id, categoryId, amountMinor } = parsed.data;

  const refused = await checkCategory(ctx, categoryId, current.category_id);
  if (refused) return refused;

  const { data, error } = await ctx.supabase
    .from('budgets')
    .update({ category_id: categoryId, amount_minor: amountMinor })
    .eq('id', id)
    .eq('user_id', ctx.userId)
    .select('id');
  if (error) {
    return writeFailure(ctx, error, categoryId, current.category_id);
  }
  // Deleted between the re-check and the write.
  if (data.length !== 1) return BUDGET_NOT_FOUND;
  return succeeded(ctx, 'budget.updated', { id });
}

/**
 * Deletes a budget in this month or a later one; a past month's budgets are
 * read-only. Its category and every transaction are untouched.
 */
export async function deleteBudget(
  input: unknown,
): Promise<ActionResult<BudgetRef>> {
  const started = await start('deleteBudget');
  if ('failure' in started) return started.failure;
  const ctx = started.value;

  const parsed = budgetIdSchema.safeParse(input);
  if (!parsed.success) return validationError(parsed.error);
  const { id } = parsed.data;

  const owned = await ownedBudget(ctx, id);
  if ('failure' in owned) return owned.failure;
  const today = await userToday(ctx);
  if ('failure' in today) return today.failure;
  const locked = lockedBudget(owned.value.period_start, today.value);
  if (locked) return locked;

  // Scoped by user_id as well as RLS: another user's id deletes nothing.
  const { data, error } = await ctx.supabase
    .from('budgets')
    .delete()
    .eq('id', id)
    .eq('user_id', ctx.userId)
    .select('id');
  if (error) return unexpected(ctx, 'budget.write_failed', error.code);
  if (data.length !== 1) return BUDGET_NOT_FOUND;
  return succeeded(ctx, 'budget.deleted', { id });
}

/** copy_budgets' result: two non-negative counts, parsed rather than cast. */
const copyResultSchema = z.object({
  copied: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
});

/**
 * "Copy last month": duplicates `fromPeriodStart`'s budgets into
 * `toPeriodStart`, skipping any category already budgeted there instead of
 * failing, and reports how many were copied and skipped. One function call
 * (copy_budgets), one transaction, so the copy lands whole or not at all; idempotent, because
 * a second run finds every category already budgeted. The source rows are the
 * caller's own — RLS and the function's auth.uid() filter both see to it.
 */
export async function copyBudgetsFromPeriod(
  input: unknown,
): Promise<ActionResult<BudgetCopyResult>> {
  const started = await start('copyBudgetsFromPeriod');
  if ('failure' in started) return started.failure;
  const ctx = started.value;

  const settings = await profileSettings(ctx);
  if ('failure' in settings) return settings.failure;
  const { currency, today } = settings.value;

  const parsed = budgetCopySchema.safeParse(input);
  if (!parsed.success) return validationError(parsed.error);
  const { fromPeriodStart, toPeriodStart } = parsed.data;

  const closed = closedPeriod(toPeriodStart, today, 'toPeriodStart');
  if (closed) return closed;

  const { data, error } = await ctx.supabase.rpc('copy_budgets', {
    p_from: fromPeriodStart,
    p_to: toPeriodStart,
    p_currency: currency,
  });
  if (error) return unexpected(ctx, 'budget.copy_failed', error.code);
  const counts = copyResultSchema.safeParse(data);
  if (!counts.success) {
    return unexpected(ctx, 'budget.copy_unreadable', 'bad_shape');
  }
  // Invalidated even when nothing was copied, so a page showing a stale
  // target refreshes to the truth.
  return succeeded(ctx, 'budget.copied', counts.data);
}
