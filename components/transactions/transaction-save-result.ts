// What a transaction save reports back to the form (M3-F01): success, field
// errors keyed by field, or one message. The app layer adapts the action's
// envelope into this, because components may not import lib/server.

export type TransactionSaveResult =
  | { ok: true }
  | { ok: false; fields?: Record<string, string[]>; message?: string };

/**
 * A thrown request is not a refusal: the server may have saved the row
 * before the response was lost. Say so, rather than claim nothing changed.
 */
export const SAVE_UNCONFIRMED =
  "We couldn't confirm that saved. Your details are still here; check your transactions before adding it again.";
