// Where a figure's line leads: the record it came from. Framework-free, so
// any component may use it.

import { filtersToSearch } from '@/lib/validation/transaction-filters';

/** The element id of a transaction's row in a list. */
export function transactionAnchor(id: string): string {
  return `transaction-${id}`;
}

/**
 * A transaction has no page of its own: its record is its row, with its edit
 * and delete menu. This opens the list on that one day, at that row, which
 * the list then marks.
 */
export function transactionHref(id: string, date: string): string {
  return `/transactions${filtersToSearch({ range: 'custom', from: date, to: date })}#${transactionAnchor(id)}`;
}

/** The element id of a rule's row in Settings > Recurring. */
export function recurringAnchor(ruleId: string): string {
  return `recurring-${ruleId}`;
}

/** A rule's row: the list has every one, paused and finished included. */
export function recurringHref(ruleId: string): string {
  return `/settings/recurring#${recurringAnchor(ruleId)}`;
}

/** What an event on the timeline came from: a transaction, or a rule. */
export function timelineEventHref(event: {
  readonly sourceKind: 'scheduled' | 'recurring';
  readonly sourceId: string;
  readonly date: string;
  readonly recurringTransactionId: string | null;
}): string {
  if (event.sourceKind === 'scheduled') {
    return transactionHref(event.sourceId, event.date);
  }
  return event.recurringTransactionId
    ? recurringHref(event.recurringTransactionId)
    : '/settings/recurring';
}

/** A goal's card: `id` is on its heading (components/goals/goal-card.tsx). */
export function goalHref(id: string): string {
  return `/goals#goal-${id}`;
}
