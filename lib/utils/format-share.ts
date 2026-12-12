// A category's share of spending, for display (M4-F03). Shares arrive as
// integer basis points allocated by largest remainder so they sum to exactly
// 10,000 (lib/core/money/arithmetic.ts#allocate). Two decimals of a percent
// are exactly one basis point, so the displayed figures sum to exactly
// 100.00% too: this formats, it never rounds.

const formatters = new Map<string, Intl.NumberFormat>();

/** `36.92%` from `3692`. */
export function formatShareBps(bps: number, locale = 'en-PH'): string {
  if (!Number.isSafeInteger(bps)) {
    throw new RangeError(`not an integer basis-point count: ${String(bps)}`);
  }
  let formatter = formatters.get(locale);
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, {
      style: 'percent',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    formatters.set(locale, formatter);
  }
  // The display edge: the one place a share becomes a fraction, as text.
  return formatter.format(bps / 10_000);
}

const percentFormatters = new Map<string, Intl.NumberFormat>();

/**
 * `33%` from a budget's `percentUsed` (33.333…), for a screen reader or a
 * label. Rounded DOWN, so a budget at 99.6% never reads as 100% while it is
 * still under: "100%" is reached only by spending the whole limit. May exceed
 * 100 (`120%`): the overspend is real.
 */
export function formatPercentUsed(percent: number, locale = 'en-PH'): string {
  if (!Number.isFinite(percent)) {
    throw new RangeError(`not a percentage: ${String(percent)}`);
  }
  let formatter = percentFormatters.get(locale);
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, {
      style: 'percent',
      maximumFractionDigits: 0,
    });
    percentFormatters.set(locale, formatter);
  }
  return formatter.format(Math.floor(percent) / 100);
}
