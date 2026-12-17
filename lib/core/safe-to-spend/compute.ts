/**
 * Safe to Spend (M7-B01), per docs/domain/safe-to-spend.md:
 *
 *   total = currentBalance + expectedIncome − upcomingExpenses
 *           − plannedSavings − debtPayments
 *
 * over the horizon [today, periodEnd], inclusive at both ends. Returned as a
 * breakdown, because a number the user cannot interrogate is a number they
 * will not trust. Pure: `today` is injected, nothing rounds — every input is
 * already an integer minor unit and the function only adds and subtracts.
 */

import { assertCalendarDate } from '../dates/calendar-date';
import {
  spendableAccounts,
  spendableBalanceMinor,
} from '../accounts/spendable-balance';
import { assertSameCurrency, sumMinor } from '../money/arithmetic';
import { safeToSpendStatus } from './bands';
import { InvalidHorizonError, InvalidSafeToSpendInputError } from './errors';
import type {
  SafeToSpendContribution,
  SafeToSpendInput,
  SafeToSpendResult,
  SafeToSpendTerm,
  SafeToSpendTermKey,
  ScheduledItem,
} from './types';

function makeTerm(
  key: SafeToSpendTermKey,
  sign: 1 | -1,
  contributions: readonly SafeToSpendContribution[],
): SafeToSpendTerm {
  return {
    key,
    sign,
    totalMinor: sumMinor(contributions.map((c) => c.amountMinor)),
    contributions,
  };
}

function assertScheduledItem(item: ScheduledItem): void {
  assertCalendarDate(item.date, `scheduled ${item.id} date`);
  // A non-integer is refused by sumMinor; zero and negatives are refused here,
  // because the sign lives in `direction` and a negative bill would add money.
  if (Number.isSafeInteger(item.amountMinor) && item.amountMinor <= 0) {
    throw new InvalidSafeToSpendInputError(
      `scheduled ${item.id}: amount must be positive, got ${String(item.amountMinor)}`,
    );
  }
  if (item.isDebtPayment && item.direction === 'in') {
    throw new InvalidSafeToSpendInputError(
      `scheduled ${item.id}: a debt payment cannot be incoming`,
    );
  }
}

/**
 * Inside the horizon and not yet actual. A transaction dated today already
 * moved the balance (`account_balances` counts `occurred_on <= today`), so
 * counting it again would move the figure twice for one payment.
 */
function isUpcoming(item: ScheduledItem, input: SafeToSpendInput): boolean {
  if (item.sourceKind === 'transaction' && item.date <= input.today) {
    return false;
  }
  return item.date >= input.horizon.from && item.date <= input.horizon.to;
}

function scheduledContribution(item: ScheduledItem): SafeToSpendContribution {
  return {
    sourceKind: item.sourceKind,
    sourceId: item.id,
    label: item.label,
    amountMinor: item.amountMinor,
    date: item.date,
  };
}

export function computeSafeToSpend(input: SafeToSpendInput): SafeToSpendResult {
  const { today, horizon, currency } = input;
  assertCalendarDate(today, 'today');
  assertCalendarDate(horizon.from, 'horizon.from');
  assertCalendarDate(horizon.to, 'horizon.to');
  if (horizon.from !== today) {
    throw new InvalidHorizonError(
      `horizon must start today (${today}), got ${horizon.from}`,
    );
  }
  if (horizon.to < horizon.from) {
    throw new InvalidHorizonError(
      `horizon ends ${horizon.to}, before it starts ${horizon.from}`,
    );
  }

  // CurrentBalance: the accounts total's own function, so the accounts page
  // and this breakdown cannot disagree. Credit cards enter as their negative
  // liability.
  const currentBalance: SafeToSpendTerm = {
    key: 'currentBalance',
    sign: 1,
    totalMinor: spendableBalanceMinor(input.accounts, currency),
    contributions: spendableAccounts(input.accounts, currency).map(
      (account) => ({
        sourceKind: 'account',
        sourceId: account.id,
        label: account.name,
        amountMinor: account.balanceMinor,
      }),
    ),
  };

  // Every item is validated and currency-checked, in the horizon or not: a
  // malformed row is a query bug whichever date it carries.
  for (const item of input.scheduled) assertScheduledItem(item);
  assertSameCurrency(currency, input.scheduled, 'scheduled items');

  // Sorted by date, ties in input order (Array#sort is stable).
  const upcoming = input.scheduled
    .filter((item) => isUpcoming(item, input))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

  const expectedIncome = makeTerm(
    'expectedIncome',
    1,
    upcoming
      .filter((item) => item.direction === 'in')
      .map(scheduledContribution),
  );
  const upcomingExpenses = makeTerm(
    'upcomingExpenses',
    -1,
    upcoming
      .filter((item) => item.direction === 'out' && !item.isDebtPayment)
      .map(scheduledContribution),
  );
  const debtPayments = makeTerm(
    'debtPayments',
    -1,
    upcoming.filter((item) => item.isDebtPayment).map(scheduledContribution),
  );

  // PlannedSavings: M6-B05's entries, already floored at 0 per goal. A goal
  // reserving nothing gets no line; it would add nothing to the sum.
  for (const entry of input.plannedSavings) {
    if (Number.isSafeInteger(entry.plannedMinor) && entry.plannedMinor < 0) {
      throw new InvalidSafeToSpendInputError(
        `goal ${entry.goalId}: planned savings cannot be negative`,
      );
    }
  }
  const plannedSavings = makeTerm(
    'plannedSavings',
    -1,
    input.plannedSavings
      .filter((entry) => entry.plannedMinor !== 0)
      .map((entry) => ({
        sourceKind: 'goal',
        sourceId: entry.goalId,
        label: entry.goalName,
        amountMinor: entry.plannedMinor,
      })),
  );

  const terms = [
    currentBalance,
    expectedIncome,
    upcomingExpenses,
    plannedSavings,
    debtPayments,
  ];

  // The signed sum of the terms, so the headline can never disagree with the
  // breakdown the drawer renders.
  const totalMinor = sumMinor(terms.map((t) => t.sign * t.totalMinor));

  const { receivedIncomeThisPeriodMinor } = input;
  if (receivedIncomeThisPeriodMinor < 0) {
    throw new InvalidSafeToSpendInputError(
      'received income cannot be negative',
    );
  }

  return {
    totalMinor,
    status: safeToSpendStatus({
      totalMinor,
      periodIncomeMinor: sumMinor([
        expectedIncome.totalMinor,
        receivedIncomeThisPeriodMinor,
      ]),
    }),
    terms,
    currency,
    horizon: { from: horizon.from, to: horizon.to },
  };
}
