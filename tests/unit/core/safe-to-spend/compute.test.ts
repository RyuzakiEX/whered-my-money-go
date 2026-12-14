import { describe, expect, it } from 'vitest';

import { MixedCurrencyError, MoneyError } from '@/lib/core/money/arithmetic';
import {
  computeSafeToSpend,
  InvalidHorizonError,
  InvalidSafeToSpendInputError,
  SAFE_TO_SPEND_TERM_KEYS,
  type SafeToSpendInput,
  type SafeToSpendResult,
  type SafeToSpendTerm,
  type SafeToSpendTermKey,
} from '@/lib/core/safe-to-spend';

import {
  account,
  input,
  PERIOD_END,
  plannedEntry,
  scheduled,
  STS_FIXTURE_AMBER_BOUNDARY,
  STS_FIXTURE_CREDIT_CARD_DEBT,
  STS_FIXTURE_EMPTY,
  STS_FIXTURE_EXCLUDED_SAVINGS,
  STS_FIXTURE_MIXED_CURRENCY,
  STS_FIXTURE_MONTH_END,
  STS_FIXTURE_NEGATIVE,
  STS_FIXTURE_PAID_EARLY,
  STS_FIXTURE_RED_BOUNDARY,
  STS_FIXTURE_SPEC_S9,
  STS_FIXTURE_TRANSFER,
  TODAY,
} from './fixtures';

/**
 * M7-B01: computeSafeToSpend and its breakdown, per
 * docs/domain/safe-to-spend.md. Property tests over the same invariants are
 * M7-B06's; these are the example-based ones.
 */

function term(
  result: SafeToSpendResult,
  key: SafeToSpendTermKey,
): SafeToSpendTerm {
  const found = result.terms.find((t) => t.key === key);
  if (!found) throw new Error(`no ${key} term`);
  return found;
}

function sumTerms(terms: readonly SafeToSpendTerm[]): number {
  return terms.reduce((total, t) => total + t.sign * t.totalMinor, 0);
}

function total(value: SafeToSpendInput): number {
  return computeSafeToSpend(value).totalMinor;
}

describe('STS_FIXTURE_SPEC_S9', () => {
  const result = computeSafeToSpend(STS_FIXTURE_SPEC_S9);

  it('reproduces spec §9 exactly: ₱23,500', () => {
    expect(result.totalMinor).toBe(2_350_000);
    expect(sumTerms(result.terms)).toBe(result.totalMinor);
  });

  it("returns the five terms in spec §9's arithmetic order, with signs", () => {
    expect(result.terms.map((t) => [t.key, t.sign, t.totalMinor])).toEqual([
      ['currentBalance', 1, 4_200_000],
      ['expectedIncome', 1, 1_500_000],
      ['upcomingExpenses', -1, 1_850_000],
      ['plannedSavings', -1, 1_000_000],
      ['debtPayments', -1, 500_000],
    ]);
    expect(result.terms.map((t) => t.key)).toEqual(SAFE_TO_SPEND_TERM_KEYS);
  });

  it('lists each term’s contributing items, traceable to their source', () => {
    expect(term(result, 'currentBalance').contributions).toEqual([
      {
        sourceKind: 'account',
        sourceId: 'acct-cash',
        label: 'Cash',
        amountMinor: 500_000,
      },
      {
        sourceKind: 'account',
        sourceId: 'acct-bpi',
        label: 'BPI',
        amountMinor: 3_700_000,
      },
    ]);
    expect(term(result, 'expectedIncome').contributions).toEqual([
      {
        sourceKind: 'transaction',
        sourceId: 'txn-invoice',
        label: 'Freelance invoice',
        amountMinor: 1_500_000,
        date: '2026-09-20',
      },
    ]);
    expect(term(result, 'plannedSavings').contributions).toEqual([
      {
        sourceKind: 'goal',
        sourceId: 'goal-emergency',
        label: 'Emergency Fund',
        amountMinor: 1_000_000,
      },
    ]);
    expect(term(result, 'debtPayments').contributions).toEqual([
      {
        sourceKind: 'transaction',
        sourceId: 'txn-card-minimum',
        label: 'Credit card minimum',
        amountMinor: 500_000,
        date: '2026-09-15',
      },
    ]);
  });

  it('orders dated contributions by date: Rent, Internet, Electricity', () => {
    expect(
      term(result, 'upcomingExpenses').contributions.map((c) => [
        c.label,
        c.amountMinor,
        c.date,
      ]),
    ).toEqual([
      ['Rent', 1_500_000, '2026-09-12'],
      ['Internet', 180_000, '2026-09-25'],
      ['Electricity', 170_000, '2026-09-28'],
    ]);
  });

  it('echoes the currency and horizon the figure was computed for', () => {
    expect(result.currency).toBe('PHP');
    expect(result.horizon).toEqual({ from: TODAY, to: PERIOD_END });
  });
});

