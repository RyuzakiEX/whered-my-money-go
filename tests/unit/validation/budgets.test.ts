import { describe, expect, it } from 'vitest';

import { BUDGET_PERIODS, BUDGET_STATUSES } from '@/lib/core/types';
import { AMOUNT_MESSAGES } from '@/lib/validation/money';
import {
  BUDGET_MESSAGES,
  budgetCopySchema,
  budgetCreateSchema,
  budgetIdSchema,
  budgetPeriodSchema,
  budgetUpdateSchema,
  isMonthStart,
} from '@/lib/validation/budgets';

/**
 * M5-B03: the budget contract, consumed by the budget actions (M5-B05/B06)
 * and the create/edit dialog (M5-F02).
 */

function messageFor(
  result: { error?: { issues: { path: PropertyKey[]; message: string }[] } },
  field: string,
): string | undefined {
  return result.error?.issues.find((i) => i.path[0] === field)?.message;
}

const php = budgetCreateSchema('PHP');
const ID = '0b6f3a4e-8f1c-4c2a-9d3e-5a7b8c9d0e1f';
const CATEGORY = '5c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f';
const valid = {
  categoryId: CATEGORY,
  amount: '10,000',
  periodStart: '2026-12-01',
};

describe('budgetCreateSchema', () => {
  it('parses a budget, with the amount in integer minor units', () => {
    expect(php.safeParse(valid).data).toEqual({
      categoryId: CATEGORY,
      amountMinor: 1_000_000,
      periodStart: '2026-12-01',
    });
  });

  it('parses decimal text exactly, never through a float', () => {
    // 0.1 + 0.2 territory: a float parser would drift here.
    expect(
      php.safeParse({ ...valid, amount: '4,000.30' }).data?.amountMinor,
    ).toBe(400_030);
    expect(php.safeParse({ ...valid, amount: '0.01' }).data?.amountMinor).toBe(
      1,
    );
  });

  it('parses in the currency it was built for', () => {
    const jpy = budgetCreateSchema('JPY');
    expect(jpy.safeParse({ ...valid, amount: '5000' }).data?.amountMinor).toBe(
      5000,
    );
    expect(
      messageFor(jpy.safeParse({ ...valid, amount: '15.5' }), 'amount'),
    ).toBe(AMOUNT_MESSAGES.too_many_decimals('JPY'));
  });

  it.each([
    ['0', AMOUNT_MESSAGES.notPositive],
    ['0.00', AMOUNT_MESSAGES.notPositive],
    ['-500', AMOUNT_MESSAGES.notPositive],
    ['', AMOUNT_MESSAGES.empty],
    ['abc', AMOUNT_MESSAGES.not_a_number],
    ['1000.505', AMOUNT_MESSAGES.too_many_decimals('PHP')],
  ])('refuses the amount %j against the field', (amount, message) => {
    const result = php.safeParse({ ...valid, amount });
    expect(result.success).toBe(false);
    expect(messageFor(result, 'amount')).toBe(message);
  });

  it.each([
    ['2026-12-02', BUDGET_MESSAGES.periodNotMonthStart],
    ['2026-12-31', BUDGET_MESSAGES.periodNotMonthStart],
    ['2026-02-29', BUDGET_MESSAGES.periodInvalid],
    ['2026-13-01', BUDGET_MESSAGES.periodInvalid],
    ['2026-12-01T00:00:00Z', BUDGET_MESSAGES.periodInvalid],
    ['1999-12-01', BUDGET_MESSAGES.periodInvalid],
    ['2100-01-01', BUDGET_MESSAGES.periodInvalid],
    ['', BUDGET_MESSAGES.periodInvalid],
  ])(
    'refuses the period start %j against the field',
    (periodStart, message) => {
      const result = php.safeParse({ ...valid, periodStart });
      expect(result.success).toBe(false);
      expect(messageFor(result, 'periodStart')).toBe(message);
    },
  );

  it.each(['2026-02-29', '2026-13-01', '2026-12-32'])(
    'gives an impossible date %j one message, not two',
    (periodStart) => {
      const result = php.safeParse({ ...valid, periodStart });
      expect(result.error?.issues.map((i) => i.message)).toEqual([
        BUDGET_MESSAGES.periodInvalid,
      ]);
    },
  );

  it.each(['2000-01-01', '2024-02-01', '2026-01-01', '2099-12-01'])(
    'accepts the first of a month in range, %s',
    (periodStart) => {
      expect(php.safeParse({ ...valid, periodStart }).success).toBe(true);
    },
  );

  it('refuses a category that is not an id', () => {
    const result = php.safeParse({ ...valid, categoryId: 'food' });
    expect(messageFor(result, 'categoryId')).toBe(
      BUDGET_MESSAGES.categoryRequired,
    );
  });

  it('is strict: ownership and currency come from the session, not the input', () => {
    for (const extra of [
      { user_id: ID },
      { userId: ID },
      { currency: 'USD' },
      { amountMinor: 1 },
      { period: 'monthly' },
    ]) {
      expect(php.safeParse({ ...valid, ...extra }).success).toBe(false);
    }
  });

  it.each([
    ['categoryId', BUDGET_MESSAGES.categoryRequired],
    ['amount', AMOUNT_MESSAGES.empty],
    ['periodStart', BUDGET_MESSAGES.periodInvalid],
  ] as const)(
    'a missing %s gets a message the field can show',
    (field, message) => {
      const input = Object.fromEntries(
        Object.entries(valid).filter(([key]) => key !== field),
      );
      expect(messageFor(php.safeParse(input), field)).toBe(message);
    },
  );

  it('requires every field', () => {
    for (const field of ['categoryId', 'amount', 'periodStart'] as const) {
      const input = Object.fromEntries(
        Object.entries(valid).filter(([key]) => key !== field),
      );
      expect(php.safeParse(input).success).toBe(false);
    }
  });
});

