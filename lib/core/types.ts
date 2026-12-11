/**
 * Domain types: the product's model, shaped by the product rather than by
 * Postgres. Rows from types/database.types.ts are mapped into these in
 * lib/server/mappers and never cross into lib/core or components
 * (docs/architecture/api-and-data-access.md#mapper-discipline).
 *
 * Together with lib/validation, this file is each milestone's contract
 * (docs/architecture/source-structure.md).
 */

import type { SupportedCurrency } from './money/currency';
import type { Minor } from './money/parse';

/**
 * Spec §5's account kinds. GCash and Maya are both `ewallet`: the provider is
 * a display concern, not a type. Must match the database enum `account_type`
 * exactly — lib/validation/accounts.ts fails to compile if they differ.
 */
export const ACCOUNT_TYPES = [
  'cash',
  'bank',
  'ewallet',
  'credit_card',
  'savings',
  'other',
] as const;

export type AccountType = (typeof ACCOUNT_TYPES)[number];

export interface Account {
  readonly id: string;
  readonly name: string;
  readonly type: AccountType;
  readonly currency: SupportedCurrency;
  /** The balance when the account was added. Negative for a card in debt. */
  readonly openingBalanceMinor: Minor;
  /**
   * The current balance: the opening balance plus the signed ledger of actual
   * transactions — a future-dated one counts from its date. Derived, never
   * stored (docs/adr/0007-derived-account-balances.md).
   */
  readonly balanceMinor: Minor;
  /** Kept out of Safe to Spend — money set aside is not spendable. */
  readonly excludeFromSafeToSpend: boolean;
  /** When the account was archived (an ISO instant), or null while active. */
  readonly archivedAt: string | null;
  /** When the account was added (an ISO instant). */
  readonly createdAt: string;
}

/**
 * Spec §7: a category files income or expense. There is no transfer category —
 * a transfer is neither. Must match the database enum `category_type` exactly;
 * lib/validation/categories.ts fails to compile if they differ.
 */
export const CATEGORY_TYPES = ['income', 'expense'] as const;

export type CategoryType = (typeof CATEGORY_TYPES)[number];

export interface Category {
  readonly id: string;
  readonly name: string;
  readonly type: CategoryType;
  /** `#RRGGBB`. */
  readonly color: string;
  /** A lucide icon name, kebab-case. */
  readonly icon: string;
  /** Seeded from spec §7 on sign-up. A default category cannot be deleted. */
  readonly isDefault: boolean;
  /** When the category was archived (an ISO instant), or null while active. */
  readonly archivedAt: string | null;
  readonly createdAt: string;
}

/**
 * A category as Settings > Categories lists it (M3-B08): with how many of the
 * user's transactions are filed under it, so deleting one can say beforehand
 * how many will become uncategorised, and changing its type can be offered
 * only while nothing uses it.
 */
export interface CategoryListItem extends Category {
  readonly transactionCount: number;
}

/**
 * Spec §6's transaction types. Must match the database enum
 * `transaction_type` exactly; lib/validation/transactions.ts fails to compile
 * if they differ.
 */
export const TRANSACTION_TYPES = ['income', 'expense', 'transfer'] as const;

export type TransactionType = (typeof TRANSACTION_TYPES)[number];

/** Which leg of a transfer a row is: leaving the source, or arriving. */
export const TRANSFER_DIRECTIONS = ['out', 'in'] as const;

export type TransferDirection = (typeof TRANSFER_DIRECTIONS)[number];