describe('companion fixtures', () => {
  it('STS_FIXTURE_EMPTY: total 0, all five terms present and empty', () => {
    const result = computeSafeToSpend(STS_FIXTURE_EMPTY);
    expect(result.totalMinor).toBe(0);
    expect(result.terms.map((t) => t.key)).toEqual(SAFE_TO_SPEND_TERM_KEYS);
    for (const t of result.terms) {
      expect(t.totalMinor).toBe(0);
      expect(t.contributions).toEqual([]);
    }
  });

  it('STS_FIXTURE_NEGATIVE: a negative total, reported as such', () => {
    expect(total(STS_FIXTURE_NEGATIVE)).toBe(300_000 - 1_850_000);
  });

  it('STS_FIXTURE_AMBER_BOUNDARY: exactly 0.15 × ₱10,000 of income', () => {
    expect(total(STS_FIXTURE_AMBER_BOUNDARY)).toBe(150_000);
  });

  it('STS_FIXTURE_RED_BOUNDARY: exactly 0', () => {
    expect(total(STS_FIXTURE_RED_BOUNDARY)).toBe(0);
  });

  it('STS_FIXTURE_PAID_EARLY: rent paid early is counted once', () => {
    const result = computeSafeToSpend(STS_FIXTURE_PAID_EARLY);
    expect(result.totalMinor).toBe(2_350_000);
    expect(term(result, 'currentBalance').totalMinor).toBe(2_700_000);
    expect(term(result, 'upcomingExpenses').totalMinor).toBe(350_000);
    expect(
      term(result, 'upcomingExpenses').contributions.map((c) => c.label),
    ).toEqual(['Internet', 'Electricity']);
  });

  it('STS_FIXTURE_EXCLUDED_SAVINGS: ₱200,000 excluded does not inflate it', () => {
    const result = computeSafeToSpend(STS_FIXTURE_EXCLUDED_SAVINGS);
    expect(result.totalMinor).toBe(2_350_000);
    expect(
      term(result, 'currentBalance').contributions.map((c) => c.sourceId),
    ).toEqual(['acct-cash', 'acct-bpi']);
  });

  it('STS_FIXTURE_CREDIT_CARD_DEBT: −₱8,500 reduces currentBalance', () => {
    const result = computeSafeToSpend(STS_FIXTURE_CREDIT_CARD_DEBT);
    expect(term(result, 'currentBalance').totalMinor).toBe(3_350_000);
    expect(result.totalMinor).toBe(2_350_000 - 850_000);
    expect(term(result, 'currentBalance').contributions[2]).toEqual({
      sourceKind: 'account',
      sourceId: 'acct-card',
      label: 'Credit card',
      amountMinor: -850_000,
    });
  });

  it('STS_FIXTURE_TRANSFER: an own-account transfer changes nothing', () => {
    expect(total(STS_FIXTURE_TRANSFER)).toBe(total(STS_FIXTURE_SPEC_S9));
  });

  it('STS_FIXTURE_MIXED_CURRENCY: throws MixedCurrencyError', () => {
    expect(() => computeSafeToSpend(STS_FIXTURE_MIXED_CURRENCY)).toThrow(
      MixedCurrencyError,
    );
  });

  it('STS_FIXTURE_MONTH_END: a three-day horizon still computes', () => {
    const result = computeSafeToSpend(STS_FIXTURE_MONTH_END);
    expect(result.totalMinor).toBe(800_000 - 180_000);
    expect(term(result, 'expectedIncome').contributions).toEqual([]);
    expect(
      term(result, 'upcomingExpenses').contributions.map((c) => c.date),
    ).toEqual([PERIOD_END]);
  });

  it('today = periodEnd: a one-day horizon counts only recurring items due today', () => {
    const value = input({
      today: PERIOD_END,
      horizon: { from: PERIOD_END, to: PERIOD_END },
      accounts: [account({ balanceMinor: 100_000 })],
      scheduled: [
        scheduled({ id: 'txn', date: PERIOD_END, amountMinor: 10_000 }),
        scheduled({
          id: 'rec',
          date: PERIOD_END,
          amountMinor: 20_000,
          sourceKind: 'recurring',
        }),
      ],
    });
    expect(total(value)).toBe(100_000 - 20_000);
  });
});

