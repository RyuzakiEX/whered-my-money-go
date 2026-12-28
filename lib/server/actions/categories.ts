'use server';

// Category Server Actions (M3-B08).
//
// MAY BE IMPORTED BY: Settings > Categories (M3-F05).
//
// Each action follows the documented order: the user from the SESSION, then
// the input, then an ownership re-check, then the write
// (docs/architecture/api-and-data-access.md#server-actions). Another user's
// category answers `not_found`, exactly like an id that never existed, so ids
// cannot be probed. Every write is also scoped by user_id.
//
// The rules (data-model.md#categories):
//   - A default category (seeded on sign-up) cannot be deleted. Enforced here
//     only: it protects the user's starting set, not a figure, and deleting
//     one through the API just uncategorises the user's own transactions.
//   - Deleting a user-created category uncategorises its transactions
//     (`on delete set null`). Nothing else about them changes.
//   - A category's type cannot change once a transaction or a budget uses
//     it: that would move those transactions to the other side of the ledger,
//     or leave a budget counting income. Checked here for the explanation,
//     and by the categories_type_locked_when_used trigger for every other
//     writer and for a race.
//
// Writes name every column. Client input is never spread into a row.

import { SessionError, sessionUserId } from '@/lib/server/auth/session';
import { revalidateForCategoryChange } from '@/lib/server/cache/revalidate';
import { logger, newRequestId } from '@/lib/server/logger';
import {
  fail,
  ok,
  validationError,
  type ActionResult,
} from '@/lib/server/result';
import { createServerSupabaseClient } from '@/lib/server/supabase/server';
import type { CategoryType } from '@/lib/core/types';
import {
  CATEGORY_MESSAGES,
  categoryCreateSchema,
  categoryIdSchema,
  categoryUpdateSchema,
} from '@/lib/validation/categories';

type ServerClient = Awaited<ReturnType<typeof createServerSupabaseClient>>;
type CategoryAction = 'createCategory' | 'updateCategory' | 'deleteCategory';

/** What every category action returns: the category it acted on. */
export interface CategoryRef {
  id: string;
}

/** A step either produces its value or the envelope to return instead. */
type Step<T> = { value: T } | { failure: ActionResult<never> };

const NOT_FOUND = fail({ kind: 'not_found', entity: 'category' });

/** The request-scoped context every action starts from. */
interface Context {
  supabase: ServerClient;
  requestId: string;
  action: CategoryAction;
  userId: string;
}

/**
 * Logs an infrastructure failure and answers with a correlation id only.
 * Never the driver's message, and never a name beside the user id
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

/** Step 1: the session's user. */
async function start(action: CategoryAction): Promise<Step<Context>> {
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
    return { failure: unexpected(base, 'category.auth_failed', error.code) };
  }
  if (!userId) return { failure: fail({ kind: 'unauthenticated' }) };
  return { value: { ...base, userId } };
}

function succeeded(
  ctx: Context,
  event: string,
  id: string,
): ActionResult<CategoryRef> {
  revalidateForCategoryChange(ctx.userId);
  logger.info(event, {
    requestId: ctx.requestId,
    userId: ctx.userId,
    action: ctx.action,
    outcome: 'success',
  });
  return ok({ id });
}

/**
 * The ownership re-check: the category as this user can see it. A missing
 * category and another user's answer the same `not_found`.
 */
async function ownedCategory(
  ctx: Context,
  id: string,
): Promise<Step<{ type: CategoryType; is_default: boolean }>> {
  const { data, error } = await ctx.supabase
    .from('categories')
    .select('type, is_default')
    .eq('id', id)
    .eq('user_id', ctx.userId)
    .maybeSingle();
  if (error) {
    return { failure: unexpected(ctx, 'category.read_failed', error.code) };
  }
  return data ? { value: data } : { failure: NOT_FOUND };
}

/**
 * The field error for a name that collides, ignoring case, with another of
 * the user's categories of the same type, naming the existing one as the user
 * wrote it. Compared here rather than with ILIKE, where `%`, `_`, and (in
 * PostgREST) `*` are wildcards that could name the wrong category.
 */
async function nameTaken(
  ctx: Context,
  name: string,
  type: CategoryType,
): Promise<ActionResult<never>> {
  const { data } = await ctx.supabase
    .from('categories')
    .select('name')
    .eq('user_id', ctx.userId)
    .eq('type', type);
  const wanted = name.toLowerCase();
  const existing = data?.find((row) => row.name.toLowerCase() === wanted);
  return fail({
    kind: 'validation',
    fields: {
      name: [CATEGORY_MESSAGES.nameTaken(existing?.name ?? name, type)],
    },
  });
}

// The unique index's name is in a 23505's message; a 23514 from a trigger
// carries its constraint in a field PostgREST does not return, so the
// trigger's own message text identifies it.
const isUniqueName = (error: { code: string; message: string }) =>
  error.code === '23505' && error.message.includes('categories_unique_name');
const isTypeLocked = (error: { code: string; message: string }) =>
  error.code === '23514' &&
  error.message.includes('category type cannot change');
// The trigger's budget branch (M5-B01) names budgets in its message.
const isTypeLockedByBudget = (error: { code: string; message: string }) =>
  isTypeLocked(error) && error.message.includes('budgets use it');
// And its recurring-rule half (M8-B04) names the rules.
const isTypeLockedByRule = (error: { code: string; message: string }) =>
  isTypeLocked(error) && error.message.includes('recurring rules use it');

const typeLocked = (type: CategoryType) =>
  fail({
    kind: 'conflict',
    reason: 'category_in_use',
    message: CATEGORY_MESSAGES.typeLocked(type),
  });