interface TransactionBase {
  readonly id: string;
  readonly accountId: string;
  /**
   * Always positive, in integer minor units of `currency`. The sign comes from
   * `type`, and from `transferDirection` for a transfer leg
   * (docs/architecture/data-model.md).
   */
  readonly amountMinor: Minor;
  /** Recorded when the row was written; never rewritten afterwards. */
  readonly currency: SupportedCurrency;
  readonly description: string | null;
  /**
   * A calendar date, `YYYY-MM-DD`, in the user's timezone — never an instant
   * (docs/domain/recurrence.md#the-timezone-rule). A date after the user's
   * today is scheduled, not actual, and counts in no total yet.
   */
  readonly occurredOn: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** Money earned or spent, optionally filed under a category of the same type. */
export interface IncomeOrExpense extends TransactionBase {
  readonly type: 'income' | 'expense';
  readonly categoryId: string | null;
  readonly transferGroupId: null;
  readonly transferDirection: null;
}

/**
 * One leg of a transfer. Its sibling shares `transferGroupId`; together they
 * move money between the user's accounts and net to zero. Never categorised.
 */
export interface TransferLeg extends TransactionBase {
  readonly type: 'transfer';
  readonly categoryId: null;
  readonly transferGroupId: string;
  readonly transferDirection: TransferDirection;
}

/**
 * A transaction as the list shows it (M3-B06): the row plus what its line
 * needs from the rows it references — the account's name, and the category's
 * name, colour, and icon for the chip — read in the same query, so a page of
 * fifty is one round trip, not fifty-one.
 */
export type TransactionListItem = Transaction & {
  readonly account: { readonly id: string; readonly name: string };
  readonly category: Pick<Category, 'id' | 'name' | 'color' | 'icon'> | null;
};

/**
 * A ledger row. Discriminated on `type`, mirroring the database checks: only a
 * transfer has a group and a direction, and a transfer has no category.
 */
export type Transaction = IncomeOrExpense | TransferLeg;

/**
 * What puts a deleted transaction back (M3-F04's undo): the create action's
 * own input, so the recreated row passes every check a new one would. A
 * transfer is recreated whole, from → to, whichever leg was deleted.
 */
export type TransactionRecreate =
  | {
      readonly kind: 'single';
      readonly input: {
        readonly accountId: string;
        readonly type: 'income' | 'expense';
        readonly categoryId: string | null;
        readonly amount: string;
        readonly currency: string;
        readonly occurredOn: string;
        readonly description: string | null;
      };
    }
  | {
      readonly kind: 'transfer';
      readonly input: {
        readonly fromAccountId: string;
        readonly toAccountId: string;
        readonly amount: string;
        readonly currency: string;
        readonly occurredOn: string;
        readonly description: string | null;
      };
    };

/**
 * How long a budget runs. The MVP has calendar months only; the period is a
 * column so a weekly or yearly budget is a value added here and to the
 * database enum `budget_period`, not a new table. Must match that enum
 * exactly — lib/validation/budgets.ts fails to compile if they differ.
 */
export const BUDGET_PERIODS = ['monthly'] as const;

export type BudgetPeriod = (typeof BUDGET_PERIODS)[number];

/** A spending limit for one expense category over one period (spec §11). */
export interface Budget {
  readonly id: string;
  /** Always an expense category; the database refuses anything else. */
  readonly categoryId: string;
  /** The limit: positive integer minor units of `currency`. */
  readonly amountMinor: Minor;
  readonly currency: SupportedCurrency;
  readonly period: BudgetPeriod;
  /**
   * The first day of the period, a calendar date `YYYY-MM-DD` — for a monthly
   * budget, the 1st of its month, even when created mid-month.
   */
  readonly periodStart: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/**
 * The status bands of docs/domain/budget-forecasting.md#status-bands, all
 * four declared now so V2's forecast adds no member a component's exhaustive
 * switch has not already handled. The MVP's progress computation (M5-B04)
 * returns only `on_track`, `at_risk`, and `exceeded`; `over` — projected past
 * the limit, not there yet — needs a forecast.
 */
export const BUDGET_STATUSES = [
  'on_track',
  'at_risk',
  'over',
  'exceeded',
] as const;

export type BudgetStatus = (typeof BUDGET_STATUSES)[number];

/**
 * Where a budget stands today (docs/domain/budget-forecasting.md#function-contract).
 * V2's `BudgetForecast` extends this interface with the projection, so the
 * components M5 binds to these fields keep working unchanged.
 */
export interface BudgetProgress {
  readonly budgetMinor: Minor;
  /** Actual expense spend this period up to today; transfers excluded. */
  readonly spentMinor: Minor;
  /** `budgetMinor − spentMinor`. Negative when over budget — never clamped. */
  readonly remainingMinor: Minor;
  /** Display only, never fed back into arithmetic. May exceed 100. */
  readonly percentUsed: number;
  readonly status: BudgetStatus;
  /** Inclusive of today: 1 on the first of the month, never 0. */
  readonly daysElapsed: number;
  /**
   * `daysInPeriod − daysElapsed`: the days after today, so 0 on the last day
   * (budget-forecasting.md#period-arithmetic).
   */
  readonly daysRemaining: number;
  /** The real length of the real period: 28 to 31 for a month. */
  readonly daysInPeriod: number;
}

/** What a budget row shows of its category: enough to label and colour it. */
export type BudgetCategory = Pick<
  Category,
  'id' | 'name' | 'color' | 'icon' | 'archivedAt'
>;

/** One row of the budget page (M5-B05): the budget, its category, its progress. */
export interface BudgetListItem {
  readonly budget: Budget;
  readonly category: BudgetCategory;
  readonly progress: BudgetProgress;
}

/**
 * Spending this period in a category with no budget, listed so the budget page
 * never silently omits money that went out (M5-F01).
 */
export interface UnbudgetedSpend {
  readonly category: BudgetCategory;
  readonly spentMinor: Minor;
}
