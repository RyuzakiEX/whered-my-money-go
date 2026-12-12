import { describe, expect, it } from 'vitest';

import { MixedCurrencyError, MoneyError } from '@/lib/core/money/arithmetic';
import {
  convertItems,
  convertMinor,
  type ExchangeRates,
  parseRate,
} from '@/lib/core/money/convert';

/**
 * Display conversion (ADR-0008, M9-B12). Expected values are worked exactly
 * with rational arithmetic, not floats: amount × per_eur(to) × 10^exp(to) ÷
 * (per_eur(from) × 10^exp(from)), rounded once, half away from zero.
 */
const RATES: ExchangeRates = {
  rateDate: '2026-12-11',
  perEur: { PHP: '69.2920000000', USD: '1.0820000000', JPY: '174.4200000000' },
};

describe('parseRate', () => {
  it('reads a decimal string exactly', () => {
    expect(parseRate('1.082')).toEqual({
      numerator: 1082n,
      denominator: 1000n,
    });
    expect(parseRate('174.4200000000')).toEqual({
      numerator: 1744200000000n,
      denominator: 10000000000n,
    });
    expect(parseRate('70')).toEqual({ numerator: 70n, denominator: 1n });
  });

  it.each(['0', '0.0000', '-1.5', '1e3', 'abc', '', '1.', '.5', ' 1.0'])(
    'refuses %j',
    (text) => {
      expect(() => parseRate(text)).toThrow(MoneyError);
    },
  );
});

describe('convertMinor', () => {
  it('returns the amount unchanged within one currency, needing no rate', () => {
    expect(convertMinor(123456, 'PHP', 'PHP', null)).toBe(123456);
  });

  it('converts through the euro with one rounding', () => {
    // $100.00 → ₱6,404.0665… → ₱6,404.07
    expect(convertMinor(10_000, 'USD', 'PHP', RATES)).toBe(640_407);
    // ₱1,234.56 → $19.2777… → $19.28
    expect(convertMinor(123_456, 'PHP', 'USD', RATES)).toBe(1_928);
  });

  it('is exact where the rate makes it exact', () => {
    expect(convertMinor(1_000, 'EUR', 'PHP', RATES)).toBe(69_292);
    expect(convertMinor(69_292, 'PHP', 'EUR', RATES)).toBe(1_000);
  });

  it('respects a zero-decimal currency on either side', () => {
    // ¥1,000 → ₱397.270955… → ₱397.27
    expect(convertMinor(1_000, 'JPY', 'PHP', RATES)).toBe(39_727);
    // ₱5,000.00 → ¥12,585.87 → ¥12,586, never ¥1,258,587 of phantom sen
    expect(convertMinor(500_000, 'PHP', 'JPY', RATES)).toBe(12_586);
    // ₱1.00 → ¥2.517 → ¥3
    expect(convertMinor(100, 'PHP', 'JPY', RATES)).toBe(3);
  });

  it('rounds halves away from zero, symmetrically for negatives', () => {
    const half: ExchangeRates = {
      ...RATES,
      perEur: { ...RATES.perEur, PHP: '69.5' },
    };
    // €0.01 → ₱0.695 → 69.5 centavos
    expect(convertMinor(1, 'EUR', 'PHP', half)).toBe(70);
    expect(convertMinor(-1, 'EUR', 'PHP', half)).toBe(-70);
    expect(convertMinor(-10_000, 'USD', 'PHP', RATES)).toBe(-640_407);
  });

  it('keeps zero zero', () => {
    expect(convertMinor(0, 'USD', 'PHP', RATES)).toBe(0);
  });

  it('refuses to convert across currencies without rates', () => {
    expect(() => convertMinor(100, 'USD', 'PHP', null)).toThrow(
      MixedCurrencyError,
    );
  });

  it('refuses a float or an unsafe amount rather than rounding it quietly', () => {
    expect(() => convertMinor(100.5, 'USD', 'PHP', RATES)).toThrow(MoneyError);
    expect(() =>
      convertMinor(Number.MAX_SAFE_INTEGER, 'EUR', 'PHP', RATES),
    ).toThrow(MoneyError);
  });

  it('refuses a malformed rate', () => {
    const broken: ExchangeRates = {
      ...RATES,
      perEur: { ...RATES.perEur, USD: '1,082' },
    };
    expect(() => convertMinor(100, 'USD', 'PHP', broken)).toThrow(MoneyError);
  });
});

