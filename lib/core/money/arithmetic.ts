/**
 * Money arithmetic: the slice of docs/domain/money-and-rounding.md#function-contract
 * the first total needs (M2-F01). The rest of that contract lands with the
 * first task that uses it.
 *
 * Every function is exact on integer minor units, and refuses rather than
 * guesses: a thrown error is a bug report, a plausible wrong number is a user
 * who trusted us and should not have.
 */

import type { Minor } from './parse';

export class MoneyError extends Error {
  override name = 'MoneyError';
}

/**
 * One currency per user for the MVP. A row in another currency is an error,
 * never a value to convert or silently add
 * (money-and-rounding.md#single-currency-per-user).
 */
export class MixedCurrencyError extends MoneyError {
  override name = 'MixedCurrencyError';

  constructor(
    readonly expected: string,
    readonly found: string,
    readonly context: string,
  ) {
    super(`${context}: expected ${expected}, found ${found}`);
  }
}

/**
 * The exact sum, `0` for an empty list. Checks that every value and the total
 * is a safe integer, so a leaked float or an overflow throws instead of
 * rounding quietly.
 */
export function sumMinor(values: readonly Minor[]): Minor {
  let total = 0;
  for (const value of values) {
    if (!Number.isSafeInteger(value)) {
      throw new MoneyError(`not an integer minor amount: ${String(value)}`);
    }
    total += value;
  }
  if (!Number.isSafeInteger(total)) {
    throw new MoneyError('total exceeds the safe-integer ceiling');
  }
  return total;
}

/** Throws MixedCurrencyError on the first item not in `expected`. */
export function assertSameCurrency(
  expected: string,
  items: readonly { currency: string }[],
  context: string,
): void {
  const stray = items.find((item) => item.currency !== expected);
  if (stray) throw new MixedCurrencyError(expected, stray.currency, context);
}

function assertOperands(numerator: number, denominator: number): void {
  if (!Number.isSafeInteger(numerator) || !Number.isSafeInteger(denominator)) {
    throw new MoneyError(
      `division needs integer operands: ${String(numerator)} / ${String(denominator)}`,
    );
  }
  if (denominator === 0) throw new MoneyError('division by zero');
}

/**
 * Divides, rounding halves away from zero (money-and-rounding.md#division-and-rounding):
 * 7 / 2 → 4, −7 / 2 → −4, 1 / 3 → 0. Exact for every safe integer, in BigInt.
 * Throws on a zero divisor: what an empty period means is the caller's
 * domain question, not a rounding one.
 */
export function divideRoundHalfUp(
  numerator: number,
  denominator: number,
): Minor {
  assertOperands(numerator, denominator);
  const negative = numerator < 0 !== denominator < 0 && numerator !== 0;
  const q = BigInt(Math.abs(numerator));
  const d = BigInt(Math.abs(denominator));
  const magnitude = Number((2n * q + d) / (2n * d));
  return negative ? -magnitude : magnitude;
}

/**
 * Divides, rounding toward positive infinity. The domain's one ceiling: the
 * required monthly contribution, because ₱3,333 × 3 misses ₱10,000 by a
 * centavo (money-and-rounding.md#rounding-direction-deliberately-chosen-per-site).
 */
export function divideRoundUp(numerator: number, denominator: number): Minor {
  assertOperands(numerator, denominator);
  const n = BigInt(numerator);
  const d = BigInt(denominator);
  // BigInt division truncates toward zero; step up when a positive quotient
  // left a remainder.
  const quotient = n / d;
  const remainder = n % d;
  const up = remainder !== 0n && remainder < 0n === d < 0n;
  return Number(up ? quotient + 1n : quotient);
}

function assertProduct(value: number): number {
  if (!Number.isSafeInteger(value)) {
    throw new MoneyError('allocation exceeds the safe-integer ceiling');
  }
  return value;
}

/**
 * Splits `totalMinor` across `weights` by largest remainder
 * (money-and-rounding.md#largest-remainder-allocation): each part is its
 * exact share truncated, and the leftover minor units go one each to the
 * largest remainders, ties to the lower index. The parts always sum to
 * `totalMinor` exactly, and the same input always gives the same parts.
 *
 * Remainders are integers, never float fractions. Throws on no weights, a
 * zero weight sum, a negative or non-integer weight, or an unsafe product.
 */
export function allocate(
  totalMinor: Minor,
  weights: readonly number[],
): Minor[] {
  if (!Number.isSafeInteger(totalMinor)) {
    throw new MoneyError(`not an integer minor amount: ${String(totalMinor)}`);
  }
  if (weights.some((w) => !Number.isSafeInteger(w) || w < 0)) {
    throw new MoneyError('weights must be non-negative integers');
  }
  const W = sumMinor(weights);
  if (W === 0)
    throw new MoneyError('nothing to allocate against: weights sum to 0');

  // Work on |total| and restore the sign at the end, so truncation is toward
  // zero and the leftover moves the same direction as the total.
  const sign = totalMinor < 0 ? -1 : 1;
  const magnitude = Math.abs(totalMinor);
  const floors: number[] = [];
  const remainders: number[] = [];
  for (const weight of weights) {
    const product = assertProduct(magnitude * weight);
    // Exact: for safe integers, the float quotient truncates to the true
    // integer quotient, so the remainder is an integer in 0..W-1.
    const quotient = Math.trunc(product / W);
    const remainder = product - quotient * W;
    floors.push(quotient);
    remainders.push(remainder);
  }

  const leftover = magnitude - sumMinor(floors);
  const order = remainders
    .map((remainder, index) => ({ remainder, index }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (const { index } of order.slice(0, leftover)) {
    floors[index] = (floors[index] ?? 0) + 1;
  }
  return floors.map((part) => (part === 0 ? 0 : sign * part));
}
