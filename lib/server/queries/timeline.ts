// The Money Timeline: its input and the result (M8-B06).
//
// MAY BE IMPORTED BY: app/ Server Components.
//
// Built from the same accounts, scheduled_movements rows and unpaid rule
// occurrences (upcomingOccurrences) as Safe to Spend, so the two cannot disagree about what is coming. Three reads after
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
import {
  UNRECORDED_DAYS,
  unrecordedOccurrences,
  upcomingOccurrences,
  type RecordableOccurrence,
} from '@/lib/core/recurrence';
import {
  assertTimelineHorizon,
  buildMoneyTimeline,
  type RecordableEvents,
  type TimelineFilters,
  type TimelineHorizonDays,
  type TimelineInput,
  type TimelineInputEvent,
  type TimelineResult,
} from '@/lib/core/timeline';
import {
  toRecordable,
  toTimelineSchedule,
} from '@/lib/server/mappers/timeline';
import { logger, newRequestId } from '@/lib/server/logger';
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
  readonly recordable: RecordableEvents;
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
  const recurring = upcomingOccurrences(
    convertItems(rules, 'amountMinor', currency, rates, context),
    payments,
    today,
    until,
  ).map(({ rule, date }): TimelineInputEvent => ({
    sourceId: `${rule.id}:${date}`,
    sourceKind: 'recurring',
    date,
    label: rule.label,
    amountMinor: rule.amountMinor,
    direction: rule.direction,
    currency: rule.currency,
    accountId: rule.accountId,
    categoryId: rule.categoryId,
    recurringTransactionId: rule.id,
  }));

  const ruleById = new Map(rules.map((rule) => [rule.id, rule]));
  const recordable = Object.fromEntries(
    recurring.flatMap(({ sourceId, recurringTransactionId, date }) => {
      const rule = ruleById.get(recurringTransactionId ?? '');
      return rule ? [[sourceId, toRecordable(rule, date)] as const] : [];
    }),
  );

  return {
    recordable,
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
  readonly recordable: RecordableEvents;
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
    recordable: view.recordable,
    accounts: view.accounts,
    convertedAt: view.convertedAt,
  };
}

/**
 * The signed-in user's recurring bills and income of the last 31 days with
 * nothing recorded (M8-F06), the most recent first. In their own currencies:
 * no balance counts them, so nothing is converted. The same function as the
 * timeline's, over the days before today, so which accounts and rules count
 * cannot differ.
 *
 * Null when they cannot be read: no figure depends on them, so a failure here
 * must not take the forecast down. Empty without a profile.
 */
export async function getUnrecorded(): Promise<
  readonly RecordableOccurrence[] | null
> {
  const profile = await getProfile();
  if (!profile) return [];
  const today = toCalendarDate(todayIn(profile.timezone), 'today');
  try {
    const supabase = await createServerSupabaseClient();
    const { data, error } = await supabase.rpc('timeline_schedule', {
      p_today: addDays(today, -UNRECORDED_DAYS),
      p_until: addDays(today, -1),
    });
    if (error) throw new Error(error.code);
    const { rules, payments } = toTimelineSchedule(data);
    return unrecordedOccurrences(rules, payments, today).map(({ rule, date }) =>
      toRecordable(rule, date),
    );
  } catch {
    logger.error('timeline.unrecorded_failed', {
      requestId: newRequestId(),
      route: '/timeline',
      errorMessage: 'unrecorded bills read failed',
    });
    return null;
  }
}
