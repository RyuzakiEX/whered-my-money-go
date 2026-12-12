/**
 * Display conversion between allowlisted currencies (ADR-0008, M9-B12).
 *
 * Amounts stay in the currency they were recorded in; a total that spans
 * currencies is converted into the profile currency when it is shown, at the
 * latest stored ECB rate. The rates are INJECTED, like `today`: this module
 * does no I/O and reads no clock.
 *
 * Exact: a rate arrives as decimal text and becomes a BigInt fraction, the
 * whole conversion is one BigInt product and quotient, and it rounds once,
 * half away from zero (money-and-rounding.md#division-and-rounding). No float
 * touches it — a float rate is exactly the drift ADR-0005 exists to prevent.
 */

import {
  allocate,
  MixedCurrencyError,
  MoneyError,
  sumMinor,
} from './arithmetic';
import { currencyExponent, type SupportedCurrency } from './currency';
import type { Minor } from './parse';

/** The ECB rates as `latest_exchange_rates()` returns them. */
export interface ExchangeRates {
  /** The ECB publication date the rates are for, `YYYY-MM-DD`. */
  readonly rateDate: string;
  /** Units of each currency one euro buys, as exact decimal text. */
  readonly perEur: Readonly<Record<Exclude<SupportedCurrency, 'EUR'>, string>>;
}

export interface RateFraction {
  readonly numerator: bigint;
  readonly denominator: bigint;
}

/** Plain decimal digits only: no sign, exponent, grouping or spaces. */
const DECIMAL = /^(\d+)(?:\.(\d+))?$/;

/** A positive decimal string as an exact fraction. Throws on anything else. */
export function parseRate(text: string): RateFraction {
  const match = DECIMAL.exec(text);
  if (!match)
    throw new MoneyError(`not a decimal rate: ${JSON.stringify(text)}`);
  const whole = match[1] ?? '';
  const fraction = match[2] ?? '';
  const numerator = BigInt(whole + fraction);
  if (numerator === 0n)
    throw new MoneyError('a rate must be greater than zero');
  return { numerator, denominator: 10n ** BigInt(fraction.length) };
}

function perEur(
  currency: SupportedCurrency,
  rates: ExchangeRates,
): RateFraction {
  if (currency === 'EUR') return { numerator: 1n, denominator: 1n };
  return parseRate(rates.perEur[currency]);
}

/** numerator ÷ denominator (denominator > 0), halves away from zero. */
function divideHalfAwayFromZero(
  numerator: bigint,
  denominator: bigint,
): bigint {
  const quotient = numerator / denominator; // truncates toward zero
  const remainder = numerator % denominator; // takes the numerator's sign
  const twice = (remainder < 0n ? -remainder : remainder) * 2n;
  if (twice < denominator) return quotient;
  return numerator < 0n ? quotient - 1n : quotient + 1n;
}

/**
 * `amountMinor` of `from`, in minor units of `to`. Within one currency it is
 * returned unchanged and needs no rates; across currencies without rates it
 * throws MixedCurrencyError — a total must never add two currencies as one.
 */
export function convertMinor(
  amountMinor: Minor,
  from: SupportedCurrency,
  to: SupportedCurrency,
  rates: ExchangeRates | null,
  context = 'conversion',
): Minor {
  if (!Number.isSafeInteger(amountMinor)) {
    throw new MoneyError(`not an integer minor amount: ${String(amountMinor)}`);
  }
  if (from === to) return amountMinor;
  if (rates === null) throw new MixedCurrencyError(to, from, context);

  const source = perEur(from, rates);
  const target = perEur(to, rates);
  // amount ÷ 10^exp(from) is the amount in major units; ÷ per_eur(from) is
  // euros; × per_eur(to) is major units of `to`; × 10^exp(to) is minor units.
  const numerator =
    BigInt(amountMinor) *
    source.denominator *
    target.numerator *
    10n ** BigInt(currencyExponent(to));
  const denominator =
    source.numerator *
    target.denominator *
    10n ** BigInt(currencyExponent(from));
  const result = divideHalfAwayFromZero(numerator, denominator);
  if (
    result > BigInt(Number.MAX_SAFE_INTEGER) ||
    result < BigInt(Number.MIN_SAFE_INTEGER)
  ) {
    throw new MoneyError('converted amount exceeds the safe-integer ceiling');
  }
  return Number(result);
}

export interface ConvertItemsOptions<T> {
  /**
   * Items that roll up into ONE figure on screen share a key (e.g. every
   * category row of a month's expenses). Each key's foreign items, per
   * currency, are summed exactly, converted ONCE, and the converted total is
   * split back over them by largest remainder (`allocate`) — so the parts
   * always add up to the figure they roll into. Without it, each item rounds
   * on its own, and two ₱8.325… slices of a ₱16.65 total show as ₱16.66.
   */
  readonly groupBy?: (item: T) => string;
}

/**
 * Each item with `field` (a number field: an amount in minor units) converted
 * into `to` and its `currency` set to `to`, so the lib/core functions that
 * assert one currency accept them. Items already in `to` come back as they
 * are and need no rates.
 *
 * Callers pass sums (one per category, day or account), never single
 * transactions. Each item rounds once; with `groupBy`, each group rounds once.
 */
export function convertItems<
  T extends { readonly currency: SupportedCurrency },
  K extends keyof T,
>(
  items: readonly T[],
  field: K & { [P in K]: T[P] extends number ? P : never }[K],
  to: SupportedCurrency,
  rates: ExchangeRates | null,
  context: string,
  options: ConvertItemsOptions<T> = {},
): T[] {
  const converted = new Map<number, Minor>();
  const amountOf = (item: T) => item[field] as Minor;

  const { groupBy } = options;
  if (groupBy) {
    const groups = new Map<
      string,
      { from: SupportedCurrency; indices: number[]; amounts: Minor[] }
    >();
    items.forEach((item, index) => {
      if (item.currency === to) return;
      const key = `${item.currency}\u0000${groupBy(item)}`;
      const group = groups.get(key) ?? {
        from: item.currency,
        indices: [],
        amounts: [],
      };
      group.indices.push(index);
      group.amounts.push(amountOf(item));
      groups.set(key, group);
    });
    for (const { from, indices, amounts } of groups.values()) {
      const total = convertMinor(sumMinor(amounts), from, to, rates, context);
      // allocate() needs non-negative weights with a positive sum: flows are
      // never negative, and an all-zero group converts to zeros.
      const parts = amounts.every((a) => a === 0)
        ? amounts.map(() => 0)
        : allocate(total, amounts);
      parts.forEach((part, n) => converted.set(indices[n] ?? -1, part));
    }
  }

  return items.map((item, index) => {
    if (item.currency === to) return item;
    return {
      ...item,
      [field]:
        converted.get(index) ??
        convertMinor(amountOf(item), item.currency, to, rates, context),
      currency: to,
    };
  });
}

/** Whether any item is in a currency other than `to`. */
export function needsConversion(
  items: readonly { readonly currency: SupportedCurrency }[],
  to: SupportedCurrency,
): boolean {
  return items.some((item) => item.currency !== to);
}
