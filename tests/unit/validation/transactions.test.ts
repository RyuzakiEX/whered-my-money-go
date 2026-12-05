import { describe, expect, it } from 'vitest';

import { AMOUNT_MESSAGES } from '@/lib/validation/money';
import {
  TRANSACTION_MESSAGES,
  createTransactionSchema,
  createTransferSchema,
  transactionIdSchema,
  updateTransactionSchema,
} from '@/lib/validation/transactions';

/**
 * M3-B05: the transaction contract, consumed by the transaction actions
 * (M3-B07), createTransfer (M3-B09), and the Add Transaction sheet (M3-F01).
 */

function messageFor(
  result: { error?: { issues: { path: PropertyKey[]; message: string }[] } },
  field: string,
): string | undefined {
  return result.error?.issues.find((i) => i.path[0] === field)?.message;
}

const ACCOUNT = '0b6f3a4e-8f1c-4c2a-9d3e-5a7b8c9d0e1f';
const OTHER_ACCOUNT = '1c7a4b5f-9a2d-4d3b-8e4f-6b8c9d0e1f2a';
const CATEGORY = '2d8b5c6a-0b3e-4e4c-9f5a-7c9d0e1f2a3b';
const ID = '3e9c6d7b-1c4f-4f5d-8a6b-8d0e1f2a3b4c';

/** The required fields only; `valid` adds the optional ones. */
const required = {
  accountId: ACCOUNT,
  type: 'expense',
  amount: '1,234.56',
  currency: 'PHP',
  occurredOn: '2026-11-16',
};
const valid = {
  ...required,
  categoryId: CATEGORY,
  description: '  Jollibee  ',
};