describe('CurrentBalance', () => {
  it('sums only accounts not excluded from Safe to Spend', () => {
    const value = input({
      accounts: [
        account({ id: 'a', balanceMinor: 100_000 }),
        account({
          id: 'b',
          balanceMinor: 900_000,
          excludeFromSafeToSpend: true,
        }),
      ],
    });
    const result = computeSafeToSpend(value);
    expect(result.totalMinor).toBe(100_000);
    expect(
      term(result, 'currentBalance').contributions.map((c) => c.sourceId),
    ).toEqual(['a']);
  });

  it('is 0 when every account is excluded', () => {
    const value = input({
      accounts: [
        account({ balanceMinor: 100_000, excludeFromSafeToSpend: true }),
      ],
    });
    expect(term(computeSafeToSpend(value), 'currentBalance')).toEqual({
      key: 'currentBalance',
      sign: 1,
      totalMinor: 0,
      contributions: [],
    });
  });

  it('skips archived accounts, as the accounts total does', () => {
    const value = input({
      accounts: [
        account({ balanceMinor: 100_000, archivedAt: '2026-09-01T00:00:00Z' }),
      ],
    });
    expect(total(value)).toBe(0);
  });

  it('counts a credit card as its negative liability, never as credit', () => {
    const value = input({
      accounts: [
        account({ id: 'cash', balanceMinor: 1_000_000 }),
        account({ id: 'card', type: 'credit_card', balanceMinor: -400_000 }),
      ],
    });
    expect(total(value)).toBe(600_000);
  });

  it('counts an overpaid credit card as positive', () => {
    const value = input({
      accounts: [
        account({ id: 'card', type: 'credit_card', balanceMinor: 25_000 }),
      ],
    });
    expect(total(value)).toBe(25_000);
  });

  it('passes a negative total balance through, unclamped', () => {
    const value = input({ accounts: [account({ balanceMinor: -50_000 })] });
    expect(total(value)).toBe(-50_000);
  });

  it('does not currency-check an excluded account', () => {
    const value = input({
      accounts: [
        account({ balanceMinor: 100 }),
        account({
          id: 'usd',
          currency: 'USD',
          balanceMinor: 999,
          excludeFromSafeToSpend: true,
        }),
      ],
    });
    expect(total(value)).toBe(100);
  });
});

