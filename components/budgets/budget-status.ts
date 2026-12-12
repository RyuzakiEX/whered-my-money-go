// How each budget status looks and reads (M5-F01). The mapping onto the three
// status colours is a budget-UI decision (frontend-architecture.md#design-tokens).
// Colour is never the only signal: every status also has its words.

import type { BudgetStatus } from '@/lib/core/types';

export const BUDGET_STATUS_LABEL: Readonly<Record<BudgetStatus, string>> = {
  on_track: 'On track',
  at_risk: 'Getting close',
  // V2's projected band; the MVP never returns it.
  over: 'Heading over',
  exceeded: 'Over budget',
};

/** Text and bar classes per status, on the semantic status tokens. */
export const BUDGET_STATUS_TONE: Readonly<
  Record<BudgetStatus, { text: string; bar: string }>
> = {
  on_track: { text: 'text-status-green', bar: 'bg-status-green' },
  at_risk: { text: 'text-status-amber', bar: 'bg-status-amber' },
  over: { text: 'text-status-amber', bar: 'bg-status-amber' },
  exceeded: { text: 'text-status-red', bar: 'bg-status-red' },
};
