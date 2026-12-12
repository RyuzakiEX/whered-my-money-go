'use server';

// The budget page's Server Action adapters (M5-F01). Each calls the budget
// action, which takes the user from the session, re-checks the period
// window and ownership, and adapts its envelope into what the budget UI
// renders.

import type { CopyBudgetsResult } from '@/components/budgets/copy-result';
import { copyBudgetsFromPeriod } from '@/lib/server/actions/budgets';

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
  const { error } = result;
  switch (error.kind) {
    case 'validation':
      return {
        ok: false,
        message:
          Object.values(error.fields).flat()[0] ??
          "That month can't take budgets. Refresh and try again.",
      };
    case 'conflict':
      return { ok: false, message: error.message };
    case 'unauthenticated':
      return {
        ok: false,
        message: 'Your session ended. Log in and try again.',
      };
    case 'unexpected':
      return {
        ok: false,
        message: `Something went wrong on our side. Try again, and if it keeps happening, mention code ${error.correlationId}.`,
      };
    case 'not_found':
    case 'blocked':
    case 'auth_failed':
    case 'rate_limited':
      return { ok: false, message: "That didn't work. Refresh and try again." };
  }
}
