// What a transaction save reports back to the form (M3-F01): success, field
// errors keyed by field, or one message. The app layer adapts the action's
// envelope into this, because components may not import lib/server.

import type { TransactionRecreate } from '@/lib/core/types';

export type TransactionSaveResult =
  | { ok: true }
  | {
      ok: false;
      fields?: Record<string, string[]>;
      message?: string;
      /** The bill has a payment; `message` names it and asks (M8-F06). */
      duplicate?: true;
    };

/** A delete's answer (M3-F04): on success, what undoes it, when known. */
export type TransactionRemoveResult =
  | { ok: true; undo?: TransactionRecreate }
  | { ok: false; fields?: Record<string, string[]>; message?: string };

/**
 * An undo's answer: the row is back. A link is false when the transaction had
 * one that could not be put back with it.
 */
export type TransactionRestoreResult =
  | { ok: true; goalLinked: boolean; recurringLinked: boolean }
  | { ok: false; fields?: Record<string, string[]>; message?: string };

/**
 * A thrown request is not a refusal: the server may have saved the row
 * before the response was lost. Say so, rather than claim nothing changed.
 */
export const SAVE_UNCONFIRMED =
  "We couldn't confirm that saved. Your details are still here; check your transactions before adding it again.";

export const DELETE_UNCONFIRMED =
  "We couldn't confirm the delete. Check your transactions before trying again.";

export const RESTORE_UNCONFIRMED =
  "We couldn't confirm that it's back. Check your transactions before adding it again.";
