// The live smoke account's fixed dataset (M9-B09). Shared by the seed
// (run.mjs) and the smoke spec, which asserts these exact figures.
//
// Dated in the past on purpose: "this month" on the dashboard stays empty,
// so the figures never depend on the day the test runs.

export const SMOKE_EMAIL = 'smoke-test@example.com';

export const SMOKE_ACCOUNT = {
  name: 'Smoke Wallet',
  type: 'cash',
  openingBalanceMinor: 100_000, // ₱1,000.00
};

export const SMOKE_TRANSACTIONS = [
  {
    type: 'income',
    amountMinor: 50_000, // ₱500.00
    occurredOn: '2026-01-15',
    description: 'Smoke income',
  },
  {
    type: 'expense',
    amountMinor: 12_050, // ₱120.50
    occurredOn: '2026-01-15',
    description: 'Smoke expense',
  },
];

/** Opening + income − expense, written out: ₱1,379.50. */
export const SMOKE_BALANCE_MINOR = 137_950;

/** The description of the row a run adds and deletes again. */
export const SMOKE_TEMP_DESCRIPTION = 'Smoke temporary';
