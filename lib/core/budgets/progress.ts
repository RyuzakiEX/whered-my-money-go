/**
 * Budget progress (M5-B04): spec §11's `₱7,200 / ₱10,000`, per
 * docs/domain/budget-forecasting.md#progress-mvp.
 *
 * Progress only, no projection: V2's `forecastBudget` takes the same input and
 * returns a `BudgetForecast` that extends this module's `BudgetProgress`.
 *
 * Pure: `today` and the period are injected (ADR-0003). Every money figure is
 * an exact integer of minor units; `percentUsed` is the one non-integer, and
 * it is display-only — the status bands are decided on integers.
 */

import { assertSameCurrency, MoneyError, sumMinor } from '../money/arithmetic';
import type { Minor } from '../money/parse';
import { assertCalendarDate, daysInclusive } from '../dates/calendar-date';
import { isActualInPeriod } from '../aggregates/monthly';
import type {
  BudgetProgress,
  BudgetStatus,
  IncomeOrExpense,
  Transaction,
} from '../types';

/** A budget of zero or less: `percentUsed` is undefined. The schema forbids it. */
export class InvalidBudgetError extends Error {
  constructor(budgetMinor: number) {
    super(
      `a budget must be a positive integer of minor units: ${String(budgetMinor)}`,
    );
    this.name = 'InvalidBudgetError';
  }
}

/**
 * An inverted period: a caller bug. A RangeError, like a malformed date, so
 * one catch handles every bad-period input.
 */
export class InvalidPeriodError extends RangeError {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidPeriodError';
  }
}

/** One prior period's spend, for V2's historical estimator. */
export interface BudgetPeriodHistory {
  readonly periodStart: string;
  readonly totalMinor: Minor;
  /** Day-of-month → spend. Absent days are zero. */
  readonly dailyMinor?: Readonly<Record<number, Minor>>;
}

/** docs/domain/budget-forecasting.md#function-contract. */
export interface BudgetProgressInput {
  /** The user's local today, `YYYY-MM-DD`. Injected, never the clock. */
  readonly today: string;
  readonly periodStart: string;
  readonly periodEnd: string;
  /** > 0. */
  readonly budgetMinor: Minor;
  /**
   * Actuals only, >= 0: see `budgetSpentByCategory`. Never negative in the
   * MVP — a refund is income, and income cannot be filed under the expense
   * category a budget covers — so a negative is a caller bug and throws.
   */
  readonly spentToDateMinor: Minor;
  /** V2 only; progress ignores it. Prior periods, newest first. */
  readonly history?: readonly BudgetPeriodHistory[];
  /** V2 only; progress ignores it. Day-of-month → spend, this period. */
  readonly dailySpendThisPeriod?: Readonly<Record<number, Minor>>;
}

/** Throws RangeError on a malformed date, InvalidPeriodError on an inverted period. */
function assertBudgetPeriod(period: {
  readonly today: string;
  readonly periodStart: string;
  readonly periodEnd: string;
}): void {
  assertCalendarDate(period.today, 'today');
  assertCalendarDate(period.periodStart, 'periodStart');
  assertCalendarDate(period.periodEnd, 'periodEnd');
  if (period.periodStart > period.periodEnd) {
    throw new InvalidPeriodError(
      `periodStart ${period.periodStart} is after periodEnd ${period.periodEnd}`,
    );
  }
}

/** `at_risk` from 90% used (budget-forecasting.md#status-bands, MVP rule). */
const AT_RISK_NUMERATOR = 9n;
const AT_RISK_DENOMINATOR = 10n;

/**
 * `exceeded` outranks everything: it is the only band based on fact. The 90%
 * test is exact integer arithmetic, so a spend of 89.99% that would display
 * as "90%" is still on track.
 */
function progressStatus(spentMinor: Minor, budgetMinor: Minor): BudgetStatus {
  if (spentMinor > budgetMinor) return 'exceeded';
  const atRisk =
    BigInt(spentMinor) * AT_RISK_DENOMINATOR >=
    BigInt(budgetMinor) * AT_RISK_NUMERATOR;
  return atRisk ? 'at_risk' : 'on_track';
}

export function computeBudgetProgress(
  input: BudgetProgressInput,
): BudgetProgress {
  const { today, periodStart, periodEnd, budgetMinor, spentToDateMinor } =
    input;
  assertBudgetPeriod(input);
  if (!Number.isSafeInteger(budgetMinor) || budgetMinor <= 0) {
    throw new InvalidBudgetError(budgetMinor);
  }
  if (!Number.isSafeInteger(spentToDateMinor) || spentToDateMinor < 0) {
    throw new MoneyError(
      `spend must be a non-negative integer of minor units: ${String(spentToDateMinor)}`,
    );
  }

  // A past period is closed: viewed after its end, every day has elapsed.
  // A future one (a budget set up for next month) has not started: no day
  // has elapsed, and nothing can have been spent in it yet.
  const daysInPeriod = daysInclusive(periodStart, periodEnd);
  const daysElapsed =
    today < periodStart
      ? 0
      : daysInclusive(periodStart, today > periodEnd ? periodEnd : today);

  // Both operands are safe integers of the same sign, so the difference is too.
  const remainingMinor = budgetMinor - spentToDateMinor;

  return {
    budgetMinor,
    spentMinor: spentToDateMinor,
    remainingMinor,
    // Multiply before dividing: 720000 / 1000000 * 100 is 72.00000000000001.
    percentUsed: (spentToDateMinor * 100) / budgetMinor,
    status: progressStatus(spentToDateMinor, budgetMinor),
    daysElapsed,
    daysRemaining: daysInPeriod - daysElapsed,
    daysInPeriod,
  };
}

export interface BudgetSpendPeriod {
  readonly periodStart: string;
  readonly periodEnd: string;
  /** The user's local today. Rows after it are scheduled, not spent. */
  readonly today: string;
  /** The profile currency; a counted row in any other throws. */
  readonly currency: string;
}

/**
 * Each category's actual spend in the period, in one pass: expenses only,
 * dated inside the period and on or before `today`. Transfers, income,
 * scheduled rows and uncategorised spending are not budget spend. A category
 * with no spend is absent — read it as 0.
 */
export function budgetSpentByCategory(
  transactions: readonly Transaction[],
  period: BudgetSpendPeriod,
): ReadonlyMap<string, Minor> {
  assertBudgetPeriod(period);

  const counted = transactions.filter(
    (t): t is IncomeOrExpense & { categoryId: string } =>
      isActualInPeriod(t, period) &&
      t.type === 'expense' &&
      t.categoryId !== null,
  );
  assertSameCurrency(period.currency, counted, 'budget spend');

  const amounts = new Map<string, Minor[]>();
  for (const { categoryId, amountMinor } of counted) {
    const list = amounts.get(categoryId);
    if (list) list.push(amountMinor);
    else amounts.set(categoryId, [amountMinor]);
  }
  return new Map(
    [...amounts].map(([categoryId, list]) => [categoryId, sumMinor(list)]),
  );
}
