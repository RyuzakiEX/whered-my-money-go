'use server';

// The goals page's Server Action adapters (M6-F02). Each calls the goal
// action, which takes the user from the session, re-checks ownership, and
// parses with its own strict schema, and adapts its envelope into what the
// goal UI renders.

import type { DeleteGoalResult } from '@/components/goals/delete-goal-button';
import {
  goalPayload,
  type GoalFormValues,
  type GoalSaveResult,
} from '@/components/goals/goal-values';
import { createGoal, deleteGoal, updateGoal } from '@/lib/server/actions/goals';
import type { ActionResult } from '@/lib/server/result';

/**
 * The form's fields, named one by one. These are endpoints a client can call
 * with anything, so client input is never spread into what the action sees;
 * the action's strict schema then checks each value.
 */
function formFields(values: GoalFormValues | null | undefined) {
  // Typed as strings, but sent by a client: anything else becomes blank, which
  // the schema then refuses or reads as "none", rather than throwing here.
  const text = (value: unknown) => (typeof value === 'string' ? value : '');
  return goalPayload({
    name: text(values?.name),
    targetAmount: text(values?.targetAmount),
    targetDate: text(values?.targetDate),
    displayOrder: text(values?.displayOrder),
  });
}

export async function create(values: GoalFormValues): Promise<GoalSaveResult> {
  return toSaveResult(await createGoal(formFields(values)));
}

/** Edit, with the id bound by the page. A blank priority is the top, 0. */
export async function update(
  id: string,
  values: GoalFormValues,
): Promise<GoalSaveResult> {
  const fields = formFields(values);
  return toSaveResult(
    await updateGoal({
      id,
      ...fields,
      displayOrder: fields.displayOrder ?? 0,
    }),
  );
}

export async function remove(id: string): Promise<DeleteGoalResult> {
  const result = await deleteGoal({ id });
  return result.ok ? { ok: true } : { ok: false, message: messageOf(result) };
}

/** Field errors stay keyed by field; anything else is one message. */
function toSaveResult(result: ActionResult<unknown>): GoalSaveResult {
  if (result.ok) return { ok: true };
  if (result.error.kind === 'validation') {
    return { ok: false, fields: result.error.fields };
  }
  return { ok: false, message: messageOf(result) };
}

function messageOf(result: ActionResult<unknown> & { ok: false }): string {
  const { error } = result;
  switch (error.kind) {
    case 'validation':
      return (
        Object.values(error.fields).flat()[0] ??
        "That didn't work. Refresh and try again."
      );
    case 'not_found':
      return "We couldn't find that goal. It may have been deleted in another tab. Refresh to see the latest.";
    case 'conflict':
      return error.message;
    case 'unauthenticated':
      return 'Your session ended. Log in and try again.';
    case 'unexpected':
      return `Something went wrong on our side. Try again, and if it keeps happening, mention code ${error.correlationId}.`;
    case 'blocked':
    case 'auth_failed':
    case 'rate_limited':
      return "That didn't work. Refresh and try again.";
  }
}
