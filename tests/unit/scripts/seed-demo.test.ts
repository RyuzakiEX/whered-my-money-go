import { describe, expect, it } from 'vitest';

import {
  DEMO_ACCOUNTS,
  DEMO_BUDGETS,
  DEMO_GOALS,
  generateDemoData,
  prng,
} from '@/scripts/seed-demo/generate.mjs';
import { PREVIEW_HOST, seedTarget } from '@/scripts/seed-demo/guard.mjs';

/**
 * The shared demo dataset (M4-B04). Integration tests, E2E, manual QA and
 * the M9-B03 performance baseline all read it, so its shape is pinned here.
 */

const ANCHOR = '2026-12-07';

describe('generateDemoData budgets (M5-B01)', () => {
  it('budgets three expense categories for this month and last month', () => {
    const { budgets } = generateDemoData(ANCHOR);
    expect(budgets).toHaveLength(DEMO_BUDGETS.length * 2);
    expect(new Set(budgets.map((b) => b.periodStart))).toEqual(
      new Set(['2026-11-01', '2026-12-01']),
    );
    for (const budget of budgets) {
      expect(budget.category[1]).toBe('expense');
      expect(Number.isSafeInteger(budget.amountMinor)).toBe(true);
      expect(budget.amountMinor).toBeGreaterThan(0);
    }
  });

  it.each([
    '2026-12-01',
    '2026-12-07',
    '2026-12-31',
    '2027-02-28',
    '2027-03-02',
  ])('has at least one budget already over its limit on %s', (anchor) => {
    const { transactions, budgets } = generateDemoData(anchor);
    const month = anchor.slice(0, 7);
    const over = budgets
      .filter((b) => b.periodStart.startsWith(month))
      .filter((b) => {
        const spent = transactions
          .filter(
            (t) =>
              t.type === 'expense' &&
              t.occurredOn.startsWith(month) &&
              t.occurredOn <= anchor &&
              t.category?.[0] === b.category[0],
          )
          .reduce((sum, t) => sum + t.amountMinor, 0);
        return spent > b.amountMinor;
      });
    expect(over.length).toBeGreaterThan(0);
  });
});

describe('generateDemoData goals (M6-B01)', () => {
  it('has two goals at spec §13 figures, ₱35,000 and ₱42,000 saved', () => {
    const { goals } = generateDemoData(ANCHOR);
    expect(goals).toHaveLength(DEMO_GOALS.length);
    expect(
      goals.map((goal) => ({
        name: goal.name,
        target: goal.targetAmountMinor,
        saved: goal.contributions.reduce((sum, c) => sum + c.amountMinor, 0),
        targetDate: goal.targetDate,
        account: goal.account,
      })),
    ).toEqual([
      {
        name: 'Emergency Fund',
        target: 100_000_00,
        saved: 35_000_00,
        targetDate: null,
        account: 'savings',
      },
      {
        name: 'Japan Trip',
        target: 120_000_00,
        saved: 42_000_00,
        targetDate: '2027-06-01',
        account: null,
      },
    ]);
  });

  it.each(['2026-12-01', '2026-12-07', '2026-12-31', '2027-03-02'])(
    'dates every contribution in a whole month before %s, one a month',
    (anchor) => {
      for (const goal of generateDemoData(anchor).goals) {
        const months = goal.contributions.map((c) => c.occurredOn.slice(0, 7));
        expect(new Set(months).size).toBe(months.length);
        for (const c of goal.contributions) {
          expect(c.occurredOn < anchor.slice(0, 7)).toBe(true);
          expect(c.occurredOn.slice(8)).toBe('16');
          expect(Number.isSafeInteger(c.amountMinor)).toBe(true);
          expect(c.amountMinor).toBeGreaterThan(0);
        }
      }
    },
  );

  it('names an account that exists in the seed', () => {
    const keys = DEMO_ACCOUNTS.map((account) => account.key);
    for (const goal of generateDemoData(ANCHOR).goals) {
      if (goal.account !== null) expect(keys).toContain(goal.account);
    }
  });
});

