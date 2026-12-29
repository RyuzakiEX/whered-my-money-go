// The Money Timeline: its input and the result (M8-B06).
//
// MAY BE IMPORTED BY: app/ Server Components.
//
// Built from the same accounts and the same scheduled_movements rows as Safe
// to Spend, so the two cannot disagree about what is coming. Three reads after
// the auth check, plus the exchange rates when a currency differs. The count
// does not grow with accounts, rules or transactions. RLS scopes every read.
//
// Expansion is bounded by the database's 200 rules per user and by the 90-day
// horizon: at most 13 weekly dates each, 2,600 in all.
//
// Cached per request only (cache()). The mutations already invalidate the
// `timeline` tag; caching across requests under it is M9-B08's, as for the
// dashboard and Safe to Spend.

import { cache } from 'react';

import { spendableBalanceMinor } from '@/lib/core/accounts/spendable-balance';
import { addDays, toCalendarDate } from '@/lib/core/dates/calendar-date';
import { convertItems } from '@/lib/core/money/convert';
import { dedupeMaterialized, expandOccurrences } from '@/lib/core/recurrence';
import {
  assertTimelineHorizon,
  buildMoneyTimeline,
  type TimelineFilters,
  type TimelineHorizonDays,
  type TimelineInput,
  type TimelineInputEvent,
  type TimelineResult,
} from '@/lib/core/timeline';
import { toTimelineSchedule } from '@/lib/server/mappers/timeline';
import { listAccounts } from '@/lib/server/queries/accounts';
import { ratesFor } from '@/lib/server/queries/exchange-rates';
import { getProfile } from '@/lib/server/queries/profile';
import {
  countedAccounts,
  type CountedAccounts,
} from '@/lib/server/queries/safe-to-spend';
import { createServerSupabaseClient } from '@/lib/server/supabase/server';
import { todayIn } from '@/lib/utils/today';

export interface TimelineInputView {
  readonly input: TimelineInput;
  /** There were too many rows: the input stops before the horizon does. */
  readonly truncated: boolean;
  readonly accounts: CountedAccounts;
  /** The ECB rate date when any amount was converted; else null (ADR-0008). */
  readonly convertedAt: string | null;
}

/**
 * The signed-in user's input, or null without a session or profile. Throws
 * InvalidHorizonError on a horizon that is not 7, 30, 60 or 90; also on an
 * infrastructure failure, and MixedCurrencyError when an amount needs a rate
 * and none is stored: a wrong forecast must not render as a right one.
 */
export const getTimelineInput = cache(async function getTimelineInput(
  horizonDays: TimelineHorizonDays,
): Promise<TimelineInputView | null> {
  assertTimelineHorizon(horizonDays);
  const profile = await getProfile();
  if (!profile) return null;
  const { currency } = profile;

  // The user's calendar, not UTC's: both ends of the horizon come from it.
  const today = toCalendarDate(todayIn(profile.timezone), 'today');
  const until = addDays(today, horizonDays);

  const supabase = await createServerSupabaseClient();
  const [accounts, schedule] = await Promise.all([
    listAccounts(),
    supabase.rpc('timeline_schedule', { p_today: today, p_until: until }),
  ]);
  if (schedule.error) {
    throw new Error(`timeline schedule read failed: ${schedule.error.code}`);
  }
  const { scheduled, completeThrough, rules, payments } = toTimelineSchedule(
    schedule.data,
  );
  const { counted, state } = countedAccounts(accounts);
  const rates = await ratesFor(currency, counted, scheduled, rules);
  const context = 'timeline';

  // Converted one by one, unlike Safe to Spend's lines, which share one
  // rounding per term: an event must not change by a centavo when the horizon
  // does. The two can differ by that much on a foreign-currency bill.
  const convertedRules = new Map(
    convertItems(rules, 'amountMinor', currency, rates, context).map((rule) => [
      rule.id,
      rule,
    ]),
  );
  const occurrences = rules.flatMap((rule) =>
    expandOccurrences(rule, today, until).map((date) => ({
      ruleId: rule.id,
      date,
    })),
  );
  const { remaining } = dedupeMaterialized(occurrences, payments, rules);
  const recurring = remaining.flatMap(
    ({ ruleId, date }): TimelineInputEvent[] => {
      const rule = convertedRules.get(ruleId);
      if (!rule) return [];
      return [
        {
          sourceId: `${ruleId}:${date}`,
          sourceKind: 'recurring',
          date,
          label: rule.label,
          amountMinor: rule.amountMinor,
          direction: rule.direction,
          currency: rule.currency,
          accountId: rule.accountId,
          categoryId: rule.categoryId,
          recurringTransactionId: ruleId,
        },
      ];
    },
  );

  return {
    input: {
      today,
      horizonDays,
      currency,
      openingBalanceMinor: spendableBalanceMinor(
        convertItems(counted, 'balanceMinor', currency, rates, context),
        currency,
      ),
      events: [
        ...convertItems(scheduled, 'amountMinor', currency, rates, context),
        ...recurring,
      ].filter(
        (event) =>
          // Under half a centavo in the profile currency: no event.
          event.amountMinor > 0 &&
          (completeThrough === null || event.date <= completeThrough),
      ),
    },
    truncated: completeThrough !== null,
    accounts: state,
    convertedAt: rates?.rateDate ?? null,
  };
});

export interface TimelineView {
  readonly result: TimelineResult;
  readonly accounts: CountedAccounts;
  readonly convertedAt: string | null;
}

/**
 * The signed-in user's timeline, or null without a session or profile. Throws
 * as getTimelineInput does. The filters apply after the read, so two views of
 * one horizon in a request share it.
 */
export async function getTimeline(
  horizonDays: TimelineHorizonDays,
  filters: TimelineFilters = {},
): Promise<TimelineView | null> {
  const view = await getTimelineInput(horizonDays);
  if (!view) return null;
  const result = buildMoneyTimeline({ ...view.input, filters });
  return {
    result: { ...result, truncated: result.truncated || view.truncated },
    accounts: view.accounts,
    convertedAt: view.convertedAt,
  };
}
