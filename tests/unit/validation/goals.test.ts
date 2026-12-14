import { describe, expect, it } from 'vitest';

import { GOAL_STATUSES } from '@/lib/core/types';
import { AMOUNT_MESSAGES } from '@/lib/validation/money';
import {
  GOAL_MESSAGES,
  contributionCreateSchema,
  goalCreateSchema,
  goalIdSchema,
  goalStatusSchema,
  goalUpdateSchema,
} from '@/lib/validation/goals';

/**
 * M6-B03: the goal contract, consumed by the goal actions (M6-B06) and the
 * goal dialog and contribution sheet (M6-F02, M6-F03).
 */

function messageFor(
  result: { error?: { issues: { path: PropertyKey[]; message: string }[] } },
  field: string,
): string | undefined {
  return result.error?.issues.find((i) => i.path[0] === field)?.message;
}

const php = goalCreateSchema('PHP');
const ID = '0b6f3a4e-8f1c-4c2a-9d3e-5a7b8c9d0e1f';
const GOAL = '5c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f';
const ACCOUNT = '7e8f9a0b-1c2d-4e3f-8a5b-6c7d8e9f0a1b';
const TRANSACTION = '2a3b4c5d-6e7f-4a8b-9c0d-1e2f3a4b5c6d';
const TO_ACCOUNT = '3b4c5d6e-7f8a-4b9c-8d1e-2f3a4b5c6d7e';
const valid = {
  name: 'Japan Trip',
  targetAmount: '120,000',
  targetDate: '2027-06-01',
  displayOrder: 1,
};

function withoutDisplayOrder() {
  return {
    name: valid.name,
    targetAmount: valid.targetAmount,
    targetDate: valid.targetDate,
  };
}

describe('goalCreateSchema', () => {
  it('parses a goal, with the target in integer minor units', () => {
    expect(php.safeParse(valid).data).toEqual({
      name: 'Japan Trip',
      targetAmountMinor: 12_000_000,
      targetDate: '2027-06-01',
      displayOrder: 1,
    });
  });

  it('parses decimal text exactly, never through a float', () => {
    expect(
      php.safeParse({ ...valid, targetAmount: '100,000.30' }).data
        ?.targetAmountMinor,
    ).toBe(10_000_030);
    expect(
      php.safeParse({ ...valid, targetAmount: '0.01' }).data?.targetAmountMinor,
    ).toBe(1);
  });

  it('parses in the currency it was built for', () => {
    const jpy = goalCreateSchema('JPY');
    expect(
      jpy.safeParse({ ...valid, targetAmount: '50000' }).data
        ?.targetAmountMinor,
    ).toBe(50_000);
    expect(
      messageFor(
        jpy.safeParse({ ...valid, targetAmount: '50.5' }),
        'targetAmount',
      ),
    ).toBe(AMOUNT_MESSAGES.too_many_decimals('JPY'));
  });

  it.each(['0', '0.00', '-100'])(
    'refuses a target of %s: a goal needs something to reach',
    (targetAmount) => {
      expect(
        messageFor(php.safeParse({ ...valid, targetAmount }), 'targetAmount'),
      ).toBe(AMOUNT_MESSAGES.notPositive);
    },
  );

  it('refuses an amount that is not a number', () => {
    expect(
      messageFor(
        php.safeParse({ ...valid, targetAmount: 'lots' }),
        'targetAmount',
      ),
    ).toBe(AMOUNT_MESSAGES.not_a_number);
  });

  it('trims the name, and refuses one that is blank or over 80 characters', () => {
    expect(php.safeParse({ ...valid, name: '  Japan Trip  ' }).data?.name).toBe(
      'Japan Trip',
    );
    expect(messageFor(php.safeParse({ ...valid, name: '   ' }), 'name')).toBe(
      GOAL_MESSAGES.nameRequired,
    );
    expect(php.safeParse({ ...valid, name: 'x'.repeat(80) }).success).toBe(
      true,
    );
    expect(
      messageFor(php.safeParse({ ...valid, name: 'x'.repeat(81) }), 'name'),
    ).toBe(GOAL_MESSAGES.nameTooLong);
  });

  describe('target date', () => {
    it.each([undefined, null, '', '   '])(
      'is optional: %j is a goal with no deadline',
      (targetDate) => {
        expect(php.safeParse({ ...valid, targetDate }).data?.targetDate).toBe(
          null,
        );
      },
    );

    it('accepts a date in the past: the projection shows the goal as behind', () => {
      expect(
        php.safeParse({ ...valid, targetDate: '2020-01-31' }).data?.targetDate,
      ).toBe('2020-01-31');
    });

    it.each([
      ['2027-02-30', 'not a real day'],
      ['2027-13-01', 'no month 13'],
      ['2027-6-1', 'not YYYY-MM-DD'],
      ['2027-06-01T00:00:00Z', 'an instant, not a calendar date'],
      ['1999-12-31', 'before the sane range'],
      ['2100-01-01', 'after the sane range'],
    ])('refuses %s (%s)', (targetDate) => {
      expect(
        messageFor(php.safeParse({ ...valid, targetDate }), 'targetDate'),
      ).toBe(GOAL_MESSAGES.targetDateInvalid);
    });

    it('accepts the edges of the range', () => {
      for (const targetDate of ['2000-01-01', '2099-12-31']) {
        expect(php.safeParse({ ...valid, targetDate }).success).toBe(true);
      }
    });
  });

  describe('display order', () => {
    it('defaults to 0 when not given', () => {
      const rest = withoutDisplayOrder();
      expect(php.safeParse(rest).data?.displayOrder).toBe(0);
    });

    it('accepts the smallint range and refuses beyond it, fractions and negatives', () => {
      expect(php.safeParse({ ...valid, displayOrder: 32_767 }).success).toBe(
        true,
      );
      for (const displayOrder of [-1, 32_768, 1.5]) {
        expect(
          messageFor(php.safeParse({ ...valid, displayOrder }), 'displayOrder'),
        ).toBe(GOAL_MESSAGES.displayOrderInvalid);
      }
    });
  });

  it('is strict: ownership and derived fields cannot be submitted', () => {
    for (const extra of [
      { userId: ID },
      { currentAmount: '35,000' },
      { status: 'achieved' },
      { currency: 'USD' },
    ]) {
      const result = php.safeParse({ ...valid, ...extra });
      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.code).toBe('unrecognized_keys');
    }
  });

  it('refuses a missing body without throwing', () => {
    expect(php.safeParse(undefined).success).toBe(false);
    expect(php.safeParse('Japan Trip').success).toBe(false);
  });
});

