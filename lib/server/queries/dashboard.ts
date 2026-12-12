// The dashboard summary (M4-B03).
//
// MAY BE IMPORTED BY: app/ Server Components.
//
// Everything the dashboard shows, from a fixed set of round trips that runs
// in parallel once today is known: the profile (shared with the layout via
// React's cache()), the accounts with their balances embedded, one
// dashboard_totals call for every sum, and the recent-transactions page. The
// count does not grow with accounts, categories or transactions.
//
// SQL sums rows; lib/core makes the judgements (ADR-0003): the monthly
// figures, their deltas, the cash-flow buckets and the category shares are
// computed from the sums by the M4-B01/B02 functions, the same code the unit
// tests pin.
//
// Sums in a currency other than the profile's (an account kept from before a
// currency change) are converted into it at the latest ECB rate before
// lib/core sees them (ADR-0008); `convertedAt` says so. The rates are read
// only when such a sum exists, so the usual case adds no round trip.
//
// Cached per request only (cache()). Every mutation already invalidates the
// `dashboard` tag (lib/server/cache/revalidate.ts); caching across requests
// under it is deferred — decided 2026-12-07, see the M4-B03 row.

import { cache } from 'react';

import {
  type CategoryBreakdown,
  categoryBreakdown,
} from '@/lib/core/aggregates/breakdown';
import {
  type CashFlowSeries,
  cashFlowSeries,
} from '@/lib/core/aggregates/cashflow';
import {
  type MonthlyAggregates,
  monthlyAggregates,
  monthOverMonthDelta,
} from '@/lib/core/aggregates/monthly';
import { spendableBalanceMinor } from '@/lib/core/accounts/spendable-balance';
import {
  type DateRange,
  type DateRangePreset,
  presetRange,
} from '@/lib/core/dates/date-range';
import { convertItems } from '@/lib/core/money/convert';
import type { SupportedCurrency } from '@/lib/core/money/currency';
import type { Minor } from '@/lib/core/money/parse';
import type { Account, TransactionListItem } from '@/lib/core/types';
import { toDashboardTotalRows } from '@/lib/server/mappers/dashboard';
import { listAccounts } from '@/lib/server/queries/accounts';
import { ratesFor } from '@/lib/server/queries/exchange-rates';
import { getProfile } from '@/lib/server/queries/profile';
import { listTransactions } from '@/lib/server/queries/transactions';
import { createServerSupabaseClient } from '@/lib/server/supabase/server';
import { todayIn } from '@/lib/utils/today';

/** How many of the latest actual transactions the widget shows (M4-F04). */
export const RECENT_TRANSACTIONS_LIMIT = 10;

export interface DashboardSummaryOptions {
  /** The cash-flow chart's range; this month by default. */
  readonly range?: DateRangePreset;
}

export interface DashboardSummary {
  /** The user's local today; every figure below counts actuals up to it. */
  readonly today: string;
  readonly currency: SupportedCurrency;
  /** This calendar month. */
  readonly period: DateRange;
  readonly accounts: readonly Account[];
  /** The Accounts page total: active, non-excluded accounts. */
  readonly balanceMinor: Minor;
  readonly current: MonthlyAggregates;
  readonly prior: MonthlyAggregates;
  /** current − prior, per figure. */
  readonly delta: MonthlyAggregates;
  /**
   * Whether any actual income or expense was recorded in each month. A ₱0
   * figure with no activity is "nothing yet", not a real zero (M4-F01).
   */
  readonly activity: { readonly current: boolean; readonly prior: boolean };
  readonly range: DateRange;
  readonly cashFlow: CashFlowSeries;
  readonly breakdown: CategoryBreakdown;
  /**
   * The ECB rate date when any figure above includes an amount converted from
   * another currency (ADR-0008); null when every amount was already in
   * `currency`.
   */
  readonly convertedAt: string | null;
  /** Newest first; actual only, never scheduled. */
  readonly recent: readonly TransactionListItem[];
}

