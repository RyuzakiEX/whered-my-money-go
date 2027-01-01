// Token → chart colour mapping (docs/architecture/frontend-architecture.md
// #chart-isolation). Charts read the semantic CSS variables, never a hex
// value, so both themes and the AA-tested palette apply without a branch.

export const chartColors = {
  income: 'var(--color-income)',
  expense: 'var(--color-expense)',
  balance: 'var(--color-foreground)',
  /** Marked, not alarming: amber, never red. */
  shortfall: 'var(--color-status-amber)',
  grid: 'var(--color-border)',
  axis: 'var(--color-muted-foreground)',
} as const;
