/**
 * The timeline's URL params (M8-F02), by the same rules as the transactions
 * view's (transaction-filters.ts): short keys, defaults omitted, and each one
 * validated on its own, so a hand-edited one falls back instead of throwing.
 *
 * Shared by the page (reads the URL) and the controls (write it).
 */

import { z } from 'zod';

import {
  TIMELINE_HORIZONS,
  type TimelineDirection,
  type TimelineFilters,
  type TimelineHorizonDays,
} from '@/lib/core/timeline';

import { single, type SearchParams } from './search-params';

export const DEFAULT_HORIZON: TimelineHorizonDays = 30;

export interface TimelineParams {
  readonly horizon: TimelineHorizonDays;
  readonly account?: string;
  readonly category?: string;
  readonly direction?: TimelineDirection;
}

const uuid = z.uuid();
const direction = z.enum(['in', 'out']);

export function parseTimelineParams(params: SearchParams): TimelineParams {
  const horizon = single(params['horizon']);
  const account = uuid.safeParse(single(params['account']));
  const category = uuid.safeParse(single(params['category']));
  const way = direction.safeParse(single(params['direction']));
  return {
    // Matched as text, so `07` and `7.0` are not horizons either.
    horizon:
      TIMELINE_HORIZONS.find((days) => String(days) === horizon) ??
      DEFAULT_HORIZON,
    ...(account.success ? { account: account.data } : {}),
    ...(category.success ? { category: category.data } : {}),
    ...(way.success ? { direction: way.data } : {}),
  };
}

/** The query string for `params`: `''` for the default view. */
export function timelineParamsToSearch(params: TimelineParams): string {
  const search = new URLSearchParams();
  if (params.horizon !== DEFAULT_HORIZON) {
    search.set('horizon', String(params.horizon));
  }
  for (const key of ['account', 'category', 'direction'] as const) {
    const value = params[key];
    if (value !== undefined) search.set(key, value);
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}

/** What buildMoneyTimeline takes. The horizon is not a filter. */
export function toTimelineFilters(params: TimelineParams): TimelineFilters {
  return {
    ...(params.account ? { accountIds: [params.account] } : {}),
    ...(params.category ? { categoryIds: [params.category] } : {}),
    ...(params.direction ? { directions: [params.direction] } : {}),
  };
}

/**
 * `params` without an account or category that is not offered. A saved link
 * can name one since archived, left out or deleted; it falls back like any
 * other value that means nothing, rather than match nothing unexplained.
 */
export function keepOffered(
  params: TimelineParams,
  accounts: readonly { readonly id: string }[],
  categories: readonly { readonly id: string }[],
): TimelineParams {
  const { account, category, ...rest } = params;
  const offered = (list: readonly { readonly id: string }[], id: string) =>
    list.some((item) => item.id === id);
  return {
    ...rest,
    ...(account && offered(accounts, account) ? { account } : {}),
    ...(category && offered(categories, category) ? { category } : {}),
  };
}
