/**
 * The shared amount field (M3-B05): decimal text as typed, parsed once into
 * integer minor units, and required to be positive.
 *
 * Every money amount a user enters for a movement or a target — a transaction,
 * a transfer, a budget (M5-B03), a goal or a contribution (M6-B03) — is
 * positive: the direction lives elsewhere (a transaction's `type`), never in a
 * sign. An opening balance is the exception, since a card in debt starts
 * negative, so lib/validation/accounts.ts keeps its own field.
 *
 * Parsing follows docs/domain/money-and-rounding.md#parsing-at-the-boundary,
 * through the one parser in lib/core. Never parseFloat.
 */

import type { SupportedCurrency } from '@/lib/core/money/currency';
import { currencyExponent } from '@/lib/core/money/currency';
import {
  parseMoneyToMinor,
  type Minor,
  type ParseMoneyError,
} from '@/lib/core/money/parse';

export const AMOUNT_MESSAGES = {
  empty: 'Enter an amount.',
  not_a_number:
    "That doesn't look like an amount. Try something like 1,250.50.",
  too_many_decimals: (currency: SupportedCurrency) => {
    const places = currencyExponent(currency);
    return places === 0
      ? `${currency} amounts have no decimal places.`
      : `${currency} amounts have at most ${String(places)} decimal places.`;
  },
  ambiguous_separators:
    "We couldn't tell where the decimal point is. Try writing it as 1250.50.",
  foreign_currency: (currency: SupportedCurrency) =>
    `Enter it in ${currency}, the currency of the account.`,
  out_of_range: 'That amount is too large for us to store exactly.',
  /** Zero and negatives: the direction comes from the type, not a sign. */
  notPositive: 'Enter an amount greater than zero, without a minus sign.',
} as const;

export type PositiveAmountResult =
  { ok: true; minor: Minor } | { ok: false; message: string };

function parseErrorMessage(
  reason: ParseMoneyError,
  currency: SupportedCurrency,
): string {
  switch (reason) {
    case 'too_many_decimals':
    case 'foreign_currency':
      return AMOUNT_MESSAGES[reason](currency);
    default:
      return AMOUNT_MESSAGES[reason];
  }
}

/** The text's positive minor units in `currency`, or the message to show. */
export function parsePositiveAmount(
  text: string,
  currency: SupportedCurrency,
): PositiveAmountResult {
  const parsed = parseMoneyToMinor(text, currency);
  if (!parsed.ok) {
    return { ok: false, message: parseErrorMessage(parsed.reason, currency) };
  }
  if (parsed.minor <= 0) {
    return { ok: false, message: AMOUNT_MESSAGES.notPositive };
  }
  return { ok: true, minor: parsed.minor };
}