describe('the horizon [today, periodEnd], inclusive at both ends', () => {
  const base = { accounts: [account({ balanceMinor: 1_000_000 })] };

  it.each([
    ['in', 'expectedIncome'],
    ['out', 'upcomingExpenses'],
  ] as const)(
    'a %s transaction dated today is actual, so not in %s',
    (direction, key) => {
      const result = computeSafeToSpend(
        input({ ...base, scheduled: [scheduled({ date: TODAY, direction })] }),
      );
      expect(term(result, key).contributions).toEqual([]);
      expect(result.totalMinor).toBe(1_000_000);
    },
  );

  it.each([
    ['in', 'expectedIncome', 1_100_000],
    ['out', 'upcomingExpenses', 900_000],
  ] as const)(
    'a %s transaction dated the day after today is in %s',
    (direction, key, expected) => {
      const result = computeSafeToSpend(
        input({
          ...base,
          scheduled: [scheduled({ date: '2026-09-10', direction })],
        }),
      );
      expect(term(result, key).totalMinor).toBe(100_000);
      expect(result.totalMinor).toBe(expected);
    },
  );

  it.each([
    ['in', 'expectedIncome', 1_100_000],
    ['out', 'upcomingExpenses', 900_000],
  ] as const)(
    'a %s item dated exactly periodEnd is in %s',
    (direction, key, expected) => {
      const result = computeSafeToSpend(
        input({
          ...base,
          scheduled: [scheduled({ date: PERIOD_END, direction })],
        }),
      );
      expect(term(result, key).totalMinor).toBe(100_000);
      expect(result.totalMinor).toBe(expected);
    },
  );

  it.each(['in', 'out'] as const)(
    'a %s item dated the day after periodEnd is ignored',
    (direction) => {
      const value = input({
        ...base,
        scheduled: [
          scheduled({ date: '2026-10-01', direction }),
          scheduled({
            date: '2026-10-01',
            direction,
            sourceKind: 'recurring',
          }),
        ],
      });
      expect(total(value)).toBe(1_000_000);
    },
  );

  it('a recurring occurrence due today with no matching actual is counted', () => {
    const value = input({
      ...base,
      scheduled: [scheduled({ date: TODAY, sourceKind: 'recurring' })],
    });
    expect(total(value)).toBe(900_000);
  });

  it('items dated before today are ignored, whatever their source', () => {
    const value = input({
      ...base,
      scheduled: [
        scheduled({ date: '2026-09-08' }),
        scheduled({ date: '2026-09-08', sourceKind: 'recurring' }),
        scheduled({ date: '2026-09-08', direction: 'in' }),
      ],
    });
    expect(total(value)).toBe(1_000_000);
  });
});

describe('DebtPayments', () => {
  it('is its own term, never folded into upcoming expenses', () => {
    const result = computeSafeToSpend(
      input({
        scheduled: [
          scheduled({ id: 'bill', amountMinor: 1_000 }),
          scheduled({ id: 'min', amountMinor: 3_000, isDebtPayment: true }),
        ],
      }),
    );
    expect(term(result, 'upcomingExpenses').totalMinor).toBe(1_000);
    expect(term(result, 'debtPayments').totalMinor).toBe(3_000);
    expect(term(result, 'debtPayments').contributions[0]?.sourceId).toBe('min');
    expect(result.totalMinor).toBe(-4_000);
  });

  it('obeys the horizon like any scheduled item', () => {
    const value = input({
      scheduled: [
        scheduled({ date: TODAY, isDebtPayment: true }),
        scheduled({ date: '2026-10-01', isDebtPayment: true }),
      ],
    });
    expect(total(value)).toBe(0);
  });

  it('carries a recurring minimum as a recurring contribution', () => {
    const result = computeSafeToSpend(
      input({
        scheduled: [
          scheduled({
            id: 'rule-1',
            isDebtPayment: true,
            sourceKind: 'recurring',
          }),
        ],
      }),
    );
    expect(term(result, 'debtPayments').contributions[0]?.sourceKind).toBe(
      'recurring',
    );
  });
});

