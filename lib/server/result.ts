// The result envelope every Server Action returns.
//
// MAY BE IMPORTED BY: lib/server/**, and app/ code that calls actions. A plain
// object, so it survives the RSC boundary where an Error subclass does not.
// Spec: docs/architecture/api-and-data-access.md#the-result-envelope.

import type { z } from 'zod';

export type ActionResult<T> =
  { ok: true; data: T } | { ok: false; error: ActionError };

export type ActionError =
  | { kind: 'validation'; fields: Record<string, string[]> }
  | { kind: 'unauthenticated' }
  // The record is missing OR belongs to another user — deliberately one
  // answer, so ids cannot be probed. There is no `forbidden` kind, so that
  // distinction cannot be returned by accident
  // (docs/architecture/api-and-data-access.md#never-leak-whether-a-record-exists).
  | { kind: 'not_found'; entity: EntityName }
  // The request is well-formed and the record is theirs, but its state
  // forbids the change. `message` names the problem and the way out.
  | { kind: 'conflict'; reason: ConflictReason; message: string }
  // The record is theirs and the request is well-formed, but other data
  // depends on it, so the change would destroy history. Carries what the UI
  // needs to explain the refusal and offer the way out. Nothing was written.
  | {
      kind: 'blocked';
      reason: 'account_has_transactions';
      transactionCount: number;
      suggestion: 'archive';
    }
  // Sign-in and password-reset failures. One kind and one message for every
  // cause — wrong password, unknown email, unconfirmed account — so the
  // response never reveals whether an account exists (M1-B05).
  | { kind: 'auth_failed'; message: string }
  | { kind: 'rate_limited'; retryAfterSeconds: number }
  // The write was sent but its answer never came back, so it may have
  // happened. Never tell the user that nothing was saved: a retry would
  // count the money twice.
  | { kind: 'unconfirmed' }
  | { kind: 'unexpected'; correlationId: string };

/** What a `not_found` was looking for. Grows with each aggregate's actions. */
export type EntityName =
  'account' | 'budget' | 'category' | 'goal' | 'recurring' | 'transaction';

/** Why a `conflict` refused a change. Grows with each aggregate's actions. */
export type ConflictReason =
  | 'account_archived'
  | 'transfer_leg'
  | 'default_category'
  | 'category_in_use'
  | 'period_closed'
  | 'recurring_limit'
  | 'recurring_paid'
  | 'occurrence_recorded'
  | 'recurring_changed';

const CONNECTION_LOST = /^(08[0-9A-Z]{3}|40003|57P0[1-3]|PGRST00\d)$/;
const REFUSED = /^([0-9A-Z]{5}|PGRST\d+)$/;

/**
 * Whether a failed write may have happened anyway. A refusal carries the
 * database's code (five characters) or PostgREST's; a lost connection (status
 * 0) or a gateway's own error page carries neither. A few codes report a
 * connection that broke mid-request, possibly after the commit was sent, so
 * they settle nothing: PostgREST's PGRST00x group, SQLSTATE class 08, 40003
 * and the server-shutdown codes.
 */
export function outcomeUnknown(
  error: { readonly code?: string | null },
  status: number,
): boolean {
  if (status === 0) return true;
  const code = error.code ?? '';
  return CONNECTION_LOST.test(code) || !REFUSED.test(code);
}

export function ok<T>(data: T): ActionResult<T> {
  return { ok: true, data };
}

export function fail(error: ActionError): ActionResult<never> {
  return { ok: false, error };
}

/** Zod issues as `{ field: [messages] }`, the shape a form renders inline. */
export function validationError(error: z.ZodError): ActionResult<never> {
  const fields: Record<string, string[]> = {};
  for (const issue of error.issues) {
    const key = issue.path.length > 0 ? issue.path.map(String).join('.') : '_';
    (fields[key] ??= []).push(issue.message);
  }
  return fail({ kind: 'validation', fields });
}
