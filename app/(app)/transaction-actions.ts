'use server';

// The Add Transaction sheet's Server Action adapters (M3-F01). The sheet is
// global — in the (app) layout — so its adapters live beside the layout.
//
// Each calls the transaction action, which takes the user from the session
// and re-verifies every id, and adapts its envelope into what the form
// renders. These are endpoints a client can call with anything, so the
// input's fields are named one by one; the action's strict schema then
// checks each value.

import {
  DELETE_UNCONFIRMED,
  RESTORE_UNCONFIRMED,
  SAVE_UNCONFIRMED,
  type TransactionRemoveResult,
  type TransactionRestoreResult,
  type TransactionSaveResult,
} from '@/components/transactions/transaction-save-result';
import {
  createTransaction,
  createTransfer,
  deleteTransaction,
  recordRecurringPayment,
  restoreTransaction as restore,
  updateTransaction,
} from '@/lib/server/actions/transactions';
import { recreateInput } from '@/lib/server/queries/transactions';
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

/** The sheet opened from a recurring bill or income (M8-F06). */
export async function recordPayment(input: Input) {
  return toSaveResult(
    await recordRecurringPayment({
      ruleId: input?.['ruleId'],
      occurrenceOn: input?.['occurrenceOn'],
      accountId: input?.['accountId'],
      amount: input?.['amount'],
      currency: input?.['currency'],
      occurredOn: input?.['occurredOn'],
      description: input?.['description'],
      confirmDuplicate: input?.['confirmDuplicate'],
    }),
  );
}

/** The sheet in edit mode (M3-F04). Income or expense only: see M3-B07. */
export async function editTransaction(input: Input) {
  return toSaveResult(
    await updateTransaction({
      id: input?.['id'],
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

/**
 * Deletes a transaction (both legs, for a transfer) and returns what puts it
 * back, for the undo toast. The snapshot is read first, as the same user,
 * through RLS; the delete then re-checks everything itself.
 */
export async function removeTransaction(
  id: unknown,
): Promise<TransactionRemoveResult> {
  if (typeof id !== 'string') return toSaveResult(await deleteTransaction({}));
  const undo = await recreateInput(id);
  const result = await deleteTransaction({ id });
  if (!result.ok) return toSaveResult(result, DELETE_UNCONFIRMED);
  return undo ? { ok: true, undo } : { ok: true };
}

/** The undo toast: the snapshot removeTransaction returned, sent back. */
export async function restoreTransaction(
  snapshot: Input,
): Promise<TransactionRestoreResult> {
  const result = await restore({
    kind: snapshot?.['kind'],
    input: snapshot?.['input'],
    goalLinks: snapshot?.['goalLinks'],
    recurringLink: snapshot?.['recurringLink'],
  });
  if (!result.ok) return toSaveResult(result, RESTORE_UNCONFIRMED);
  return { ok: true, ...result.data };
}

type Refused = Extract<TransactionSaveResult, { ok: false }>;

function toSaveResult(
  result: ActionResult<unknown> & { ok: false },
  unconfirmed?: string,
): Refused;
function toSaveResult(result: ActionResult<unknown>): Refused | { ok: true };
function toSaveResult(
  result: ActionResult<unknown>,
  unconfirmed: string = SAVE_UNCONFIRMED,
): Refused | { ok: true } {
  if (result.ok) return { ok: true };
  const { error } = result;
  switch (error.kind) {
    case 'validation':
      return { ok: false, fields: error.fields };
    case 'not_found':
      return {
        ok: false,
        message:
          error.entity === 'transaction'
            ? "We couldn't find that transaction. It may already have been deleted."
            : error.entity === 'category'
              ? "We couldn't find that category. It may have been deleted. Pick another."
              : error.entity === 'recurring'
                ? "We couldn't find that recurring transaction. It may have been deleted."
                : "We couldn't find that account. It may have been deleted or archived. Pick another.",
      };
    case 'conflict':
      return {
        ok: false,
        message: error.message,
        ...(error.reason === 'occurrence_recorded'
          ? { duplicate: true as const }
          : {}),
      };
    case 'unauthenticated':
      return {
        ok: false,
        message: 'Your session ended. Log in and try again.',
      };
    case 'unconfirmed':
      return { ok: false, message: unconfirmed };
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