describe('PlannedSavings', () => {
  it("consumes M6-B05's per-goal entries unchanged", () => {
    const result = computeSafeToSpend(
      input({
        plannedSavings: [
          plannedEntry({ goalId: 'g1', goalName: 'Japan', plannedMinor: 300 }),
          plannedEntry({ goalId: 'g2', goalName: 'Fund', plannedMinor: 700 }),
        ],
      }),
    );
    expect(term(result, 'plannedSavings')).toEqual({
      key: 'plannedSavings',
      sign: -1,
      totalMinor: 1_000,
      contributions: [
        {
          sourceKind: 'goal',
          sourceId: 'g1',
          label: 'Japan',
          amountMinor: 300,
        },
        { sourceKind: 'goal', sourceId: 'g2', label: 'Fund', amountMinor: 700 },
      ],
    });
  });

  it('lists no line for a goal reserving nothing (met, paused, past due)', () => {
    const result = computeSafeToSpend(
      input({
        plannedSavings: [
          plannedEntry({ goalId: 'met', plannedMinor: 0 }),
          plannedEntry({ goalId: 'live', plannedMinor: 500 }),
        ],
      }),
    );
    expect(
      term(result, 'plannedSavings').contributions.map((c) => c.sourceId),
    ).toEqual(['live']);
    expect(result.totalMinor).toBe(-500);
  });

  it('is 0 with an empty list when there are no goals', () => {
    expect(term(computeSafeToSpend(input()), 'plannedSavings')).toEqual({
      key: 'plannedSavings',
      sign: -1,
      totalMinor: 0,
      contributions: [],
    });
  });

  it('refuses a negative entry rather than let it subsidise the total', () => {
    const value = input({
      plannedSavings: [plannedEntry({ plannedMinor: -1 })],
    });
    expect(() => computeSafeToSpend(value)).toThrow(
      InvalidSafeToSpendInputError,
    );
  });
});

describe('ordering', () => {
  it('sorts same-day items in input order', () => {
    const result = computeSafeToSpend(
      input({
        scheduled: [
          scheduled({ id: 'b', date: '2026-09-15' }),
          scheduled({ id: 'c', date: '2026-09-12' }),
          scheduled({ id: 'a', date: '2026-09-15' }),
        ],
      }),
    );
    expect(
      term(result, 'upcomingExpenses').contributions.map((c) => c.sourceId),
    ).toEqual(['c', 'b', 'a']);
  });
});

describe('refuses invalid input rather than guess', () => {
  it('throws InvalidHorizonError when horizon.to is before horizon.from', () => {
    const value = input({ horizon: { from: TODAY, to: '2026-09-08' } });
    expect(() => computeSafeToSpend(value)).toThrow(InvalidHorizonError);
  });

  it('throws InvalidHorizonError when the horizon does not start today', () => {
    const value = input({ horizon: { from: '2026-09-01', to: PERIOD_END } });
    expect(() => computeSafeToSpend(value)).toThrow(InvalidHorizonError);
  });

  it('InvalidHorizonError is an InvalidSafeToSpendInputError', () => {
    expect(new InvalidHorizonError('x')).toBeInstanceOf(
      InvalidSafeToSpendInputError,
    );
  });

  it.each([
    ['today', input({ today: '2026-9-9' })],
    ['horizon.to', input({ horizon: { from: TODAY, to: '2026-09-31' } })],
    ['a scheduled date', input({ scheduled: [scheduled({ date: 'soon' })] })],
  ])('throws RangeError on a malformed %s', (_name, value) => {
    expect(() => computeSafeToSpend(value)).toThrow(RangeError);
  });

  it.each([0, -100])(
    'throws on a scheduled amount of %i (amounts are positive)',
    (amountMinor) => {
      const value = input({ scheduled: [scheduled({ amountMinor })] });
      expect(() => computeSafeToSpend(value)).toThrow(
        InvalidSafeToSpendInputError,
      );
    },
  );

  it('throws on a fractional amount, never rounding it', () => {
    const value = input({ scheduled: [scheduled({ amountMinor: 100.5 })] });
    expect(() => computeSafeToSpend(value)).toThrow(MoneyError);
  });

  it('throws on a fractional account balance', () => {
    const value = input({ accounts: [account({ balanceMinor: 0.1 })] });
    expect(() => computeSafeToSpend(value)).toThrow(MoneyError);
  });

  it('throws on incoming money marked as a debt payment', () => {
    const value = input({
      scheduled: [scheduled({ direction: 'in', isDebtPayment: true })],
    });
    expect(() => computeSafeToSpend(value)).toThrow(
      InvalidSafeToSpendInputError,
    );
  });

  it('throws MixedCurrencyError on a scheduled item in another currency', () => {
    const value = input({ scheduled: [scheduled({ currency: 'USD' })] });
    expect(() => computeSafeToSpend(value)).toThrow(MixedCurrencyError);
  });

  it('checks the currency of items outside the horizon too', () => {
    const value = input({
      scheduled: [scheduled({ currency: 'USD', date: '2026-12-01' })],
    });
    expect(() => computeSafeToSpend(value)).toThrow(MixedCurrencyError);
  });
});

