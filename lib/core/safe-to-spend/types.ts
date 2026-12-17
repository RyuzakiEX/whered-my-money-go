/**
 * Safe to Spend's contract (docs/domain/safe-to-spend.md#function-contract),
 * as built by M7-B01 and M7-B02.
 */

import type { SupportedCurrency } from '../money/currency';
import type { Minor } from '../money/parse';
import type { Account, PlannedSavingsEntry } from '../types';
import type { SafeToSpendStatus } from './bands';

/** The five terms, in spec §9's arithmetic order. */
export const SAFE_TO_SPEND_TERM_KEYS = [
  'currentBalance',
  'expectedIncome',
  'upcomingExpenses',
  'plannedSavings',
  'debtPayments',
] as const;

export type SafeToSpendTermKey = (typeof SAFE_TO_SPEND_TERM_KEYS)[number];

/** One item that contributed to a term: the row the breakdown links to. */
export interface SafeToSpendContribution {
  readonly sourceKind: 'account' | 'transaction' | 'recurring' | 'goal';
  readonly sourceId: string;
  /** 'Rent', 'BPI', 'Emergency Fund'. */
  readonly label: string;
  /** A magnitude, always >= 0, except an account balance, which may be negative. */
  readonly amountMinor: Minor;
  /** When a scheduled item falls; absent for accounts and goals. */
  readonly date?: string;
}

export interface SafeToSpendTerm {
  readonly key: SafeToSpendTermKey;
  /** The sum of `contributions`. Non-negative except `currentBalance`. */
  readonly totalMinor: Minor;
  /** How the term enters the identity. */
  readonly sign: 1 | -1;
  readonly contributions: readonly SafeToSpendContribution[];
}

/**
 * An account as Safe to Spend reads it: the `account_balances` figure plus
 * what decides whether it counts. A full Account satisfies it.
 */
export type SafeToSpendAccount = Pick<
  Account,
  | 'id'
  | 'name'
  | 'type'
  | 'currency'
  | 'balanceMinor'
  | 'excludeFromSafeToSpend'
  | 'archivedAt'
>;

/**
 * A future-dated transaction (the MVP) or a deduplicated recurring occurrence
 * (V2). Own-account transfers never appear here: the query excludes them.
 */
export interface ScheduledItem {
  /** The transaction's id, or the recurring rule's. */
  readonly id: string;
  readonly label: string;
  /** `YYYY-MM-DD` in the user's timezone. */
  readonly date: string;
  /** Always positive; `direction` carries the sign. */
  readonly amountMinor: Minor;
  readonly currency: string;
  readonly direction: 'in' | 'out';
  /** A minimum payment on a card or loan: DebtPayments, not UpcomingExpenses. */
  readonly isDebtPayment: boolean;
  /**
   * A `transaction` is a recorded row: one dated today is actual, already in
   * the balance, so only rows after today count. A `recurring` occurrence
   * due today with no matching actual still counts.
   */
  readonly sourceKind: 'transaction' | 'recurring';
}

export interface SafeToSpendHorizon {
  /** Must equal `today`. */
  readonly from: string;
  /** The last day of the current budget period, inclusive. */
  readonly to: string;
}

/** The part of a planned-savings line Safe to Spend reads. */
export type PlannedGoal = Pick<
  PlannedSavingsEntry,
  'goalId' | 'goalName' | 'plannedMinor'
>;

export interface SafeToSpendInput {
  /** The user's local today, `YYYY-MM-DD`. Injected; lib/core reads no clock. */
  readonly today: string;
  readonly horizon: SafeToSpendHorizon;
  /** The profile currency. Every counted amount must already be in it. */
  readonly currency: SupportedCurrency;
  readonly accounts: readonly SafeToSpendAccount[];
  readonly scheduled: readonly ScheduledItem[];
  /** `computePlannedSavings(...).perGoal` (M6-B05), in `currency`. */
  readonly plannedSavings: readonly PlannedGoal[];
  /**
   * Income that already arrived this period, for the status band only: it is
   * in the balances, so it never enters the total.
   */
  readonly receivedIncomeThisPeriodMinor: Minor;
}

export interface SafeToSpendResult {
  /** The headline: exactly the signed sum of `terms`. May be negative. */
  readonly totalMinor: Minor;
  readonly status: SafeToSpendStatus;
  /** Always all five, ordered as spec §9's arithmetic layout. */
  readonly terms: readonly SafeToSpendTerm[];
  readonly currency: SupportedCurrency;
  readonly horizon: SafeToSpendHorizon;
}

/** What the dashboard's card shows (M7-F01): the figure, or why there is none. */
export type DashboardSafeToSpend =
  | {
      readonly kind: 'ready';
      readonly result: SafeToSpendResult;
      /** The ECB rate date when any amount was converted; else null. */
      readonly convertedAt: string | null;
    }
  /** Nothing to add up yet: a ₱0 would look like a real figure. */
  | { readonly kind: 'no_accounts' }
  /** Every open account is left out of Safe to Spend: 0 by choice, not need. */
  | { readonly kind: 'all_excluded' }
  /** An amount needs an exchange rate and none is stored. */
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'error' };