describe('createTransactionSchema', () => {
  it('parses a complete transaction, the amount in integer minor units', () => {
    expect(createTransactionSchema.safeParse(valid).data).toEqual({
      accountId: ACCOUNT,
      categoryId: CATEGORY,
      type: 'expense',
      amountMinor: 123_456,
      currency: 'PHP',
      occurredOn: '2026-11-16',
      description: 'Jollibee',
    });
  });

  // The cases M3-B05 names, through the shared parser.
  it.each([
    ['1,234.56', 123_456],
    ['₱1234.5', 123_450],
    ['1234', 123_400],
    ['0.01', 1],
    ['1.234,56', 123_456],
    ['PHP 1234.50', 123_450],
  ])('turns %j into %d minor units', (amount, minor) => {
    expect(
      createTransactionSchema.safeParse({ ...valid, amount }).data?.amountMinor,
    ).toBe(minor);
  });

  it.each([
    ['-5', AMOUNT_MESSAGES.notPositive],
    ['(5)', AMOUNT_MESSAGES.notPositive],
    ['0', AMOUNT_MESSAGES.notPositive],
    ['abc', AMOUNT_MESSAGES.not_a_number],
    ['', AMOUNT_MESSAGES.empty],
    ['1234.567', AMOUNT_MESSAGES.too_many_decimals('PHP')],
    ['1.2.3', AMOUNT_MESSAGES.ambiguous_separators],
    ['$5', AMOUNT_MESSAGES.foreign_currency('PHP')],
    // Past Number.MAX_SAFE_INTEGER minor units.
    ['90071992547409.92', AMOUNT_MESSAGES.out_of_range],
  ])('rejects the amount %j with its own message', (amount, message) => {
    const result = createTransactionSchema.safeParse({ ...valid, amount });
    expect(result.success).toBe(false);
    expect(messageFor(result, 'amount')).toBe(message);
  });

  it('parses the amount in the transaction’s own currency', () => {
    const jpy = { ...valid, currency: 'JPY', amount: '1500' };
    expect(createTransactionSchema.safeParse(jpy).data?.amountMinor).toBe(1500);
    expect(
      messageFor(
        createTransactionSchema.safeParse({ ...jpy, amount: '15.5' }),
        'amount',
      ),
    ).toBe(AMOUNT_MESSAGES.too_many_decimals('JPY'));
  });

  it('reports an amount error alongside other field errors', () => {
    const result = createTransactionSchema.safeParse({
      ...valid,
      accountId: 'nope',
      amount: 'abc',
    });
    expect(messageFor(result, 'accountId')).toBe(
      TRANSACTION_MESSAGES.accountRequired,
    );
    expect(messageFor(result, 'amount')).toBe(AMOUNT_MESSAGES.not_a_number);
  });

  // A non-string amount must come back as a field error, never reach the
  // parser (which expects text) and throw.
  it.each([[5], [null], [{}]])(
    'returns a field error, not a throw, for the amount %j',
    (amount) => {
      const result = createTransactionSchema.safeParse({ ...valid, amount });
      expect(result.success).toBe(false);
      expect(messageFor(result, 'amount')).toBeDefined();
    },
  );

  it('rejects a currency outside the allowlist', () => {
    const result = createTransactionSchema.safeParse({
      ...valid,
      currency: 'GBP',
    });
    expect(messageFor(result, 'currency')).toBe(
      TRANSACTION_MESSAGES.currencyUnknown,
    );
  });

  it.each([
    ['2026-11-16'],
    ['2000-01-01'],
    ['2099-12-31'],
    ['2028-02-29'],
    // Future dates are accepted: M3-F01 labels them as scheduled.
    ['2030-06-15'],
  ])('accepts the calendar date %j', (occurredOn) => {
    expect(
      createTransactionSchema.safeParse({ ...valid, occurredOn }).success,
    ).toBe(true);
  });

  it.each([
    ['20260-11-16'], // the typo the range exists for
    ['1999-12-31'],
    ['2100-01-01'],
    ['2026-02-29'], // not a leap year
    ['2026-13-01'],
    ['2026-04-31'],
    ['2026-11-16T00:00:00Z'], // an instant, not a calendar date
    ['16/11/2026'],
    [''],
  ])('rejects the date %j', (occurredOn) => {
    const result = createTransactionSchema.safeParse({ ...valid, occurredOn });
    expect(messageFor(result, 'occurredOn')).toBe(
      TRANSACTION_MESSAGES.dateInvalid,
    );
  });

  it('accepts no category: an uncategorised income or expense is allowed', () => {
    const withNull = createTransactionSchema.safeParse({
      ...valid,
      categoryId: null,
    });
    const withoutKey = { ...required, description: valid.description };
    expect(withNull.data?.categoryId).toBeNull();
    expect(
      createTransactionSchema.safeParse(withoutKey).data?.categoryId,
    ).toBeNull();
  });

  it('turns a blank description into null and caps it at 200 characters', () => {
    expect(
      createTransactionSchema.safeParse({ ...valid, description: '   ' }).data
        ?.description,
    ).toBeNull();
    const withoutKey = { ...required, categoryId: CATEGORY };
    expect(
      createTransactionSchema.safeParse(withoutKey).data?.description,
    ).toBeNull();
    expect(
      createTransactionSchema.safeParse({
        ...valid,
        description: 'x'.repeat(200),
      }).success,
    ).toBe(true);
    expect(
      messageFor(
        createTransactionSchema.safeParse({
          ...valid,
          description: 'x'.repeat(201),
        }),
        'description',
      ),
    ).toBe(TRANSACTION_MESSAGES.descriptionTooLong);
  });

  it('counts description length in characters, as char_length does', () => {
    expect(
      createTransactionSchema.safeParse({
        ...valid,
        description: '🍜'.repeat(200),
      }).success,
    ).toBe(true);
    expect(
      messageFor(
        createTransactionSchema.safeParse({
          ...valid,
          description: '🍜'.repeat(201),
        }),
        'description',
      ),
    ).toBe(TRANSACTION_MESSAGES.descriptionTooLong);
  });

  // Transfers go through createTransferSchema, as two legs (M3-B09). A lone
  // `transfer` row submitted here would be an orphan leg.
  it('rejects type "transfer": a transfer is created by createTransferSchema', () => {
    const result = createTransactionSchema.safeParse({
      ...valid,
      type: 'transfer',
      categoryId: null,
    });
    expect(messageFor(result, 'type')).toBe(TRANSACTION_MESSAGES.typeUnknown);
  });

  // Ownership comes from the session, never from input.
  it.each([['user_id'], ['userId'], ['transfer_group_id'], ['amountMinor']])(
    'rejects the unknown key %j',
    (key) => {
      expect(
        createTransactionSchema.safeParse({ ...valid, [key]: ACCOUNT }).success,
      ).toBe(false);
    },
  );
});

describe('createTransactionSchema with an unknown key', () => {
  it('still reports a bad amount alongside the unknown key', () => {
    const result = createTransactionSchema.safeParse({
      accountId: ACCOUNT,
      type: 'expense',
      amount: '-5',
      currency: 'PHP',
      occurredOn: '2026-11-20',
      user_id: ACCOUNT,
    });
    expect(messageFor(result, 'amount')).toBe(AMOUNT_MESSAGES.notPositive);
  });
});

