// Types for data.mjs.

export const SMOKE_EMAIL: string;
export const SMOKE_ACCOUNT: {
  readonly name: string;
  readonly type: 'cash';
  readonly openingBalanceMinor: number;
};
export const SMOKE_TRANSACTIONS: readonly {
  readonly type: 'income' | 'expense';
  readonly amountMinor: number;
  readonly occurredOn: string;
  readonly description: string;
}[];
export const SMOKE_BALANCE_MINOR: number;
export const SMOKE_TEMP_DESCRIPTION: string;
