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

import { isSupportedCurrency } from '@/lib/core/money/currency';
import type { SupportedCurrency } from '@/lib/core/money/currency';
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
import {
  BUDGET_MESSAGES,
  budgetCreateSchema,
  budgetIdSchema,
  budgetUpdateSchema,
} from '@/lib/validation/budgets';

type ServerClient = Awaited<ReturnType<typeof createServerSupabaseClient>>;
type BudgetAction = 'createBudget' | 'updateBudget' | 'deleteBudget';

/** What every budget action returns: the budget it acted on. */
export interface BudgetRef {
  id: string;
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

function succeeded(
  ctx: Context,
  event: string,
  id: string,
): ActionResult<BudgetRef> {
  revalidateForBudgetChange(ctx.userId);
  logger.info(event, {
    requestId: ctx.requestId,
    userId: ctx.userId,
    action: ctx.action,
    outcome: 'success',
  });
  return ok({ id });
}

const fieldError = (field: string, message: string) =>
  fail({ kind: 'validation', fields: { [field]: [message] } });

/** A new budget takes the profile's currency, never the client's. */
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
        'budget.profile_unreadable',
        error?.code ?? 'no_profile',
      ),
    };
  }
  return { value: data.currency };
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

  const currency = await profileCurrency(ctx);
  if ('failure' in currency) return currency.failure;

  const parsed = budgetCreateSchema(currency.value).safeParse(input);
  if (!parsed.success) return validationError(parsed.error);
  const { categoryId, amountMinor, periodStart } = parsed.data;

  const refused = await checkCategory(ctx, categoryId);
  if (refused) return refused;

  const { data, error } = await ctx.supabase
    .from('budgets')
    .insert({
      user_id: ctx.userId,
      category_id: categoryId,
      amount_minor: amountMinor,
      currency: currency.value,
      period: 'monthly',
      period_start: periodStart,
    })
    .select('id')
    .single();
  if (error) return writeFailure(ctx, error, categoryId);
  return succeeded(ctx, 'budget.created', data.id);
}

/**
 * Changes the limit or the category; never the month. The amount is parsed
 * in the budget's own currency, which may differ from the profile's if that
 * changed after the budget was set.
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

  const { data: current, error: readError } = await ctx.supabase
    .from('budgets')
    .select('category_id, currency')
    .eq('id', target.data.id)
    .eq('user_id', ctx.userId)
    .maybeSingle();
  if (readError) {
    return unexpected(ctx, 'budget.read_failed', readError.code);
  }
  if (!current || !isSupportedCurrency(current.currency)) {
    return BUDGET_NOT_FOUND;
  }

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
  return succeeded(ctx, 'budget.updated', id);
}

/** Deletes a budget. Its category and every transaction are untouched. */
export async function deleteBudget(
  input: unknown,
): Promise<ActionResult<BudgetRef>> {
  const started = await start('deleteBudget');
  if ('failure' in started) return started.failure;
  const ctx = started.value;

  const parsed = budgetIdSchema.safeParse(input);
  if (!parsed.success) return validationError(parsed.error);
  const { id } = parsed.data;

  // Scoped by user_id as well as RLS: another user's id deletes nothing and
  // answers like an id that never existed.
  const { data, error } = await ctx.supabase
    .from('budgets')
    .delete()
    .eq('id', id)
    .eq('user_id', ctx.userId)
    .select('id');
  if (error) return unexpected(ctx, 'budget.write_failed', error.code);
  if (data.length !== 1) return BUDGET_NOT_FOUND;
  return succeeded(ctx, 'budget.deleted', id);
}
