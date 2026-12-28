import { describe, expect, expectTypeOf, it } from 'vitest';

import type { CalendarDate } from '@/lib/core/dates/calendar-date';
import { expandOccurrences, FREQUENCIES } from '@/lib/core/recurrence';
import { AMOUNT_MESSAGES } from '@/lib/validation/money';
import {
  RECURRING_MESSAGES,
  createRecurringSchema,
  frequencySchema,
  recurringIdSchema,
  updateRecurringSchema,
  type CreateRecurring,
} from '@/lib/validation/recurring';
import { TRANSACTION_MESSAGES } from '@/lib/validation/transactions';

/** M8-B05: the recurring rule contract (M8-B07's actions, M8-F04's form). */

const ID = '0b6f3a4e-8f1c-4c2a-9d3e-5a7b8c9d0e1f';
const ACCOUNT = '7e8f9a0b-1c2d-4e3f-8a5b-6c7d8e9f0a1b';
const CATEGORY = '5c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f';
const valid = {
  accountId: ACCOUNT,
  categoryId: CATEGORY,
  type: 'expense',
  amount: '15,000.50',
  currency: 'PHP',
  description: '  Rent ',
  frequency: 'monthly',
  startOn: '2026-01-31',
  endOn: '2026-12-31',
};

/** Every message, by field, so an error on the wrong field shows. */
function errors(input: unknown, schema = createRecurringSchema) {
  const result = schema.safeParse(input);
  return Object.fromEntries(
    (result.error?.issues ?? []).map((i) => [i.path.join('.'), i.message]),
  );
}

function without(field: keyof typeof valid) {
  return Object.fromEntries(
    Object.entries(valid).filter(([key]) => key !== field),
  );
}

