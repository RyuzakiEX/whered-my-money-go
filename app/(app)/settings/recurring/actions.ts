'use server';

// The recurring page's Server Action adapters (M8-F04). Each calls the
// recurring action, which takes the user from the session, re-checks
// ownership, and parses with its own strict schema, and adapts its envelope
// into what the page renders.

import {
  RECURRING_UNCONFIRMED,
  recurringPayload,
  type RecurringActionResult,
  type RecurringFormValues,
  type RecurringSaveResult,
} from '@/components/recurring/recurring-values';
import {
  createRecurring,
  deleteRecurring,
  pauseRecurring,
  resumeRecurring,
  updateRecurring,
} from '@/lib/server/actions/recurring';
import type { ActionResult } from '@/lib/server/result';

/**
 * The form's fields, named one by one. These are endpoints a client can call
 * with anything: what is not text becomes blank, for the schema to refuse.
 */
function formFields(values: RecurringFormValues | null | undefined) {
  const text = (value: unknown) => (typeof value === 'string' ? value : '');
  return recurringPayload({
    type: text(values?.type) as RecurringFormValues['type'],
    amount: text(values?.amount),
    accountId: text(values?.accountId),
    currency: text(values?.currency),
    categoryId: text(values?.categoryId),
    description: text(values?.description),
    frequency: text(values?.frequency) as RecurringFormValues['frequency'],
    startOn: text(values?.startOn),
    endOn: text(values?.endOn),
  });
}

export async function create(
  values: RecurringFormValues,
): Promise<RecurringSaveResult> {
  return toSaveResult(await createRecurring(formFields(values)));
}

/** Edit, with the id bound by the page. */
export async function update(
  id: string,
  values: RecurringFormValues,
): Promise<RecurringSaveResult> {
  return toSaveResult(await updateRecurring({ id, ...formFields(values) }));
}

export async function pause(id: string): Promise<RecurringActionResult> {
  return toActionResult(await pauseRecurring({ id }));
}

export async function resume(id: string): Promise<RecurringActionResult> {
  return toActionResult(await resumeRecurring({ id }));
}

export async function remove(id: string): Promise<RecurringActionResult> {
  return toActionResult(await deleteRecurring({ id }));
}

/** Field errors stay keyed by field; anything else is one message. */
function toSaveResult(result: ActionResult<unknown>): RecurringSaveResult {
  if (!result.ok && result.error.kind === 'validation') {
    return { ok: false, fields: result.error.fields };
  }
  return toActionResult(result);
}

function toActionResult(result: ActionResult<unknown>): RecurringActionResult {
  return result.ok
    ? { ok: true }
    : { ok: false, message: messageOf(result.error) };
}

function messageOf(
  error: Extract<ActionResult<unknown>, { ok: false }>['error'],
): string {
  switch (error.kind) {
    case 'validation':
      return (
        Object.values(error.fields).flat()[0] ??
        "That didn't work. Refresh and try again."
      );
    case 'not_found': {
      const what =
        error.entity === 'account' || error.entity === 'category'
          ? error.entity
          : 'recurring transaction';
      return `We couldn't find that ${what}. It may have been deleted in another tab. Refresh to see the latest.`;
    }
    case 'conflict':
      return error.message;
    case 'unauthenticated':
      return 'Your session ended. Log in and try again.';
    case 'unexpected':
      return `Something went wrong on our side. Try again, and if it keeps happening, mention code ${error.correlationId}.`;
    case 'unconfirmed':
      return RECURRING_UNCONFIRMED;
    case 'blocked':
    case 'auth_failed':
    case 'rate_limited':
      return "That didn't work. Refresh and try again.";
  }
}
