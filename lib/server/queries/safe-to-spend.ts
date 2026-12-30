// Safe to Spend: its input (M7-B04) and the figure (M7-B05).
//
// MAY BE IMPORTED BY: app/ Server Components.
//
// Everything computeSafeToSpend needs, from a fixed set of round trips that
// runs in parallel once today is known: the profile, the accounts with their
// balances, the goals (readGoals' three), one safe_to_spend_schedule call, and
// one timeline_schedule call for the recurring rules (M8-B10). The count does
// not grow with accounts, goals, rules or transactions, and the profile and the goals are shared with the rest of the page through React's
// cache(). RLS scopes every read to the session's user.
//
// SQL selects; lib/core judges (ADR-0003). Amounts in a currency other than
// the profile's are converted at the latest ECB rate before lib/core sees
// them (ADR-0008); `convertedAt` says so.
//
// Cached per request only (cache()). Every mutation that can move the figure
// already invalidates the `sts` tag (lib/server/cache/revalidate.ts); caching
// across requests under it is M9-B08's, as for the dashboard.

import { cache } from 'react';

import { toCalendarDate } from '@/lib/core/dates/calendar-date';
import { presetRange } from '@/lib/core/dates/date-range';
import { computePlannedSavings } from '@/lib/core/goals';
import { sumMinor } from '@/lib/core/money/arithmetic';
import { convertItems } from '@/lib/core/money/convert';
import { upcomingOccurrences } from '@/lib/core/recurrence';
import {
  computeSafeToSpend,
  type SafeToSpendInput,
  type SafeToSpendResult,
} from '@/lib/core/safe-to-spend';
import type { Account } from '@/lib/core/types';
import { toSafeToSpendSchedule } from '@/lib/server/mappers/safe-to-spend';
import { toTimelineSchedule } from '@/lib/server/mappers/timeline';
import { listAccounts } from '@/lib/server/queries/accounts';
import { ratesFor } from '@/lib/server/queries/exchange-rates';
import { readGoals } from '@/lib/server/queries/goals';
import { getProfile } from '@/lib/server/queries/profile';
import { createServerSupabaseClient } from '@/lib/server/supabase/server';
import { todayIn } from '@/lib/utils/today';

/**
 * Whether the figure has anything to count: no open account, only accounts
 * left out of Safe to Spend, or at least one that counts. A 0 means something
 * different in each.
 */
export type CountedAccounts = 'none' | 'all_excluded' | 'counted';

/**
 * The accounts the spendable figures count, and which case that is. Only these
 * are ever converted: an excluded one in another currency must not trigger a
 * conversion, or its failure.
 */
export function countedAccounts(accounts: readonly Account[]): {
  readonly counted: readonly Account[];
  readonly state: CountedAccounts;
} {
  const open = accounts.filter((a) => a.archivedAt === null);
  const counted = open.filter((a) => !a.excludeFromSafeToSpend);
  if (counted.length > 0) return { counted, state: 'counted' };
  return { counted, state: open.length > 0 ? 'all_excluded' : 'none' };
}

export interface SafeToSpendInputView {
  readonly input: SafeToSpendInput;
  readonly accounts: CountedAccounts;
  /**
   * The ECB rate date when any amount was converted from another currency
   * (ADR-0008); null when every amount was already in the profile's.
   */
  readonly convertedAt: string | null;
}

/**
 * The signed-in user's input, or null without a session or profile. Throws on
 * an infrastructure failure, and MixedCurrencyError when an amount needs a
 * rate and none is stored: a wrong figure must not render as a right one.
 */
