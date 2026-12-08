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
