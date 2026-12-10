// Types for generate.mjs, so the unit tests read it type-checked.

export interface DemoAccount {
  readonly key: string;
  readonly name: string;
  readonly type: 'cash' | 'bank' | 'ewallet' | 'credit_card' | 'savings';
  readonly openingBalanceMinor: number;
  readonly excludeFromSafeToSpend?: boolean;
}

export interface DemoTransaction {
  readonly type: 'income' | 'expense' | 'transfer';
  /** An account `key`. */
  readonly account: string;
  /** `[name, type]` of a default category, or null. */
  readonly category: readonly [string, 'income' | 'expense'] | null;
  readonly amountMinor: number;
  readonly occurredOn: string;
  readonly description: string | null;
  readonly transferGroupId: string | null;
  readonly transferDirection: 'out' | 'in' | null;
}

export interface DemoBudget {
  /** `[name, type]` of a default expense category. */
  readonly category: readonly [string, 'expense'];
  readonly amountMinor: number;
  /** The first day of the budgeted month. */
  readonly periodStart: string;
}

export interface DemoData {
  readonly anchor: string;
  readonly accounts: readonly DemoAccount[];
  readonly transactions: readonly DemoTransaction[];
  readonly budgets: readonly DemoBudget[];
}

export const DEMO_SEED: number;
export const DEMO_ACCOUNTS: readonly DemoAccount[];
export const DEMO_BUDGETS: readonly Omit<DemoBudget, 'periodStart'>[];
export function prng(seed: number): () => number;
export function generateDemoData(anchor: string): DemoData;
