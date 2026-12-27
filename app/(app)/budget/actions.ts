'use server';

// The budget page's Server Action adapters (M5-F01). Each calls the budget
// action, which takes the user from the session, re-checks the period
// window and ownership, and adapts its envelope into what the budget UI
// renders.

import type {
  BudgetFormValues,
  BudgetSaveResult,
} from '@/components/budgets/budget-form';
import type { CopyBudgetsResult } from '@/components/budgets/copy-result';
import type { DeleteBudgetResult } from '@/components/budgets/delete-budget-button';
import {
  copyBudgetsFromPeriod,
  createBudget,
  deleteBudget,
  updateBudget,
} from '@/lib/server/actions/budgets';
import type { ActionResult } from '@/lib/server/result';

/**
 * The form's fields, named one by one. These are endpoints a client can call
 * with anything, so client input is never spread into what the action sees;
 * the action's strict schema then checks each value.
 */
function formFields(values: BudgetFormValues | null | undefined) {
  return { categoryId: values?.categoryId, amount: values?.amount };
}

/** Create, for the month the page is showing. */
export async function create(
  periodStart: string,
  values: BudgetFormValues,
): Promise<BudgetSaveResult> {
  return toSaveResult(
    await createBudget({ ...formFields(values), periodStart }),
  );
}

/** Edit, with the id bound by the page. */
export async function update(
  id: string,
  values: BudgetFormValues,
): Promise<BudgetSaveResult> {
  return toSaveResult(await updateBudget({ id, ...formFields(values) }));
}

export async function remove(id: string): Promise<DeleteBudgetResult> {
  const result = await deleteBudget({ id });
  return result.ok ? { ok: true } : { ok: false, message: messageOf(result) };
}

/** Field errors stay keyed by field; anything else is one message. */
function toSaveResult(result: ActionResult<unknown>): BudgetSaveResult {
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
      return error.entity === 'category'
        ? "We couldn't find that category. It may have been deleted in another tab. Refresh to see the latest."
        : "We couldn't find that budget. It may have been deleted in another tab. Refresh to see the latest.";
    case 'conflict':
      return error.message;
    case 'unauthenticated':
      return 'Your session ended. Log in and try again.';
    case 'unexpected':
      return `Something went wrong on our side. Try again, and if it keeps happening, mention code ${error.correlationId}.`;
    case 'blocked':
    case 'auth_failed':
    case 'rate_limited':
    case 'unconfirmed':
      return "That didn't work. Refresh and try again.";
  }
}

/**
 * Copy one month's budgets into another. The periods come from the client,
 * like any Server Action argument; the action's schema and period window
 * decide whether they are allowed.
 */
export async function copyBudgets(
  fromPeriodStart: string,
  toPeriodStart: string,
): Promise<CopyBudgetsResult> {
  const result = await copyBudgetsFromPeriod({
    fromPeriodStart,
    toPeriodStart,
  });
  if (result.ok) return { ok: true, ...result.data };
  return { ok: false, message: messageOf(result) };
}
