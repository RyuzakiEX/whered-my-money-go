// What copying last month's budgets reports back to the budget UI. The page
// adapts the action's envelope into this (app/(app)/budget/actions.ts),
// because components may not import lib/server.

export type CopyBudgetsResult =
  | { ok: true; copied: number; skipped: number }
  | { ok: false; message: string };

/**
 * A thrown request is not a refusal: the server may have done the work. Say
 * so, rather than claim nothing changed.
 */
export const COPY_UNCONFIRMED_MESSAGE =
  "We couldn't confirm that with the server. Refresh to see where things stand.";

/** The success toast, from the counts the action returned. */
export function copiedMessage(
  result: { copied: number; skipped: number },
  fromMonth: string,
): string {
  const { copied, skipped } = result;
  if (copied === 0 && skipped === 0) {
    return `${fromMonth} had no budgets to copy.`;
  }
  if (copied === 0) {
    return `Nothing new to copy: ${fromMonth}'s categories already have budgets here, or can't take one any more.`;
  }
  const noun = copied === 1 ? 'budget' : 'budgets';
  const tail =
    skipped === 0
      ? ''
      : ` Skipped ${String(skipped)} already set here or no longer budgetable.`;
  return `Copied ${String(copied)} ${noun} from ${fromMonth}.${tail}`;
}