const typeLockedByBudget = (type: CategoryType) =>
  fail({
    kind: 'conflict',
    reason: 'category_in_use',
    message: CATEGORY_MESSAGES.typeLockedByBudget(type),
  });

const typeLockedByRule = (type: CategoryType) =>
  fail({
    kind: 'conflict',
    reason: 'category_in_use',
    message: CATEGORY_MESSAGES.typeLockedByRule(type),
  });

export async function createCategory(
  input: unknown,
): Promise<ActionResult<CategoryRef>> {
  const started = await start('createCategory');
  if ('failure' in started) return started.failure;
  const ctx = started.value;

  const parsed = categoryCreateSchema.safeParse(input);
  if (!parsed.success) return validationError(parsed.error);
  const { name, type, color, icon } = parsed.data;

  const { data, error } = await ctx.supabase
    .from('categories')
    .insert({
      user_id: ctx.userId,
      name,
      type,
      // Omitted, the column default (slate) applies.
      ...(color === undefined ? {} : { color }),
      icon,
      // Only the sign-up seed creates a default category.
      is_default: false,
    })
    .select('id')
    .single();
  if (error) {
    if (isUniqueName(error)) return nameTaken(ctx, name, type);
    return unexpected(ctx, 'category.write_failed', error.code);
  }
  return succeeded(ctx, 'category.created', data.id);
}

/**
 * Renames, recolours, re-icons, and — while no transaction uses it — changes
 * the type. Default categories may be edited like any other; only deleting
 * one is refused.
 */
export async function updateCategory(
  input: unknown,
): Promise<ActionResult<CategoryRef>> {
  const started = await start('updateCategory');
  if ('failure' in started) return started.failure;
  const ctx = started.value;

  const parsed = categoryUpdateSchema.safeParse(input);
  if (!parsed.success) return validationError(parsed.error);
  const { id, name, type, color, icon } = parsed.data;

  const owned = await ownedCategory(ctx, id);
  if ('failure' in owned) return owned.failure;
  const current = owned.value;

  if (type !== current.type) {
    // Counted as the user: the cross-table insert policy lets only the
    // category's owner file transactions under it, so this is the whole count.
    const { count, error } = await ctx.supabase
      .from('transactions')
      .select('id', { count: 'exact', head: true })
      .eq('category_id', id)
      .eq('user_id', ctx.userId);
    if (error) return unexpected(ctx, 'category.read_failed', error.code);
    if ((count ?? 0) > 0) return typeLocked(current.type);

    // Budgets lock the type too (M5-B01): a budget is for an expense category,
    // and changing it would leave the budget counting income.
    const budgets = await ctx.supabase
      .from('budgets')
      .select('id', { count: 'exact', head: true })
      .eq('category_id', id)
      .eq('user_id', ctx.userId);
    if (budgets.error) {
      return unexpected(ctx, 'category.read_failed', budgets.error.code);
    }
    if ((budgets.count ?? 0) > 0) return typeLockedByBudget(current.type);
  }

  const { data, error } = await ctx.supabase
    .from('categories')
    .update({
      name,
      type,
      // Omitted, the colour stays as it is.
      ...(color === undefined ? {} : { color }),
      icon,
    })
    .eq('id', id)
    .eq('user_id', ctx.userId)
    .select('id');
  if (error) {
    if (isUniqueName(error)) return nameTaken(ctx, name, type);
    // A transaction was filed under it between the count and the write; the
    // trigger refused the change, as the count would have.
    if (isTypeLockedByBudget(error)) return typeLockedByBudget(current.type);
    if (isTypeLockedByRule(error)) return typeLockedByRule(current.type);
    if (isTypeLocked(error)) return typeLocked(current.type);
    return unexpected(ctx, 'category.write_failed', error.code);
  }
  // Deleted between the re-check and the write.
  if (data.length !== 1) return NOT_FOUND;
  return succeeded(ctx, 'category.updated', id);
}

/**
 * Deletes a user-created category. Its transactions stay, uncategorised: the
 * foreign key's `on delete set null` clears their category_id in the same
 * statement, so the ledger's amounts, dates, and accounts are untouched. How
 * many will be affected comes from listCategories, shown before the user
 * confirms (M3-F05).
 */
export async function deleteCategory(
  input: unknown,
): Promise<ActionResult<CategoryRef>> {
  const started = await start('deleteCategory');
  if ('failure' in started) return started.failure;
  const ctx = started.value;

  const parsed = categoryIdSchema.safeParse(input);
  if (!parsed.success) return validationError(parsed.error);
  const { id } = parsed.data;

  const owned = await ownedCategory(ctx, id);
  if ('failure' in owned) return owned.failure;
  if (owned.value.is_default) {
    logger.info('category.delete_refused', {
      requestId: ctx.requestId,
      userId: ctx.userId,
      action: ctx.action,
      outcome: 'failure',
    });
    return fail({
      kind: 'conflict',
      reason: 'default_category',
      message: CATEGORY_MESSAGES.defaultUndeletable,
    });
  }

  const { data, error } = await ctx.supabase
    .from('categories')
    .delete()
    .eq('id', id)
    .eq('user_id', ctx.userId)
    // The re-check above, held at the write too.
    .eq('is_default', false)
    .select('id');
  if (error) return unexpected(ctx, 'category.write_failed', error.code);
  // Deleted between the re-check and the write.
  if (data.length !== 1) return NOT_FOUND;
  return succeeded(ctx, 'category.deleted', id);
}