describe('invariants (docs/domain/safe-to-spend.md#invariants-for-property-tests)', () => {
  const fixtures = {
    STS_FIXTURE_SPEC_S9,
    STS_FIXTURE_EMPTY,
    STS_FIXTURE_NEGATIVE,
    STS_FIXTURE_AMBER_BOUNDARY,
    STS_FIXTURE_RED_BOUNDARY,
    STS_FIXTURE_PAID_EARLY,
    STS_FIXTURE_EXCLUDED_SAVINGS,
    STS_FIXTURE_CREDIT_CARD_DEBT,
    STS_FIXTURE_TRANSFER,
    STS_FIXTURE_MONTH_END,
  };

  it.each(Object.entries(fixtures))(
    '%s: the breakdown sums to the total, in safe integers',
    (_name, value) => {
      const result = computeSafeToSpend(value);
      expect(sumTerms(result.terms)).toBe(result.totalMinor);
      expect(Number.isSafeInteger(result.totalMinor)).toBe(true);
      for (const t of result.terms) {
        expect(Number.isSafeInteger(t.totalMinor)).toBe(true);
        expect(t.totalMinor).toBe(
          t.contributions.reduce((s, c) => s + c.amountMinor, 0),
        );
        if (t.key !== 'currentBalance') {
          expect(t.totalMinor).toBeGreaterThanOrEqual(0);
        }
      }
    },
  );

  it.each(Object.entries(fixtures))(
    '%s: deterministic, and the input is not mutated',
    (_name, value) => {
      const snapshot = structuredClone(value);
      expect(computeSafeToSpend(value)).toEqual(computeSafeToSpend(value));
      expect(value).toEqual(snapshot);
    },
  );

  it('adding an expense inside H lowers the total by exactly its amount', () => {
    const extra = scheduled({ id: 'extra', amountMinor: 200_000 });
    const after = input({
      ...STS_FIXTURE_SPEC_S9,
      scheduled: [...STS_FIXTURE_SPEC_S9.scheduled, extra],
    });
    expect(total(after)).toBe(2_150_000);
  });

  it('adding income inside H raises the total by exactly its amount', () => {
    const extra = scheduled({ id: 'extra', direction: 'in', amountMinor: 1 });
    const after = input({
      ...STS_FIXTURE_SPEC_S9,
      scheduled: [...STS_FIXTURE_SPEC_S9.scheduled, extra],
    });
    expect(total(after)).toBe(2_350_001);
  });

  it('raising an included balance by δ raises the total by exactly δ', () => {
    const [cash, bpi] = STS_FIXTURE_SPEC_S9.accounts;
    if (!cash || !bpi) throw new Error('fixture changed');
    const after = input({
      ...STS_FIXTURE_SPEC_S9,
      accounts: [{ ...cash, balanceMinor: cash.balanceMinor + 7 }, bpi],
    });
    expect(total(after)).toBe(2_350_007);
  });

  it('changing an excluded balance changes nothing', () => {
    const accounts = STS_FIXTURE_EXCLUDED_SAVINGS.accounts.map((a) =>
      a.excludeFromSafeToSpend ? { ...a, balanceMinor: -99_999_999 } : a,
    );
    expect(total(input({ ...STS_FIXTURE_EXCLUDED_SAVINGS, accounts }))).toBe(
      2_350_000,
    );
  });

  it('items outside [from, to] never affect the result', () => {
    const outside = [
      scheduled({ id: 'past', date: '2026-08-31', amountMinor: 999_999 }),
      scheduled({ id: 'next', date: '2026-10-01', direction: 'in' }),
      scheduled({ id: 'nextd', date: '2027-01-01', isDebtPayment: true }),
    ];
    const after = input({
      ...STS_FIXTURE_SPEC_S9,
      scheduled: [...STS_FIXTURE_SPEC_S9.scheduled, ...outside],
    });
    expect(computeSafeToSpend(after)).toEqual(
      computeSafeToSpend(STS_FIXTURE_SPEC_S9),
    );
  });
});
