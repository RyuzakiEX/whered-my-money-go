/**
 * The status bands (M7-B02), per docs/domain/safe-to-spend.md#status-bands:
 *
 *   green  total > 15% of the period's income
 *   amber  total > 0, and not green
 *   red    total <= 0
 *
 * Relative to the user's own income, because ₱5,000 left is comfortable for
 * one person and alarming for another.
 */

import { sumMinor } from '../money/arithmetic';
import type { Minor } from '../money/parse';
import { InvalidSafeToSpendInputError } from './errors';

/**
 * The share of the period's income that must be left over, and then some, to
 * call it comfortable. An opinionated default, not a derived truth: tune it
 * here, and only here.
 */
export const GREEN_BUFFER_PERCENT = 15;

export const SAFE_TO_SPEND_STATUSES = ['green', 'amber', 'red'] as const;

/** The band the UI renders as a colour AND as text. */
export type SafeToSpendStatus = (typeof SAFE_TO_SPEND_STATUSES)[number];

export function safeToSpendStatus({
  totalMinor,
  periodIncomeMinor,
}: {
  readonly totalMinor: Minor;
  /** Expected income plus what was already received this period. */
  readonly periodIncomeMinor: Minor;
}): SafeToSpendStatus {
  sumMinor([totalMinor, 0]); // refuses a fraction
  sumMinor([periodIncomeMinor, 0]);
  if (periodIncomeMinor < 0) {
    throw new InvalidSafeToSpendInputError('period income cannot be negative');
  }

  if (totalMinor <= 0) return 'red';
  // No known income: the threshold would be 0 and any positive total green.
  // A comfortable buffer against unknown income is a claim the data does not
  // support, so green is unreachable.
  if (periodIncomeMinor === 0) return 'amber';
  // Exact integers: the threshold is rarely a whole centavo, and the products
  // pass 2^53 before the amounts do.
  return BigInt(totalMinor) * 100n >
    BigInt(periodIncomeMinor) * BigInt(GREEN_BUFFER_PERCENT)
    ? 'green'
    : 'amber';
}
