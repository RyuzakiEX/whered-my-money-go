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

export interface DemoData {
  readonly anchor: string;
  readonly accounts: readonly DemoAccount[];
  readonly transactions: readonly DemoTransaction[];
}

export const DEMO_SEED: number;
export const DEMO_ACCOUNTS: readonly DemoAccount[];
export function prng(seed: number): () => number;
export function generateDemoData(anchor: string): DemoData;
