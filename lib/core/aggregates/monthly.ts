/**
 * The dashboard's monthly figures (M4-B01): spec §8's Monthly Income, Monthly
 * Expenses and Monthly Savings, with a month-over-month delta.
 *
 * Actuals only. A transfer moves money between the user's own accounts and is
 * neither income nor expense; a transaction dated after `today` is scheduled,
 * not spent yet (docs/domain/safe-to-spend.md#the-mvp-degradation-path). Both
 * are dropped here, so no caller can forget to.
 *
 * Pure: `today` and the period bounds are injected (ADR-0003), and every
 * figure is an exact sum or difference of integer minor units, so nothing is
 * divided and nothing rounds.
 */

import { assertSameCurrency, MoneyError, sumMinor } from '../money/arithmetic';
import type { Minor } from '../money/parse';
import type { IncomeOrExpense, Transaction } from '../types';

export interface AggregatePeriod {
  /** First day of the period, inclusive, `YYYY-MM-DD`. */
  readonly periodStart: string;
  /** Last day of the period, inclusive, `YYYY-MM-DD`. */
  readonly periodEnd: string;
  /** The user's local today, `YYYY-MM-DD`. Rows after it are scheduled. */
  readonly today: string;
  /** The profile currency; a counted row in any other throws. */
  readonly currency: string;
}

export interface MonthlyAggregates {
  readonly incomeMinor: Minor;
  readonly expensesMinor: Minor;
  /** Spec §8: income − expenses. Negative in a month that overspent. */
  readonly savingsMinor: Minor;
  /** income − expenses: the same figure as savings, named for the chart. */
  readonly netMinor: Minor;
}

const CALENDAR_DATE = /^\d{4}-\d{2}-\d{2}$/;

function assertCalendarDate(value: string, name: string): void {
  if (!CALENDAR_DATE.test(value)) {
    throw new RangeError(
      `${name} must be a YYYY-MM-DD calendar date: ${value}`,
    );
  }
}

/**
 * Whether a row is an actual income or expense inside the period: inclusive
 * of both bounds, never after `today`. `YYYY-MM-DD` strings compare in
 * calendar order, so no Date is built and no timezone can move a boundary.
 */
export function isActualInPeriod(
  transaction: Transaction,
  period: AggregatePeriod,
): transaction is IncomeOrExpense {
  return (
    transaction.type !== 'transfer' &&
    transaction.occurredOn >= period.periodStart &&
    transaction.occurredOn <= period.periodEnd &&
    transaction.occurredOn <= period.today
  );
}

/** Throws RangeError on a malformed or inverted period. */
export function assertPeriod(period: AggregatePeriod): void {
  assertCalendarDate(period.periodStart, 'periodStart');
  assertCalendarDate(period.periodEnd, 'periodEnd');
  assertCalendarDate(period.today, 'today');
  if (period.periodStart > period.periodEnd) {
    throw new RangeError(
      `periodStart ${period.periodStart} is after periodEnd ${period.periodEnd}`,
    );
  }
}

function difference(a: Minor, b: Minor): Minor {
  const result = a - b;
  if (!Number.isSafeInteger(result)) {
    throw new MoneyError('difference exceeds the safe-integer ceiling');
  }
  return result;
}

/**
 * Income, expenses, savings and net for one period. An empty period is all
 * zeros, never null.
 */
export function monthlyAggregates(
  transactions: readonly Transaction[],
  period: AggregatePeriod,
): MonthlyAggregates {
  assertPeriod(period);
  const counted = transactions.filter((t) => isActualInPeriod(t, period));
  assertSameCurrency(period.currency, counted, 'monthly aggregates');

  const incomeMinor = sumMinor(
    counted.filter((t) => t.type === 'income').map((t) => t.amountMinor),
  );
  const expensesMinor = sumMinor(
    counted.filter((t) => t.type === 'expense').map((t) => t.amountMinor),
  );
  const savingsMinor = difference(incomeMinor, expensesMinor);
  return { incomeMinor, expensesMinor, savingsMinor, netMinor: savingsMinor };
}

/**
 * Each figure's change from the prior period: `current − prior`, in minor
 * units. The tile shows its direction with an arrow and a sign; a percentage
 * would need a division, and has no value when the prior month is empty.
 */
export function monthOverMonthDelta(
  current: MonthlyAggregates,
  prior: MonthlyAggregates,
): MonthlyAggregates {
  return {
    incomeMinor: difference(current.incomeMinor, prior.incomeMinor),
    expensesMinor: difference(current.expensesMinor, prior.expensesMinor),
    savingsMinor: difference(current.savingsMinor, prior.savingsMinor),
    netMinor: difference(current.netMinor, prior.netMinor),
  };
}
