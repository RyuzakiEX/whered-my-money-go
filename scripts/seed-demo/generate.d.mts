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
  /** The `key` of the recurring rule it settles, and which occurrence. */
  readonly rule: string | null;
  readonly occurrenceOn: string | null;
}

export interface DemoRule {
  readonly key: string;
  readonly type: 'income' | 'expense';
  /** An account `key`. */
  readonly account: string;
  readonly category: readonly [string, 'income' | 'expense'];
  readonly amountMinor: number;
  readonly description: string;
  readonly frequency: 'monthly';
  readonly startOn: string;
  readonly nextOn: string;
}

export interface DemoBudget {
  /** `[name, type]` of a default expense category. */
  readonly category: readonly [string, 'expense'];
  readonly amountMinor: number;
  /** The first day of the budgeted month. */
  readonly periodStart: string;
}

export interface DemoGoalContribution {
  readonly amountMinor: number;
  readonly occurredOn: string;
}

export interface DemoGoal {
  readonly name: string;
  readonly targetAmountMinor: number;
  /** An account `key`, or null. */
  readonly account: string | null;
  readonly targetDate: string | null;
  readonly contributions: readonly DemoGoalContribution[];
}

export interface DemoData {
  readonly anchor: string;
  readonly accounts: readonly DemoAccount[];
  readonly rules: readonly DemoRule[];
  readonly transactions: readonly DemoTransaction[];
  readonly budgets: readonly DemoBudget[];
  readonly goals: readonly DemoGoal[];
}

export const DEMO_SEED: number;
export const DEMO_ACCOUNTS: readonly DemoAccount[];
export const DEMO_RULES: readonly (Omit<
  DemoRule,
  'frequency' | 'startOn' | 'nextOn'
> & { readonly day: number })[];
export const DEMO_BUDGETS: readonly Omit<DemoBudget, 'periodStart'>[];
export const DEMO_GOALS: readonly {
  readonly name: string;
  readonly targetAmountMinor: number;
  readonly account: string | null;
  readonly monthsAhead: number | null;
  readonly monthlyMinor: number;
  readonly monthsContributed: number;
}[];
export function prng(seed: number): () => number;
export function generateDemoData(anchor: string): DemoData;