describe('createRecurringSchema', () => {
  it('parses a rule, with the amount in integer minor units', () => {
    expect(createRecurringSchema.parse(valid)).toEqual({
      accountId: ACCOUNT,
      categoryId: CATEGORY,
      type: 'expense',
      amountMinor: 1_500_050,
      currency: 'PHP',
      description: 'Rent',
      frequency: 'monthly',
      startOn: '2026-01-31',
      endOn: '2026-12-31',
    });
  });

  it('gives dates the recurrence engine takes without a cast', () => {
    expectTypeOf<CreateRecurring['startOn']>().toEqualTypeOf<CalendarDate>();
    expectTypeOf<
      CreateRecurring['endOn']
    >().toEqualTypeOf<CalendarDate | null>();
    const { startOn, endOn, frequency } = createRecurringSchema.parse(valid);
    expect(
      expandOccurrences(
        { id: ID, frequency, startOn, endOn, isActive: true },
        startOn,
        startOn,
      ),
    ).toEqual(['2026-01-31']);
  });

  it.each(['1,250.505', '-5', '0', '', 'abc'])(
    'refuses the amount %j',
    (text) => {
      expect(Object.keys(errors({ ...valid, amount: text }))).toEqual([
        'amount',
      ]);
    },
  );

  it("parses in the rule's own currency", () => {
    const jpy = { ...valid, currency: 'JPY' };
    expect(
      createRecurringSchema.parse({ ...jpy, amount: '15000' }).amountMinor,
    ).toBe(15_000);
    expect(errors(jpy)).toEqual({
      amount: AMOUNT_MESSAGES.too_many_decimals('JPY'),
    });
    expect(errors({ ...valid, currency: 'GBP' })).toEqual({
      currency: TRANSACTION_MESSAGES.currencyUnknown,
    });
  });

  it.each(['transfer', 'refund', undefined])('refuses the type %j', (type) => {
    expect(errors({ ...valid, type })).toEqual({
      type: TRANSACTION_MESSAGES.typeUnknown,
    });
  });

  it('takes the five frequencies and no other', () => {
    for (const frequency of FREQUENCIES) {
      expect(errors({ ...valid, frequency })).toEqual({});
    }
    for (const frequency of ['daily', 'Monthly', '', undefined]) {
      expect(errors({ ...valid, frequency })).toEqual({
        frequency: RECURRING_MESSAGES.frequencyUnknown,
      });
    }
    expect(frequencySchema.options).toEqual([
      'weekly',
      'biweekly',
      'monthly',
      'quarterly',
      'yearly',
    ]);
  });

  it.each([
    '2026-02-29',
    '2026-01-31T00:00:00Z',
    '1999-12-31',
    '2100-01-01',
    '',
    undefined,
  ])('refuses the start %j', (startOn) => {
    expect(errors({ ...valid, startOn })).toEqual({
      startOn: RECURRING_MESSAGES.startInvalid,
    });
  });

  it.each(['2000-01-01', '2028-02-29', '2099-12-31'])(
    'accepts the start %s',
    (startOn) => {
      expect(errors({ ...valid, startOn, endOn: null })).toEqual({});
    },
  );

  it('ends on or after it starts', () => {
    expect(errors({ ...valid, endOn: '2026-01-31' })).toEqual({});
    expect(errors({ ...valid, endOn: '2026-01-30' })).toEqual({
      endOn: RECURRING_MESSAGES.endBeforeStart,
    });
  });

  it.each(['2026-02-30', '2100-01-01', '2026-12-31T00:00:00Z', 5])(
    'refuses the end %j',
    (endOn) => {
      expect(errors({ ...valid, endOn })).toEqual({
        endOn: RECURRING_MESSAGES.endInvalid,
      });
    },
  );

  it('reads a blank or missing end, note or category as none', () => {
    for (const endOn of ['', '  ', null, undefined]) {
      expect(createRecurringSchema.parse({ ...valid, endOn }).endOn).toBeNull();
    }
    for (const field of ['endOn', 'description', 'categoryId'] as const) {
      expect(createRecurringSchema.parse(without(field))).toHaveProperty(
        field,
        null,
      );
    }
    expect(
      createRecurringSchema.parse({ ...valid, description: ' ' }).description,
    ).toBeNull();
  });

  it('bounds the note at 200 characters', () => {
    expect(errors({ ...valid, description: 'a'.repeat(200) })).toEqual({});
    expect(errors({ ...valid, description: 'a'.repeat(201) })).toEqual({
      description: TRANSACTION_MESSAGES.descriptionTooLong,
    });
  });

  it.each(['user_id', 'userId', 'nextOn', 'next_on', 'isActive', 'id'])(
    'refuses %s: it is never input',
    (field) => {
      const result = createRecurringSchema.safeParse({ ...valid, [field]: ID });
      expect(result.error?.issues).toMatchObject([
        { code: 'unrecognized_keys', keys: [field] },
      ]);
    },
  );

  it('reports every error at once', () => {
    expect(
      errors({
        ...valid,
        accountId: '',
        amount: '0',
        frequency: 'daily',
        endOn: '2025-01-01',
      }),
    ).toEqual({
      accountId: TRANSACTION_MESSAGES.accountRequired,
      amount: AMOUNT_MESSAGES.notPositive,
      frequency: RECURRING_MESSAGES.frequencyUnknown,
      endOn: RECURRING_MESSAGES.endBeforeStart,
    });
  });
});

describe('updateRecurringSchema', () => {
  it('is the create schema plus the rule', () => {
    expect(updateRecurringSchema.parse({ id: ID, ...valid })).toEqual({
      id: ID,
      ...createRecurringSchema.parse(valid),
    });
  });

  it('needs a real id, and still checks the dates', () => {
    const result = updateRecurringSchema.safeParse({
      ...valid,
      id: 'nope',
      endOn: '2026-01-01',
    });
    expect(result.error?.issues.map((i) => i.message).sort()).toEqual(
      [RECURRING_MESSAGES.idInvalid, RECURRING_MESSAGES.endBeforeStart].sort(),
    );
  });
});

describe('recurringIdSchema', () => {
  it('names a rule and nothing else', () => {
    expect(recurringIdSchema.parse({ id: ID })).toEqual({ id: ID });
    expect(recurringIdSchema.safeParse({ id: 'nope' }).success).toBe(false);
    expect(
      recurringIdSchema.safeParse({ id: ID, isActive: false }).success,
    ).toBe(false);
  });
});
