/**
 * Domain types: the product's model, shaped by the product rather than by
 * Postgres. Rows from types/database.types.ts are mapped into these in
 * lib/server/mappers and never cross into lib/core or components
 * (docs/architecture/api-and-data-access.md#mapper-discipline).
 *
 * Together with lib/validation, this file is each milestone's contract
 * (docs/architecture/source-structure.md).
 */

import type { CalendarDate } from './dates/calendar-date';
import type { GoalProjectionResult } from './goals/projection';
import type { SupportedCurrency } from './money/currency';
import type { Minor } from './money/parse';
import type { Frequency, RecurrenceRule } from './recurrence/types';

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
 * Income or an expense that repeats (spec §15). It is a RecurrenceRule, so it
 * goes to `expandOccurrences` as it is. An intention, not money: only a
 * transaction recorded against it moves a balance.
 */
export interface RecurringTransaction extends RecurrenceRule {
  readonly accountId: string;
  readonly categoryId: string | null;
  /** Never a transfer: the database refuses one. */
  readonly type: 'income' | 'expense';
  /** Always positive, in integer minor units of `currency`. */
  readonly amountMinor: Minor;
  /** The account's. */
  readonly currency: SupportedCurrency;
  readonly description: string | null;
  /**
   * The next date it fires, or null once it has ended or while it is paused.
   * A cache of the rule: show it, never compute from it
   * (docs/domain/recurrence.md#the-next_on-field-is-a-cache-not-the-truth).
   */
  readonly nextOn: CalendarDate | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** A rule as Settings > Recurring lists it (M8-F04). */
export interface RecurringListItem {
  readonly rule: RecurringTransaction;
  /** The user's words, else its category, else what it is. */
  readonly label: string;
  readonly account: {
    readonly name: string;
    readonly currency: SupportedCurrency;
    readonly archived: boolean;
    readonly excludeFromSafeToSpend: boolean;
  };
  readonly category: { readonly id: string; readonly name: string } | null;
  /**
   * The next date still to be paid, as the timeline shows it. Null while
   * paused, or once nothing is left.
   */
  readonly nextUnpaidOn: CalendarDate | null;
  /** Once one is recorded, its type, start date and frequency are fixed. */
  readonly hasPayments: boolean;
}

/**
 * What puts a deleted transaction back (M3-F04's undo): the create action's
 * own input, so the recreated row passes every check a new one would. A
 * transfer is recreated whole, from → to, whichever leg was deleted.
 */
export type TransactionRecreate = {
  /** The goal contributions the transaction carried, by leg; a row that is
   * not a transfer is all `out`. Absent when there were none. */
  readonly goalLinks?: readonly {
    readonly contributionId: string;
    readonly leg: 'out' | 'in';
  }[];
} & (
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
      /** The recurring occurrence it settled. Absent when there was none. */
      readonly recurringLink?: {
        readonly ruleId: string;
        readonly occurrenceOn: string;
        /** The rule's schedule when the snapshot was taken. */
        readonly startOn: string;
        readonly frequency: Frequency;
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
    }
);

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

/**
 * A goal's lifecycle (docs/architecture/data-model.md#enums). Only `active`
 * goals reserve money in Safe to Spend; `paused` keeps a goal visible without
 * reserving; `achieved` is a reached goal; `archived` one put away. Must match
 * the database enum `goal_status` exactly — lib/validation/goals.ts fails to
 * compile if they differ.
 */
export const GOAL_STATUSES = [
  'active',
  'paused',
  'achieved',
  'archived',
] as const;

export type GoalStatus = (typeof GOAL_STATUSES)[number];

/**
 * A savings goal (spec §13). `currentAmountMinor` is the sum of its
 * contributions, derived on read — the database stores no running total
 * (data-model.md, decision 6).
 */
export interface Goal {
  readonly id: string;
  readonly name: string;
  /** Positive integer minor units of `currency`. */
  readonly targetAmountMinor: Minor;
  /** The sum of the goal's contributions. Never negative. */
  readonly currentAmountMinor: Minor;
  readonly currency: SupportedCurrency;
  /** A calendar date `YYYY-MM-DD`, or null for "eventually". May be past. */
  readonly targetDate: string | null;
  /**
   * A monthly amount the user commits to, overriding the requirement derived
   * from `targetDate`; null derives it, 0 means "not contributing right now"
   * (docs/domain/goal-projection.md#the-two-contribution-figures).
   */
  readonly monthlyTargetMinor: Minor | null;
  readonly status: GoalStatus;
  /** The account holding the money, if the user linked one. */
  readonly accountId: string | null;
  /**
   * When contributions first reached the target. Whether it is cleared if
   * they later fall below is M6-B06's to decide (data-model.md#triggers says
   * it is kept).
   */
  readonly achievedAt: string | null;
  readonly displayOrder: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** Money set aside for a goal, optionally linked to the transaction that moved it. */
export interface GoalContribution {
  readonly id: string;
  readonly goalId: string;
  /** Positive integer minor units, in the goal's currency. */
  readonly amountMinor: Minor;
  readonly currency: SupportedCurrency;
  /** A calendar date `YYYY-MM-DD` in the user's timezone. */
  readonly occurredOn: string;
  readonly note: string | null;
  readonly transactionId: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/** Where a goal stands today (goal-projection.md#function-contract, "position"). */
export interface GoalProgress {
  readonly targetAmountMinor: Minor;
  readonly currentAmountMinor: Minor;
  /** `max(0, target − current)`: an over-funded goal has 0 left, never less. */
  readonly remainingMinor: Minor;
  /**
   * Progress in basis points, 10_000 = 100%, capped there: a 143% bar is a
   * rendering bug. Display only, never fed back into arithmetic.
   */
  readonly progressBps: number;
}

/**
 * When the goal will be reached at the observed contribution rate. The
 * outcomes are explicit members, never a magic date: *"at this rate, never"*
 * is `never_at_this_rate` with no date, not the year 9999
 * (goal-projection.md#function-contract).
 */
export type ProjectedCompletion =
  | {
      readonly kind: 'already_reached';
      /** The calendar date it was reached by. */
      readonly date: string;
      readonly monthsNeeded: 0;
    }
  | {
      readonly kind: 'projected';
      readonly date: string;
      readonly monthsNeeded: number;
    }
  | { readonly kind: 'never_at_this_rate'; readonly date: null }
  | {
      /** More than 600 months away: shown in years, not as a date. */
      readonly kind: 'beyond_horizon';
      readonly date: null;
      readonly monthsNeeded: number;
    };

/** How far a projection can be trusted; `low` must be shown hedged. */
export type ProjectionConfidence = 'low' | 'medium' | 'high';

/**
 * The evidence behind `observedMonthlyRateMinor`, so the UI can explain the
 * number: "based on ₱6,000/month over Jun–Aug" (goal-projection.md#function-contract).
 */
export interface GoalTrailingWindow {
  /** The window's completed months, oldest first, as `YYYY-MM`. */
  readonly periods: readonly string[];
  readonly contributedMinor: Minor;
  /** Window months at or after the goal's first contribution: the divisor. */
  readonly periodsCounted: number;
  /** The ids of the contributions inside the window, sorted. */
  readonly contributionsConsidered: readonly string[];
}

/**
 * The forward- and backward-looking figures for one goal (M6-B04). Being
 * ahead or behind is `behindTarget`, so the goals page compares no dates
 * itself.
 */
export interface GoalProjection {
  /** Whole months to `targetDate`, this month included; null when undated. */
  readonly monthsUntilTarget: number | null;
  /** What the target date demands each month; null when undated. */
  readonly requiredMonthlyContributionMinor: Minor | null;
  /** What the user has committed to: the explicit target, else the required. */
  readonly effectiveMonthlyTargetMinor: Minor;
  /** The trailing-window average of completed months' contributions. */
  readonly observedMonthlyRateMinor: Minor;
  readonly trailingWindow: GoalTrailingWindow;
  readonly projectedCompletion: ProjectedCompletion;
  /**
   * True when a dated goal needs more months at the observed rate than
   * `monthsUntilTarget`, or has no projected date. Always false for an
   * undated goal (nothing to be behind) and for a reached one. Judged on the
   * observed rate, not the commitment.
   */
  readonly behindTarget: boolean;
  readonly confidence: ProjectionConfidence;
}

/**
 * One goal's line in Safe to Spend's `PlannedSavings` (M6-B05, consumed by
 * M7): what is still owed to it this month, floored at 0 per goal. Carries the
 * goal's id and name so M7-F02's breakdown can attribute the line.
 */
export interface PlannedSavingsEntry {
  readonly goalId: string;
  readonly goalName: string;
  readonly effectiveMonthlyTargetMinor: Minor;
  readonly contributedThisPeriodMinor: Minor;
  /** `max(0, effective − contributed)`. Never negative. */
  readonly plannedMinor: Minor;
}

/**
 * One goal on the goals page (M6-B06's listGoals): the goal with its derived
 * saved amount, its projection, and how many contributions a delete would
 * remove. Everything a card shows, computed.
 */
export interface GoalListItem {
  readonly goal: Goal;
  /** Position, requirement, observed rate and projection: never recomputed. */
  readonly projection: GoalProjectionResult;
  /** For the delete confirmation: how many contributions go with the goal. */
  readonly contributionCount: number;
}

/** The dashboard's goals widget (M6-F03): the goals, or that they failed to load. */
export type DashboardGoals =
  | { readonly kind: 'goals'; readonly items: readonly GoalListItem[] }
  | { readonly kind: 'error' };