describe('budgetUpdateSchema', () => {
  const update = budgetUpdateSchema('PHP');
  const validUpdate = { id: ID, categoryId: CATEGORY, amount: '12,500.50' };

  it('parses an id, a category, and the amount in minor units', () => {
    expect(update.safeParse(validUpdate).data).toEqual({
      id: ID,
      categoryId: CATEGORY,
      amountMinor: 1_250_050,
    });
  });

  it('refuses zero and negative amounts against the field', () => {
    for (const amount of ['0', '-1']) {
      expect(
        messageFor(update.safeParse({ ...validUpdate, amount }), 'amount'),
      ).toBe(AMOUNT_MESSAGES.notPositive);
    }
  });

  it('does not move a budget to another month', () => {
    expect(
      update.safeParse({ ...validUpdate, periodStart: '2026-11-01' }).success,
    ).toBe(false);
  });

  it('refuses a malformed id', () => {
    expect(
      messageFor(update.safeParse({ ...validUpdate, id: 'x' }), 'id'),
    ).toBe(BUDGET_MESSAGES.idInvalid);
  });
});

describe('budgetCopySchema', () => {
  const valid = { fromPeriodStart: '2026-11-01', toPeriodStart: '2026-12-01' };

  it('parses two month starts', () => {
    expect(budgetCopySchema.safeParse(valid).data).toEqual(valid);
  });

  it('refuses copying a month onto itself, against the source field', () => {
    const result = budgetCopySchema.safeParse({
      ...valid,
      fromPeriodStart: '2026-12-01',
    });
    expect(messageFor(result, 'fromPeriodStart')).toBe(
      BUDGET_MESSAGES.copySamePeriod,
    );
  });

  it('refuses a period that is not the 1st', () => {
    expect(
      messageFor(
        budgetCopySchema.safeParse({ ...valid, toPeriodStart: '2026-12-15' }),
        'toPeriodStart',
      ),
    ).toBe(BUDGET_MESSAGES.periodNotMonthStart);
  });

  it('is strict', () => {
    expect(budgetCopySchema.safeParse({ ...valid, user_id: ID }).success).toBe(
      false,
    );
  });
});

describe('budgetIdSchema', () => {
  it('names a budget and nothing else', () => {
    expect(budgetIdSchema.safeParse({ id: ID }).success).toBe(true);
    expect(budgetIdSchema.safeParse({ id: ID, user_id: ID }).success).toBe(
      false,
    );
    expect(messageFor(budgetIdSchema.safeParse({ id: '' }), 'id')).toBe(
      BUDGET_MESSAGES.idInvalid,
    );
  });
});

describe('isMonthStart', () => {
  it.each([
    ['2026-12-01', true],
    ['2024-02-01', true],
    ['2026-12-02', false],
    ['2026-02-30', false],
    ['2026-12-1', false],
    ['not a date', false],
  ])('%s → %s', (text, expected) => {
    expect(isMonthStart(text)).toBe(expected);
  });
});

describe('domain constants', () => {
  it('lists the one MVP period', () => {
    expect(BUDGET_PERIODS).toEqual(['monthly']);
  });

  it('maps a stored period, and refuses one the domain does not know', () => {
    expect(budgetPeriodSchema.parse('monthly')).toBe('monthly');
    expect(budgetPeriodSchema.safeParse('weekly').success).toBe(false);
  });

  it('lists every status band, including the V2 forecast band', () => {
    expect(BUDGET_STATUSES).toEqual([
      'on_track',
      'at_risk',
      'over',
      'exceeded',
    ]);
  });
});
