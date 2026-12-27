// The goal form's values and what the action receives (M6-F02). No
// directive, deliberately: the form (client) and the page's Server Action
// adapter (server) both call goalPayload, and a function from a 'use client'
// module cannot be called on the server.

/** What the form edits and sends, as typed. The id is bound by the page. */
export interface GoalFormValues {
  name: string;
  /** Decimal text, e.g. `120,000`. */
  targetAmount: string;
  /** `YYYY-MM-DD`, or empty for no deadline. */
  targetDate: string;
  /** Whole-number text; empty on create means 0. */
  displayOrder: string;
}

export type GoalSaveResult =
  | { ok: true }
  | { ok: false; fields?: Record<string, string[]>; message?: string };

/** `"3"` → 3; blank → unset; anything else → NaN, which the schema refuses. */
function orderNumber(text: string): number | undefined {
  const trimmed = text.trim();
  if (trimmed === '') return undefined;
  return /^\d+$/.test(trimmed) ? Number(trimmed) : Number.NaN;
}

/** The values as the action's schema takes them. */
export function goalPayload(values: GoalFormValues) {
  return {
    name: values.name,
    targetAmount: values.targetAmount,
    targetDate: values.targetDate,
    displayOrder: orderNumber(values.displayOrder),
  };
}

/** The contribution sheet's values, as typed (M6-F03). The goal is bound by the page. */
export interface ContributionFormValues {
  /** Decimal text, e.g. `5,000`. */
  amount: string;
  /** `YYYY-MM-DD`; the sheet starts it at today. */
  occurredOn: string;
  note: string;
  /** The account the money came from; empty: a contribution only. */
  fromAccountId: string;
  /** The account it went into; empty with a source: the goal's own. */
  toAccountId: string;
}

export type ContributionSaveResult =
  | {
      ok: true;
      goalStatus: 'active' | 'paused' | 'achieved' | 'archived' | null;
    }
  | { ok: false; fields?: Record<string, string[]>; message?: string };

/**
 * The money may have been recorded before the answer was lost: check the goal
 * before adding it again, or it counts twice.
 */
export const CONTRIBUTION_UNCONFIRMED =
  "We couldn't confirm that it saved. Check the goal before adding it again, so it isn't counted twice.";

/** The values as addContribution's schema takes them. Blank ids are none. */
export function contributionPayload(
  goalId: string,
  values: ContributionFormValues,
) {
  const id = (text: string) => (text.trim() === '' ? null : text.trim());
  return {
    goalId,
    amount: values.amount,
    occurredOn: values.occurredOn,
    note: values.note,
    accountId: id(values.fromAccountId),
    // Prefilled with the goal's own account, but the field shows only once a
    // source is picked: logging only sends no destination.
    toAccountId:
      values.fromAccountId.trim() === '' ? null : id(values.toAccountId),
  };
}
