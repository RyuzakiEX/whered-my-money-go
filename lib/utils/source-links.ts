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

/** The element id of an event's row on the timeline. */
export function timelineEventAnchor(sourceId: string): string {
  return `event-${sourceId}`;
}

/** A goal's card: `id` is on its heading (components/goals/goal-card.tsx). */
export function goalHref(id: string): string {
  return `/goals#goal-${id}`;
}
