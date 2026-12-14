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