describe('goalUpdateSchema', () => {
  const update = goalUpdateSchema('PHP');

  it('parses an edit of an existing goal', () => {
    expect(update.safeParse({ ...valid, id: ID }).data).toEqual({
      id: ID,
      name: 'Japan Trip',
      targetAmountMinor: 12_000_000,
      targetDate: '2027-06-01',
      displayOrder: 1,
    });
  });

  it('needs the display order, so an edit cannot silently reset it', () => {
    const rest = withoutDisplayOrder();
    expect(
      messageFor(update.safeParse({ ...rest, id: ID }), 'displayOrder'),
    ).toBe(GOAL_MESSAGES.displayOrderInvalid);
  });

  it('can clear the target date', () => {
    expect(
      update.safeParse({ ...valid, id: ID, targetDate: '' }).data?.targetDate,
    ).toBe(null);
  });

  it('needs a goal id', () => {
    expect(messageFor(update.safeParse(valid), 'id')).toBe(
      GOAL_MESSAGES.idInvalid,
    );
    expect(messageFor(update.safeParse({ ...valid, id: 'goal-1' }), 'id')).toBe(
      GOAL_MESSAGES.idInvalid,
    );
  });
});

describe('goalIdSchema', () => {
  it('names a goal and nothing else', () => {
    expect(goalIdSchema.safeParse({ id: ID }).data).toEqual({ id: ID });
    expect(goalIdSchema.safeParse({ id: ID, cascade: true }).success).toBe(
      false,
    );
    expect(messageFor(goalIdSchema.safeParse({ id: '' }), 'id')).toBe(
      GOAL_MESSAGES.idInvalid,
    );
  });
});

describe('goalStatusSchema', () => {
  it('accepts exactly the four statuses of the database enum', () => {
    for (const status of GOAL_STATUSES) {
      expect(goalStatusSchema.safeParse(status).success).toBe(true);
    }
    for (const status of ['completed', 'abandoned', 'ACTIVE', '']) {
      expect(goalStatusSchema.safeParse(status).success).toBe(false);
    }
    expect(GOAL_STATUSES).toEqual(['active', 'paused', 'achieved', 'archived']);
  });
});

