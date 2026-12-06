'use server';

// The Add Transaction sheet's Server Action adapters (M3-F01). The sheet is
// global — in the (app) layout — so its adapters live beside the layout.
//
// Each calls the transaction action, which takes the user from the session
// and re-verifies every id, and adapts its envelope into what the form
// renders. These are endpoints a client can call with anything, so the
// input's fields are named one by one; the action's strict schema then
// checks each value.

import type { TransactionSaveResult } from '@/components/transactions/transaction-save-result';
import {
  createTransaction,
  createTransfer,
} from '@/lib/server/actions/transactions';
import type { ActionResult } from '@/lib/server/result';

type Input = Record<string, unknown> | null | undefined;

export async function addTransaction(input: Input) {
  return toSaveResult(
    await createTransaction({
      accountId: input?.['accountId'],
      type: input?.['type'],
      categoryId: input?.['categoryId'],
      amount: input?.['amount'],
      currency: input?.['currency'],
      occurredOn: input?.['occurredOn'],
      description: input?.['description'],
    }),
  );
}

export async function addTransfer(input: Input) {
  return toSaveResult(
    await createTransfer({
      fromAccountId: input?.['fromAccountId'],
      toAccountId: input?.['toAccountId'],
      amount: input?.['amount'],
      currency: input?.['currency'],
      occurredOn: input?.['occurredOn'],
      description: input?.['description'],
    }),
  );
}

function toSaveResult(result: ActionResult<unknown>): TransactionSaveResult {
  if (result.ok) return { ok: true };
  const { error } = result;
  switch (error.kind) {
    case 'validation':
      return { ok: false, fields: error.fields };
    case 'not_found':
      return {
        ok: false,
        message:
          error.entity === 'category'
            ? "We couldn't find that category. It may have been deleted. Pick another."
            : "We couldn't find that account. It may have been deleted or archived. Pick another.",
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
        message: `Something went wrong on our side. Nothing was saved. Try again, and if it keeps happening, mention code ${error.correlationId}.`,
      };
    case 'blocked':
    case 'auth_failed':
    case 'rate_limited':
      return { ok: false, message: "That didn't save. Try again." };
  }
}
