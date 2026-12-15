/**
 * The canonical Safe to Spend fixtures of
 * docs/domain/safe-to-spend.md#canonical-unit-test-fixture. Spec §9's worked
 * example and its companions: none may be adjusted to fit an implementation.
 * Amounts are integer minor units (centavos); dates are `YYYY-MM-DD`.
 */

import { computePlannedSavings } from '@/lib/core/goals';
import type {
  SafeToSpendAccount,
  SafeToSpendInput,
  ScheduledItem,
} from '@/lib/core/safe-to-spend';
import type { PlannedSavingsEntry } from '@/lib/core/types';

export const TODAY = '2026-09-09';
export const PERIOD_END = '2026-09-30';

export function account(
  overrides: Partial<SafeToSpendAccount> = {},
): SafeToSpendAccount {
  return {
    id: 'acct-cash',
    name: 'Cash',
    type: 'cash',
    currency: 'PHP',
    balanceMinor: 0,
    excludeFromSafeToSpend: false,
    archivedAt: null,
    ...overrides,
  };
}

export function scheduled(
  overrides: Partial<ScheduledItem> = {},
): ScheduledItem {
  return {
    id: 'txn-1',
    label: 'Item',
    date: '2026-09-20',
    amountMinor: 100_000,
    currency: 'PHP',
    direction: 'out',
    isDebtPayment: false,
    sourceKind: 'transaction',
    ...overrides,
  };
}

export function plannedEntry(
  overrides: Partial<PlannedSavingsEntry> = {},
): PlannedSavingsEntry {
  return {
    goalId: 'goal-1',
    goalName: 'Goal',
    effectiveMonthlyTargetMinor: 0,
    contributedThisPeriodMinor: 0,
    plannedMinor: 0,
    ...overrides,
  };
}

export function input(
  overrides: Partial<SafeToSpendInput> = {},
): SafeToSpendInput {
  return {
    today: TODAY,
    horizon: { from: TODAY, to: PERIOD_END },
    currency: 'PHP',
    accounts: [],
    scheduled: [],
    plannedSavings: [],
    receivedIncomeThisPeriodMinor: 0,
    ...overrides,
  };
}

/**
 * Spec §9's Emergency Fund line, produced by M6-B05's computePlannedSavings
 * and passed through unchanged: ₱10,000 committed this month, nothing
 * contributed yet, so ₱10,000 remaining.
 */
export const EMERGENCY_FUND_PLANNED = computePlannedSavings({
  today: TODAY,
  currency: 'PHP',
  goals: [
    {
      id: 'goal-emergency',
      name: 'Emergency Fund',
      targetAmountMinor: 10_000_000,
      currentAmountMinor: 5_000_000,
      currency: 'PHP',
      targetDate: null,
      monthlyTargetMinor: 1_000_000,
      status: 'active',
    },
  ],
  contributionsByGoalId: {},
}).perGoal;

const CASH = account({ id: 'acct-cash', name: 'Cash', balanceMinor: 500_000 });
const BPI = account({
  id: 'acct-bpi',
  name: 'BPI',
  type: 'bank',
  balanceMinor: 3_700_000,
});

const INVOICE = scheduled({
  id: 'txn-invoice',
  label: 'Freelance invoice',
  date: '2026-09-20',
  amountMinor: 1_500_000,
  direction: 'in',
});
const RENT = scheduled({
  id: 'txn-rent',
  label: 'Rent',
  date: '2026-09-12',
  amountMinor: 1_500_000,
});
const INTERNET = scheduled({
  id: 'txn-internet',
  label: 'Internet',
  date: '2026-09-25',
  amountMinor: 180_000,
});
const ELECTRICITY = scheduled({
  id: 'txn-electricity',
  label: 'Electricity',
  date: '2026-09-28',
  amountMinor: 170_000,
});
const CARD_MINIMUM = scheduled({
  id: 'txn-card-minimum',
  label: 'Credit card minimum',
  date: '2026-09-15',
  amountMinor: 500_000,
  isDebtPayment: true,
});

/**
 * Spec §9 verbatim: ₱42,000 + ₱15,000 − ₱18,500 − ₱10,000 − ₱5,000 = ₱23,500.
 * Scheduled items are listed out of date order on purpose: the breakdown
 * sorts them.
 */