describe('convertItems', () => {
  const rows = [
    { id: 'a', currency: 'PHP' as const, amountMinor: 50_000 },
    { id: 'b', currency: 'USD' as const, amountMinor: 10_000 },
    { id: 'c', currency: 'JPY' as const, amountMinor: 1_000 },
  ];

  it('converts each row into the target currency, keeping its other fields', () => {
    expect(convertItems(rows, 'amountMinor', 'PHP', RATES, 'test')).toEqual([
      { id: 'a', currency: 'PHP', amountMinor: 50_000 },
      { id: 'b', currency: 'PHP', amountMinor: 640_407 },
      { id: 'c', currency: 'PHP', amountMinor: 39_727 },
    ]);
  });

  it('converts any named amount field', () => {
    const accounts = [
      { id: 'x', currency: 'USD' as const, balanceMinor: -10_000 },
    ];
    expect(
      convertItems(accounts, 'balanceMinor', 'PHP', RATES, 'test'),
    ).toEqual([{ id: 'x', currency: 'PHP', balanceMinor: -640_407 }]);
  });

  it('needs no rates when every row is already in the target currency', () => {
    const php = rows.slice(0, 1);
    expect(convertItems(php, 'amountMinor', 'PHP', null, 'test')).toEqual(php);
  });

  it('throws MixedCurrencyError, naming the context, when a row needs a rate that is missing', () => {
    expect(() =>
      convertItems(rows, 'amountMinor', 'PHP', null, 'dashboard'),
    ).toThrow(/dashboard: expected PHP, found USD/);
  });

  it('with groupBy, converts each group once and splits it so the parts sum to the whole', () => {
    // Two $0.13 categories. Converted one by one: ₱8.33 + ₱8.33 = ₱16.66.
    // Their month total, $0.26, converts to ₱16.65 — the expenses tile. The
    // slices must add up to the tile, so the group converts once and splits.
    const categories = [
      { id: 'food', currency: 'USD' as const, amountMinor: 13 },
      { id: 'pets', currency: 'USD' as const, amountMinor: 13 },
      { id: 'rent', currency: 'PHP' as const, amountMinor: 1_000 },
    ];
    const one = convertItems(categories, 'amountMinor', 'PHP', RATES, 'test');
    expect(one.map((r) => r.amountMinor)).toEqual([833, 833, 1_000]);

    const grouped = convertItems(
      categories,
      'amountMinor',
      'PHP',
      RATES,
      'test',
      {
        groupBy: () => 'month',
      },
    );
    expect(grouped).toEqual([
      { id: 'food', currency: 'PHP', amountMinor: 833 },
      { id: 'pets', currency: 'PHP', amountMinor: 832 },
      { id: 'rent', currency: 'PHP', amountMinor: 1_000 },
    ]);
    expect(grouped[0]!.amountMinor + grouped[1]!.amountMinor).toBe(
      convertMinor(26, 'USD', 'PHP', RATES),
    );
  });

  it('keeps groups apart by key and by currency', () => {
    const rows = [
      { type: 'income', currency: 'USD' as const, amountMinor: 13 },
      { type: 'expense', currency: 'USD' as const, amountMinor: 13 },
      { type: 'expense', currency: 'JPY' as const, amountMinor: 13 },
    ];
    const grouped = convertItems(rows, 'amountMinor', 'PHP', RATES, 'test', {
      groupBy: (r) => r.type,
    });
    expect(grouped.map((r) => r.amountMinor)).toEqual([
      convertMinor(13, 'USD', 'PHP', RATES),
      convertMinor(13, 'USD', 'PHP', RATES),
      convertMinor(13, 'JPY', 'PHP', RATES),
    ]);
  });

  it('keeps an all-zero group zero rather than failing to split it', () => {
    const rows = [
      { currency: 'USD' as const, amountMinor: 0 },
      { currency: 'USD' as const, amountMinor: 0 },
    ];
    expect(
      convertItems(rows, 'amountMinor', 'PHP', RATES, 'test', {
        groupBy: () => '',
      }).map((r) => r.amountMinor),
    ).toEqual([0, 0]);
  });

  it('does not mutate its input', () => {
    const copy = structuredClone(rows);
    convertItems(rows, 'amountMinor', 'PHP', RATES, 'test');
    expect(rows).toEqual(copy);
  });
});