describe('contributionCreateSchema', () => {
  const contribute = contributionCreateSchema('PHP');
  const contribution = {
    goalId: GOAL,
    amount: '42,000',
    occurredOn: '2026-12-13',
  };

  it('parses a contribution with no account: a contribution only', () => {
    expect(contribute.safeParse(contribution).data).toEqual({
      goalId: GOAL,
      amountMinor: 4_200_000,
      occurredOn: '2026-12-13',
      note: null,
      accountId: null,
      toAccountId: null,
      transactionId: null,
    });
  });

  it('takes an account, so the action records the money movement too', () => {
    expect(
      contribute.safeParse({ ...contribution, accountId: ACCOUNT }).data
        ?.accountId,
    ).toBe(ACCOUNT);
  });

  it('takes the account the money went into, with the one it came from (M6-F03)', () => {
    const parsed = contribute.safeParse({
      ...contribution,
      accountId: ACCOUNT,
      toAccountId: TO_ACCOUNT,
    }).data;
    expect([parsed?.accountId, parsed?.toAccountId]).toEqual([
      ACCOUNT,
      TO_ACCOUNT,
    ]);
  });

  it('refuses a destination without a source: there is no movement to record', () => {
    expect(
      messageFor(
        contribute.safeParse({ ...contribution, toAccountId: TO_ACCOUNT }),
        'accountId',
      ),
    ).toBe(GOAL_MESSAGES.fromAccountRequired);
  });

  it('refuses the same account on both sides', () => {
    expect(
      messageFor(
        contribute.safeParse({
          ...contribution,
          accountId: ACCOUNT,
          toAccountId: ACCOUNT,
        }),
        'toAccountId',
      ),
    ).toBe(GOAL_MESSAGES.sameAccount);
  });

  it('refuses a destination that is not an id', () => {
    expect(
      messageFor(
        contribute.safeParse({
          ...contribution,
          accountId: ACCOUNT,
          toAccountId: 'savings',
        }),
        'toAccountId',
      ),
    ).toBe(GOAL_MESSAGES.accountInvalid);
  });

  it('takes an existing transaction to link instead', () => {
    expect(
      contribute.safeParse({ ...contribution, transactionId: TRANSACTION }).data
        ?.transactionId,
    ).toBe(TRANSACTION);
  });

  it('refuses both an account and a transaction: one movement, not two', () => {
    expect(
      messageFor(
        contribute.safeParse({
          ...contribution,
          accountId: ACCOUNT,
          transactionId: TRANSACTION,
        }),
        'accountId',
      ),
    ).toBe(GOAL_MESSAGES.accountOrTransaction);
  });

  it.each(['0', '-500'])(
    'refuses %s: a withdrawal is not a negative contribution',
    (amount) => {
      expect(
        messageFor(contribute.safeParse({ ...contribution, amount }), 'amount'),
      ).toBe(AMOUNT_MESSAGES.notPositive);
    },
  );

  it('needs a real calendar date, and accepts a past one', () => {
    expect(
      contribute.safeParse({ ...contribution, occurredOn: '2026-01-15' })
        .success,
    ).toBe(true);
    for (const occurredOn of ['', '2026-02-30', '2026-12-13T08:00:00+08:00']) {
      expect(
        messageFor(
          contribute.safeParse({ ...contribution, occurredOn }),
          'occurredOn',
        ),
      ).toBe(GOAL_MESSAGES.contributionDateInvalid);
    }
  });

  it('trims the note, stores a blank one as null, and caps it at 200', () => {
    expect(
      contribute.safeParse({ ...contribution, note: '  13th month pay ' }).data
        ?.note,
    ).toBe('13th month pay');
    expect(
      contribute.safeParse({ ...contribution, note: '   ' }).data?.note,
    ).toBe(null);
    expect(
      messageFor(
        contribute.safeParse({ ...contribution, note: 'x'.repeat(201) }),
        'note',
      ),
    ).toBe(GOAL_MESSAGES.noteTooLong);
    // 200 is allowed, and the limit applies after trimming.
    expect(
      contribute.safeParse({ ...contribution, note: ` ${'x'.repeat(200)} ` })
        .data?.note,
    ).toBe('x'.repeat(200));
  });

  it('needs the goal, and valid ids for the optional links', () => {
    expect(
      messageFor(
        contribute.safeParse({ ...contribution, goalId: '' }),
        'goalId',
      ),
    ).toBe(GOAL_MESSAGES.goalRequired);
    expect(
      messageFor(
        contribute.safeParse({ ...contribution, accountId: 'wallet' }),
        'accountId',
      ),
    ).toBe(GOAL_MESSAGES.accountInvalid);
    expect(
      messageFor(
        contribute.safeParse({ ...contribution, transactionId: 'tx' }),
        'transactionId',
      ),
    ).toBe(GOAL_MESSAGES.transactionInvalid);
  });

  it('reports every field error at once, not one at a time', () => {
    const result = contribute.safeParse({
      goalId: '',
      amount: '0',
      occurredOn: 'today',
      accountId: ACCOUNT,
      transactionId: TRANSACTION,
    });
    expect(result.error?.issues.map((i) => i.path[0]).sort()).toEqual([
      'accountId',
      'amount',
      'goalId',
      'occurredOn',
    ]);
  });

  it('is strict, and refuses a missing body without throwing', () => {
    expect(contribute.safeParse({ ...contribution, userId: ID }).success).toBe(
      false,
    );
    expect(contribute.safeParse(undefined).success).toBe(false);
    expect(contribute.safeParse(null).success).toBe(false);
  });
});