export async function getSafeToSpendInput(): Promise<SafeToSpendInputView | null> {
  const profile = await getProfile();
  if (!profile) return null;
  const { currency } = profile;

  // The user's calendar, not UTC's: both ends of the horizon come from it.
  const today = toCalendarDate(todayIn(profile.timezone), 'today');
  const period = presetRange('this-month', today);

  const supabase = await createServerSupabaseClient();
  const [accounts, goalReads, schedule, recurring] = await Promise.all([
    listAccounts(),
    readGoals(),
    supabase.rpc('safe_to_spend_schedule', {
      p_today: today,
      p_period_start: period.from,
      p_period_end: period.to,
    }),
    supabase.rpc('timeline_schedule', { p_today: today, p_until: period.to }),
  ]);
  if (schedule.error) {
    throw new Error(
      `safe to spend schedule read failed: ${schedule.error.code}`,
    );
  }
  if (recurring.error) {
    throw new Error(
      `safe to spend recurring read failed: ${recurring.error.code}`,
    );
  }
  const { receivedIncome, contributions, ...schedules } = toSafeToSpendSchedule(
    schedule.data,
    today,
  );

  // Only the rules and their payments: the scheduled rows of this read stop at
  // 500, and the ones above do not.
  const { rules, payments } = toTimelineSchedule(recurring.data);
  const cards = new Set(
    accounts.filter((a) => a.type === 'credit_card').map((a) => a.id),
  );
  const scheduled = [
    ...schedules.scheduled,
    ...upcomingOccurrences(
      rules,
      payments,
      today,
      toCalendarDate(period.to),
    ).map(({ rule, date }) => ({
      id: rule.id,
      label: rule.label,
      date,
      amountMinor: rule.amountMinor,
      currency: rule.currency,
      direction: rule.direction,
      // As scheduled_movements decides it for a scheduled expense.
      isDebtPayment: rule.direction === 'out' && cards.has(rule.accountId),
      sourceKind: 'recurring' as const,
    })),
  ];

  // Each goal is reserved in its own currency, then the line is converted.
  // Lines of zero go: an inactive goal must not cost a rate lookup.
  const planned = (goalReads?.goals ?? []).flatMap((goal) =>
    computePlannedSavings({
      today,
      currency: goal.currency,
      goals: [goal],
      contributionsByGoalId: {
        // This month's from here, not from readGoals: only these know
        // whether money left the spendable accounts.
        [goal.id]: contributions.get(goal.id),
      },
    })
      .perGoal.filter((line) => line.plannedMinor > 0)
      .map(({ goalId, goalName, plannedMinor }) => ({
        goalId,
        goalName,
        plannedMinor,
        currency: goal.currency,
      })),
  );

  const { counted, state } = countedAccounts(accounts);
  const rates = await ratesFor(
    currency,
    counted,
    scheduled,
    planned,
    receivedIncome,
  );
  const context = 'safe to spend';

  return {
    input: {
      today,
      horizon: { from: today, to: period.to },
      currency,
      // Converted one by one, as the Accounts page and the dashboard do, so
      // CurrentBalance is their total to the centavo.
      accounts: convertItems(counted, 'balanceMinor', currency, rates, context),
      // Lines of one term convert as one, so they add up to the term.
      scheduled: convertItems(
        scheduled,
        'amountMinor',
        currency,
        rates,
        context,
        { groupBy: (s) => (s.isDebtPayment ? 'debt' : s.direction) },
        // Under half a centavo in the profile currency: no line, not an error.
      ).filter((s) => s.amountMinor > 0),
      plannedSavings: convertItems(
        planned,
        'plannedMinor',
        currency,
        rates,
        context,
        { groupBy: () => 'planned' },
      ).map(({ goalId, goalName, plannedMinor }) => ({
        goalId,
        goalName,
        plannedMinor,
      })),
      receivedIncomeThisPeriodMinor: sumMinor(
        convertItems(
          receivedIncome,
          'amountMinor',
          currency,
          rates,
          context,
        ).map((r) => r.amountMinor),
      ),
    },
    accounts: state,
    convertedAt: rates?.rateDate ?? null,
  };
}

export interface SafeToSpendView {
  /** The figure, its band, and the breakdown that explains it. */
  readonly result: SafeToSpendResult;
  readonly accounts: CountedAccounts;
  /** The ECB rate date when any amount was converted; else null (ADR-0008). */
  readonly convertedAt: string | null;
}

/**
 * The signed-in user's Safe to Spend, or null without a session or profile.
 * Throws as getSafeToSpendInput does. One computation per request, so every
 * component that shows it shows the same figure.
 */
export const getSafeToSpend = cache(
  async function getSafeToSpend(): Promise<SafeToSpendView | null> {
    const view = await getSafeToSpendInput();
    return (
      view && {
        result: computeSafeToSpend(view.input),
        accounts: view.accounts,
        convertedAt: view.convertedAt,
      }
    );
  },
);