/**
 * The signed-in user's dashboard, or null without a session or profile.
 * Throws on an infrastructure failure, and on data lib/core refuses (a
 * mixed-currency row): a wrong figure must not render as a right one.
 */
export const getDashboardSummary = cache(async function getDashboardSummary(
  options: DashboardSummaryOptions = {},
): Promise<DashboardSummary | null> {
  const profile = await getProfile();
  if (!profile) return null;

  const today = todayIn(profile.timezone);
  const period = presetRange('this-month', today);
  const prior = presetRange('last-month', today);
  const range = presetRange(options.range ?? 'this-month', today);

  const supabase = await createServerSupabaseClient();
  const [accounts, totals, recent] = await Promise.all([
    listAccounts(),
    supabase.rpc('dashboard_totals', {
      p_today: today,
      p_range_from: range.from,
      p_range_to: range.to,
      p_period_start: period.from,
      p_period_end: period.to,
      p_prior_start: prior.from,
      p_prior_end: prior.to,
    }),
    listTransactions({ to: today, limit: RECENT_TRANSACTIONS_LIMIT }),
  ]);
  if (totals.error) {
    throw new Error(`dashboard totals read failed: ${totals.error.code}`);
  }

  const totalRows = toDashboardTotalRows(totals.data, {
    periodStart: period.from,
    priorStart: prior.from,
  });
  const currency = profile.currency;
  const bounds = { today, currency };

  // Only counted accounts enter the balance; an archived account in another
  // currency must not trigger a conversion (or its failure).
  const counted = accounts.filter(
    (a) => a.archivedAt === null && !a.excludeFromSafeToSpend,
  );
  const rates = await ratesFor(
    currency,
    counted,
    totalRows.periods,
    totalRows.daily,
    totalRows.categoryRows,
  );
  const context = 'dashboard';
  // Rows that add up to one figure convert as one (convertItems' groupBy),
  // so a converted figure equals the sum of its converted parts: the period
  // rows ARE the tiles; the category rows are this month's expenses, split
  // into slices that must sum to the expenses tile; the daily rows of each
  // type must sum to the cash-flow totals.
  const rows = {
    ...totalRows,
    periods: convertItems(
      totalRows.periods,
      'amountMinor',
      currency,
      rates,
      context,
    ),
    daily: convertItems(
      totalRows.daily,
      'amountMinor',
      currency,
      rates,
      context,
      {
        groupBy: (r) => r.type,
      },
    ),
    categoryRows: convertItems(
      totalRows.categoryRows,
      'amountMinor',
      currency,
      rates,
      context,
      { groupBy: () => 'expenses' },
    ),
  };

  const current = monthlyAggregates(rows.periods, {
    ...bounds,
    periodStart: period.from,
    periodEnd: period.to,
  });
  const priorFigures = monthlyAggregates(rows.periods, {
    ...bounds,
    periodStart: prior.from,
    periodEnd: prior.to,
  });

  return {
    today,
    currency,
    period,
    accounts,
    balanceMinor: spendableBalanceMinor(
      convertItems(counted, 'balanceMinor', currency, rates, context),
      currency,
    ),
    current,
    prior: priorFigures,
    delta: monthOverMonthDelta(current, priorFigures),
    activity: {
      current: rows.periods.some((r) => r.occurredOn === period.from),
      prior: rows.periods.some((r) => r.occurredOn === prior.from),
    },
    range,
    cashFlow: cashFlowSeries(rows.daily, {
      ...bounds,
      from: range.from,
      to: range.to,
    }),
    breakdown: categoryBreakdown(rows.categoryRows, rows.categories, {
      ...bounds,
      periodStart: period.from,
      periodEnd: period.to,
    }),
    recent: recent.items,
    convertedAt: rates?.rateDate ?? null,
  };
});