describe('updateTransactionSchema', () => {
  it('takes the id plus every create field', () => {
    expect(
      updateTransactionSchema.safeParse({ ...valid, id: ID }).data,
    ).toMatchObject({ id: ID, amountMinor: 123_456, type: 'expense' });
  });

  it('requires a valid id', () => {
    expect(
      messageFor(
        updateTransactionSchema.safeParse({ ...valid, id: 'x' }),
        'id',
      ),
    ).toBe(TRANSACTION_MESSAGES.idInvalid);
    expect(updateTransactionSchema.safeParse(valid).success).toBe(false);
  });
});

describe('transactionIdSchema', () => {
  it('names a transaction and nothing else', () => {
    expect(transactionIdSchema.safeParse({ id: ID }).data).toEqual({ id: ID });
    expect(
      transactionIdSchema.safeParse({ id: ID, userId: ACCOUNT }).success,
    ).toBe(false);
  });
});

describe('createTransferSchema', () => {
  const transfer = {
    fromAccountId: ACCOUNT,
    toAccountId: OTHER_ACCOUNT,
    amount: '5,000',
    currency: 'PHP',
    occurredOn: '2026-11-20',
    description: 'To savings',
  };

  it('parses a transfer, the amount in integer minor units', () => {
    expect(createTransferSchema.safeParse(transfer).data).toEqual({
      fromAccountId: ACCOUNT,
      toAccountId: OTHER_ACCOUNT,
      amountMinor: 500_000,
      currency: 'PHP',
      occurredOn: '2026-11-20',
      description: 'To savings',
    });
  });

  it('refuses the same account as source and destination', () => {
    const result = createTransferSchema.safeParse({
      ...transfer,
      toAccountId: ACCOUNT,
    });
    expect(messageFor(result, 'toAccountId')).toBe(
      TRANSACTION_MESSAGES.transferSameAccount,
    );
  });

  // z.uuid() accepts either case and Postgres reads both as one uuid, so a
  // case-only difference is the same account.
  it('refuses the same account written in a different letter case', () => {
    const result = createTransferSchema.safeParse({
      ...transfer,
      toAccountId: ACCOUNT.toUpperCase(),
    });
    expect(ACCOUNT.toUpperCase()).not.toBe(ACCOUNT);
    expect(messageFor(result, 'toAccountId')).toBe(
      TRANSACTION_MESSAGES.transferSameAccount,
    );
  });

  // An unknown key is an issue with an empty path, but the fields still
  // parsed: the cross-field checks must still report alongside it.
  it('still reports a same-account transfer when an unknown key is present', () => {
    const result = createTransferSchema.safeParse({
      ...transfer,
      toAccountId: ACCOUNT,
      user_id: ACCOUNT,
    });
    expect(messageFor(result, 'toAccountId')).toBe(
      TRANSACTION_MESSAGES.transferSameAccount,
    );
  });

  // The AC's "a transfer has no category_id": a transfer is not spending or
  // earning, so the field does not exist on this schema and strict() refuses it.
  it('refuses a category: a transfer is not income or expense', () => {
    expect(
      createTransferSchema.safeParse({ ...transfer, categoryId: CATEGORY })
        .success,
    ).toBe(false);
  });

  it('applies the same amount and date rules as any transaction', () => {
    expect(
      messageFor(
        createTransferSchema.safeParse({ ...transfer, amount: '-5' }),
        'amount',
      ),
    ).toBe(AMOUNT_MESSAGES.notPositive);
    expect(
      messageFor(
        createTransferSchema.safeParse({
          ...transfer,
          occurredOn: '20260-11-20',
        }),
        'occurredOn',
      ),
    ).toBe(TRANSACTION_MESSAGES.dateInvalid);
  });

  it('rejects unknown keys', () => {
    expect(
      createTransferSchema.safeParse({ ...transfer, user_id: ACCOUNT }).success,
    ).toBe(false);
  });
});

// A Server Action receives `unknown`: a missing or non-object body must come
// back as a failed parse, never a throw (which would surface as a 500), and
// must not invent field errors about input that was never an object.
describe.each([
  ['createTransactionSchema', createTransactionSchema],
  ['updateTransactionSchema', updateTransactionSchema],
  ['createTransferSchema', createTransferSchema],
])('%s with a non-object input', (_name, schema) => {
  it.each([[null], [undefined], ['x'], [5], [[]]])(
    'fails, without throwing or inventing field errors, for %j',
    (input) => {
      const result = schema.safeParse(input);
      expect(result.success).toBe(false);
      expect(
        result.error?.issues.filter((issue) => issue.path.length > 0),
      ).toEqual([]);
    },
  );
});
