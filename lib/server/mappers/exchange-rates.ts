// Maps latest_exchange_rates()' jsonb (M9-B11) into lib/core's ExchangeRates.
//
// Parsed, not cast: each rate must arrive as decimal TEXT. A JSON number here
// would mean it already passed through a float, so it is refused rather than
// converted (ADR-0008).

import { z } from 'zod';

import type { ExchangeRates } from '@/lib/core/money/convert';
import type { Json } from '@/types/database';

const decimal = z.string().regex(/^\d+(\.\d+)?$/, 'rate is not decimal text');

const latestSchema = z
  .object({
    rate_date: z.iso.date(),
    per_eur: z.object({ PHP: decimal, USD: decimal, JPY: decimal }),
  })
  .nullable();

/** The latest complete set of rates, or null when none is stored yet. */
export function toExchangeRates(json: Json): ExchangeRates | null {
  const parsed = latestSchema.parse(json);
  if (parsed === null) return null;
  return { rateDate: parsed.rate_date, perEur: parsed.per_eur };
}
