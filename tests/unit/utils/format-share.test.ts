import { describe, expect, it } from 'vitest';

import { formatShareBps } from '@/lib/utils/format-share';

describe('formatShareBps', () => {
  it.each([
    [10_000, '100.00%'],
    [3334, '33.34%'],
    [3333, '33.33%'],
    [1, '0.01%'],
    [0, '0.00%'],
    [3692, '36.92%'],
  ])('%d bps → %s', (bps, expected) => {
    expect(formatShareBps(bps)).toBe(expected);
  });

  it('shows shares that sum to 10,000 bps as figures that sum to 100.00%', () => {
    // Two decimals of a percent are exactly basis points: no display rounding.
    const shown = [3334, 3333, 3333].map((b) =>
      Number(formatShareBps(b).slice(0, -1)),
    );
    expect(shown.reduce((a, b) => a + b, 0).toFixed(2)).toBe('100.00');
  });

  it('refuses a non-integer basis-point count', () => {
    expect(() => formatShareBps(33.5)).toThrow(RangeError);
  });
});

describe('formatPercentUsed (M5-F01)', () => {
  it('is a whole percent, rounded down so under-budget never reads 100%', async () => {
    const { formatPercentUsed } = await import('@/lib/utils/format-share');
    expect(formatPercentUsed(100 / 3)).toBe('33%');
    expect(formatPercentUsed(99.6)).toBe('99%');
    expect(formatPercentUsed(100)).toBe('100%');
    expect(formatPercentUsed(120)).toBe('120%');
    expect(formatPercentUsed(0)).toBe('0%');
  });

  it('refuses a value that is not a number', async () => {
    const { formatPercentUsed } = await import('@/lib/utils/format-share');
    expect(() => formatPercentUsed(Number.NaN)).toThrow(RangeError);
  });
});
