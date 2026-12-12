// Exchange-rate reads (M9-B12, ADR-0008).
//
// MAY BE IMPORTED BY: lib/server/queries, app/ Server Components.
//
// The rates are reference data, the same for every user, read through
// latest_exchange_rates() (security definer; no client can select the table).
// Throws on an infrastructure failure, like every read.

import { cache } from 'react';

import type { ExchangeRates } from '@/lib/core/money/convert';
import { needsConversion } from '@/lib/core/money/convert';
import type { SupportedCurrency } from '@/lib/core/money/currency';
import { toExchangeRates } from '@/lib/server/mappers/exchange-rates';
import { createServerSupabaseClient } from '@/lib/server/supabase/server';

/**
 * The latest complete set of ECB rates, or null when none is stored yet.
 * cache(): the page and a widget asking in one request share one round trip.
 */
export const getExchangeRates = cache(
  async (): Promise<ExchangeRates | null> => {
    const supabase = await createServerSupabaseClient();
    const { data, error } = await supabase.rpc('latest_exchange_rates');
    if (error) {
      throw new Error(`exchange rates read failed: ${error.code}`);
    }
    return toExchangeRates(data);
  },
);

/**
 * The rates when any item is in a currency other than `to`, else null without
 * a round trip: a user whose figures are all in their profile currency never
 * needs one, and never sees a conversion note.
 */
export async function ratesFor(
  to: SupportedCurrency,
  ...groups: readonly (readonly { readonly currency: SupportedCurrency }[])[]
): Promise<ExchangeRates | null> {
  return groups.some((items) => needsConversion(items, to))
    ? getExchangeRates()
    : null;
}