export const STS_FIXTURE_SPEC_S9 = input({
  accounts: [CASH, BPI],
  scheduled: [INVOICE, INTERNET, RENT, CARD_MINIMUM, ELECTRICITY],
  plannedSavings: EMERGENCY_FUND_PLANNED,
});

/** New user: no accounts, nothing scheduled, no goals. */
export const STS_FIXTURE_EMPTY = input();

/** Committed beyond funds: ₱3,000 against ₱18,500 of bills. */
export const STS_FIXTURE_NEGATIVE = input({
  accounts: [account({ balanceMinor: 300_000 })],
  scheduled: [RENT, INTERNET, ELECTRICITY],
});

/**
 * Total exactly 0.15 × period income: ₱10,000 expected, so ₱1,500. Amber,
 * since green needs strictly greater (bands.test.ts).
 */
export const STS_FIXTURE_AMBER_BOUNDARY = input({
  accounts: [account({ balanceMinor: 500_000 })],
  scheduled: [
    scheduled({ id: 'txn-pay', direction: 'in', amountMinor: 1_000_000 }),
    scheduled({ id: 'txn-bill', amountMinor: 1_350_000 }),
  ],
});

/** Total exactly 0: red, not amber (bands.test.ts). */
export const STS_FIXTURE_RED_BOUNDARY = input({
  accounts: [account({ balanceMinor: 1_850_000 })],
  scheduled: [RENT, INTERNET, ELECTRICITY],
});

/**
 * Rent, scheduled for the 12th, paid on the 9th (today). The payment is now
 * actual: it is in BPI's balance (₱37,000 − ₱15,000), and the row the query
 * returns is dated today, which is not upcoming. Counted once, so paying
 * early leaves the figure at spec §9's ₱23,500.
 */
export const STS_FIXTURE_PAID_EARLY = input({
  accounts: [CASH, { ...BPI, balanceMinor: 2_200_000 }],
  scheduled: [
    INVOICE,
    { ...RENT, date: TODAY },
    INTERNET,
    ELECTRICITY,
    CARD_MINIMUM,
  ],
  plannedSavings: EMERGENCY_FUND_PLANNED,
});

/** Spec §9 plus a ₱200,000 savings account, excluded: still ₱23,500. */
export const STS_FIXTURE_EXCLUDED_SAVINGS = input({
  ...STS_FIXTURE_SPEC_S9,
  accounts: [
    CASH,
    BPI,
    account({
      id: 'acct-savings',
      name: 'Emergency savings',
      type: 'savings',
      balanceMinor: 20_000_000,
      excludeFromSafeToSpend: true,
    }),
  ],
});

/** A card owing ₱8,500 enters as −₱8,500, never as available credit. */
export const STS_FIXTURE_CREDIT_CARD_DEBT = input({
  ...STS_FIXTURE_SPEC_S9,
  accounts: [
    CASH,
    BPI,
    account({
      id: 'acct-card',
      name: 'Credit card',
      type: 'credit_card',
      balanceMinor: -850_000,
    }),
  ],
});

/**
 * Spec §9 after moving ₱2,000 from BPI to Cash: both legs are in the
 * balances, they net to zero, and the total is unchanged.
 */
export const STS_FIXTURE_TRANSFER = input({
  ...STS_FIXTURE_SPEC_S9,
  accounts: [
    { ...CASH, balanceMinor: 700_000 },
    { ...BPI, balanceMinor: 3_500_000 },
  ],
});

/** A counted USD account in a PHP computation: throws, never adds. */
export const STS_FIXTURE_MIXED_CURRENCY = input({
  ...STS_FIXTURE_SPEC_S9,
  accounts: [
    CASH,
    account({
      id: 'acct-usd',
      name: 'USD wallet',
      currency: 'USD',
      balanceMinor: 50_000,
    }),
  ],
});

/**
 * The 28th: a three-day horizon, [Sep 28, Sep 30]. Rent and the invoice have
 * passed; the electricity bill due today was paid (actual, so not upcoming);
 * internet due on the 30th — periodEnd — still counts.
 */
export const STS_FIXTURE_MONTH_END = input({
  today: '2026-09-28',
  horizon: { from: '2026-09-28', to: PERIOD_END },
  accounts: [account({ balanceMinor: 800_000 })],
  scheduled: [
    { ...ELECTRICITY, date: '2026-09-28' },
    { ...INTERNET, date: PERIOD_END },
    { ...INVOICE, date: '2026-10-01' },
  ],
});