describe('generateDemoData', () => {
  const data = generateDemoData(ANCHOR);
  const tx = data.transactions;

  it('is deterministic: the same anchor gives identical rows', () => {
    expect(generateDemoData(ANCHOR)).toEqual(data);
  });

  it('pins the dataset with a fingerprint, so a generator change is deliberate', () => {
    const fingerprint = tx.reduce(
      (acc, t, i) => (acc * 31 + t.amountMinor * (i + 1)) % 1_000_000_007,
      0,
    );
    expect({ rows: tx.length, fingerprint }).toMatchInlineSnapshot(`
      {
        "fingerprint": 584069277,
        "rows": 4791,
      }
    `);
  });

  it('has about 5,000 transactions over six whole months plus this month', () => {
    expect(tx.length).toBeGreaterThan(4_500);
    expect(tx.length).toBeLessThan(5_600);
    const dates = tx.map((t) => t.occurredOn).sort();
    expect(dates[0]).toBe('2026-06-01');
  });

  it('uses integer minor amounts, always positive', () => {
    expect(
      tx.every((t) => Number.isSafeInteger(t.amountMinor) && t.amountMinor > 0),
    ).toBe(true);
  });

  it('pairs every transfer leg, out and in, same amount, different accounts', () => {
    const groups = new Map<string, typeof tx>();
    for (const t of tx.filter((t) => t.type === 'transfer')) {
      groups.set(t.transferGroupId ?? '', [
        ...(groups.get(t.transferGroupId ?? '') ?? []),
        t,
      ]);
    }
    expect(groups.size).toBeGreaterThan(50);
    for (const legs of groups.values()) {
      expect(legs.map((l) => l.transferDirection)).toEqual(['out', 'in']);
      expect(legs[0]?.amountMinor).toBe(legs[1]?.amountMinor);
      expect(legs[0]?.account).not.toBe(legs[1]?.account);
      expect(legs.every((l) => l.category === null)).toBe(true);
    }
  });

  it('files income and expenses under categories of their own type, or none', () => {
    for (const t of tx.filter((t) => t.type !== 'transfer')) {
      if (t.category !== null) expect(t.category[1]).toBe(t.type);
    }
    expect(tx.some((t) => t.type === 'expense' && t.category === null)).toBe(
      true,
    );
  });

  it('covers the cases M7 and M8 need: scheduled rows and a bill paid early', () => {
    const scheduled = tx.filter((t) => t.occurredOn > ANCHOR);
    expect(scheduled.map((t) => t.type).sort()).toEqual(['expense', 'income']);
    const early = tx.filter((t) => t.description === 'Rent (paid early)');
    expect(early).toHaveLength(1);
    expect((early[0]?.occurredOn ?? '9999-12-31') <= ANCHOR).toBe(true);
  });

  it('has the realistic monthly anchors: salary twice, rent once', () => {
    const in2026_10 = tx.filter((t) => t.occurredOn.startsWith('2026-10'));
    expect(in2026_10.filter((t) => t.description === 'Payroll')).toHaveLength(
      2,
    );
    expect(in2026_10.filter((t) => t.description === 'Rent')).toHaveLength(1);
  });

  it('leaves the credit card negative and keeps the savings account excluded', () => {
    const balance = (key: string) => {
      const opening =
        DEMO_ACCOUNTS.find((a) => a.key === key)?.openingBalanceMinor ?? 0;
      return tx
        .filter((t) => t.account === key && t.occurredOn <= ANCHOR)
        .reduce(
          (sum, t) =>
            sum +
            (t.type === 'income' || t.transferDirection === 'in' ? 1 : -1) *
              t.amountMinor,
          opening,
        );
    };
    expect(balance('card')).toBeLessThan(0);
    expect(balance('cash')).toBeGreaterThan(0);
    expect(balance('bank')).toBeGreaterThan(0);
    expect(
      DEMO_ACCOUNTS.find((a) => a.type === 'savings')?.excludeFromSafeToSpend,
    ).toBe(true);
  });

  it('refuses an anchor that is not a calendar date', () => {
    expect(() => generateDemoData('2026-02-30')).toThrow(RangeError);
    expect(() => generateDemoData('today')).toThrow(RangeError);
  });

  it('prng is deterministic per seed', () => {
    const a = prng(1);
    const b = prng(1);
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
  });
});

describe('seedTarget', () => {
  it('allows the local stack and the preview project', () => {
    expect(seedTarget('http://127.0.0.1:54321')).toBe('local');
    expect(seedTarget('http://localhost:54321')).toBe('local');
    expect(seedTarget(`https://${PREVIEW_HOST}`)).toBe('preview');
  });

  it('refuses production and anything else', () => {
    expect(() =>
      seedTarget('https://xseokwrfhpsdhvxwhfzd.supabase.co'),
    ).toThrow(/never production/);
    expect(() => seedTarget('https://example.supabase.co')).toThrow(/Refusing/);
    expect(() => seedTarget('https://127.0.0.1.evil.example')).toThrow(
      /Refusing/,
    );
    expect(() => seedTarget('')).toThrow(/not a URL/);
  });
});
