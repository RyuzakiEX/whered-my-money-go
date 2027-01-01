import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { addDays } from '@/lib/core/dates/calendar-date';
import {
  computeSafeToSpend,
  SAFE_TO_SPEND_TERM_KEYS,
  type SafeToSpendAccount,
  type SafeToSpendInput,
  type ScheduledItem,
} from '@/lib/core/safe-to-spend';
import { ACCOUNT_TYPES, type PlannedSavingsEntry } from '@/lib/core/types';

/**
 * M7-B06: the ten invariants of
 * docs/domain/safe-to-spend.md#invariants-for-property-tests, over generated
 * inputs. The describe titles carry the doc's numbering.
 */

const RUNS = { numRuns: 500 };
/** ₱100,000,000 in centavos: far past any real figure, far under 2^53. */
const MAX_MINOR = 10_000_000_000;

const amount = fc.integer({ min: 1, max: MAX_MINOR });
const balance = fc.integer({ min: -MAX_MINOR, max: MAX_MINOR });

const accountArb: fc.Arbitrary<SafeToSpendAccount> = fc.record({
  id: fc.uuid(),
  name: fc.string({ minLength: 1, maxLength: 12 }),
  type: fc.constantFrom(...ACCOUNT_TYPES),
  currency: fc.constant('PHP' as const),
  balanceMinor: balance,
  excludeFromSafeToSpend: fc.boolean(),
  archivedAt: fc.option(fc.constant('2026-01-01T00:00:00Z'), { freq: 5 }),
});

const plannedArb: fc.Arbitrary<PlannedSavingsEntry> = fc
  .record({
    goalId: fc.uuid(),
    goalName: fc.string({ minLength: 1, maxLength: 12 }),
    target: fc.integer({ min: 0, max: MAX_MINOR }),
    contributed: fc.integer({ min: 0, max: MAX_MINOR }),
  })
  .map(({ goalId, goalName, target, contributed }) => ({
    goalId,
    goalName,
    effectiveMonthlyTargetMinor: target,
    contributedThisPeriodMinor: contributed,
    plannedMinor: Math.max(0, target - contributed),
  }));

/** An item `offset` days from today; a debt payment is always outgoing. */
const itemArb = (
  today: string,
  offset: fc.Arbitrary<number>,
): fc.Arbitrary<ScheduledItem> =>
  fc
    .record({
      id: fc.uuid(),
      label: fc.string({ maxLength: 12 }),
      offset,
      amountMinor: amount,
      kind: fc.constantFrom('in', 'out', 'debt'),
      sourceKind: fc.constantFrom('transaction', 'recurring'),
    })
    .map(({ offset: days, kind, ...rest }) => ({
      ...rest,
      date: addDays(today, days),
      currency: 'PHP',
      direction: kind === 'in' ? 'in' : 'out',
      isDebtPayment: kind === 'debt',
    }));

interface Case {
  readonly input: SafeToSpendInput;
  /** Days from today to the horizon's last day: 0 on the last day itself. */
  readonly span: number;
}

/**
 * Any day of a year and a horizon of 0–30 days: empty account sets, no goals,
 * negative balances, and items before, inside and after the horizon.
 */
const caseArb: fc.Arbitrary<Case> = fc
  .record({
    day: fc.integer({ min: 0, max: 364 }),
    span: fc.integer({ min: 0, max: 30 }),
  })
  .chain(({ day, span }) => {
    const today = addDays('2026-01-01', day);
    return fc
      .record({
        accounts: fc.array(accountArb, { maxLength: 6 }),
        scheduled: fc.array(itemArb(today, fc.integer({ min: -40, max: 70 })), {
          maxLength: 12,
        }),
        plannedSavings: fc.array(plannedArb, { maxLength: 4 }),
        receivedIncomeThisPeriodMinor: fc.integer({ min: 0, max: MAX_MINOR }),
      })
      .map((parts) => ({
        span,
        input: {
          today,
          horizon: { from: today, to: addDays(today, span) },
          currency: 'PHP',
          ...parts,
        },
      }));
  });

/** A case with a horizon past today, and an item that counts inside it. */
const caseWithUpcomingItem = caseArb
  .filter(({ span }) => span > 0)
  .chain(({ input, span }) =>
    itemArb(input.today, fc.integer({ min: 1, max: span })).map((item) => ({
      input,
      item,
    })),
  );

const total = (input: SafeToSpendInput) => computeSafeToSpend(input).totalMinor;

const withItem = (
  input: SafeToSpendInput,
  item: ScheduledItem,
): SafeToSpendInput => ({ ...input, scheduled: [...input.scheduled, item] });

const counted = (account: SafeToSpendAccount) =>
  !account.excludeFromSafeToSpend && account.archivedAt === null;

describe('1. the breakdown sums to the total', () => {
  it('Σ term × sign is the headline, and Σ contributions is each term', async () => {
    await fc.assert(
      fc.property(caseArb, ({ input }) => {
        const result = computeSafeToSpend(input);
        expect(result.terms.map((t) => t.key)).toEqual(SAFE_TO_SPEND_TERM_KEYS);
        expect(
          result.terms.reduce((sum, t) => sum + t.sign * t.totalMinor, 0),
        ).toBe(result.totalMinor);
        for (const term of result.terms) {
          expect(
            term.contributions.reduce((sum, c) => sum + c.amountMinor, 0),
          ).toBe(term.totalMinor);
        }
      }),
      RUNS,
    );
  });
});

describe('2 and 3. a scheduled item moves the total its own way', () => {
  it('an expense in the horizon lowers it by its amount, never raises it', async () => {
    await fc.assert(
      fc.property(caseWithUpcomingItem, fc.boolean(), (c, isDebtPayment) => {
        const expense = { ...c.item, direction: 'out' as const, isDebtPayment };
        expect(total(withItem(c.input, expense))).toBe(
          total(c.input) - expense.amountMinor,
        );
      }),
      RUNS,
    );
  });

  it('income in the horizon raises it by its amount, never lowers it', async () => {
    await fc.assert(
      fc.property(caseWithUpcomingItem, ({ input, item }) => {
        const income = {
          ...item,
          direction: 'in' as const,
          isDebtPayment: false,
        };
        expect(total(withItem(input, income))).toBe(
          total(input) + income.amountMinor,
        );
      }),
      RUNS,
    );
  });
});

describe('4 and 5. account balances', () => {
  it('raising a counted balance by δ raises the total by exactly δ', async () => {
    await fc.assert(
      fc.property(caseArb, accountArb, amount, ({ input }, extra, delta) => {
        const included = {
          ...extra,
          excludeFromSafeToSpend: false,
          archivedAt: null,
        };
        const at = (balanceMinor: number) =>
          total({
            ...input,
            accounts: [...input.accounts, { ...included, balanceMinor }],
          });
        expect(at(included.balanceMinor + delta)).toBe(
          at(included.balanceMinor) + delta,
        );
      }),
      RUNS,
    );
  });

  it('an excluded or archived balance has no effect at all', async () => {
    await fc.assert(
      fc.property(caseArb, balance, ({ input }, other) => {
        const accounts = input.accounts.map((a) =>
          counted(a) ? a : { ...a, balanceMinor: other },
        );
        expect(computeSafeToSpend({ ...input, accounts })).toEqual(
          computeSafeToSpend(input),
        );
        expect(
          computeSafeToSpend({ ...input, accounts: accounts.filter(counted) }),
        ).toEqual(computeSafeToSpend(input));
      }),
      RUNS,
    );
  });
});

describe('6. determinism', () => {
  it('the same input gives the same output, and is not mutated', async () => {
    await fc.assert(
      fc.property(caseArb, ({ input }) => {
        const before = structuredClone(input);
        const first = computeSafeToSpend(input);
        expect(computeSafeToSpend(structuredClone(input))).toEqual(first);
        expect(input).toEqual(before);
      }),
      RUNS,
    );
  });
});

describe('7. integrality', () => {
  it('every returned amount is a safe integer', async () => {
    await fc.assert(
      fc.property(caseArb, ({ input }) => {
        const result = computeSafeToSpend(input);
        const amounts = [
          result.totalMinor,
          ...result.terms.flatMap((t) => [
            t.totalMinor,
            ...t.contributions.map((c) => c.amountMinor),
          ]),
        ];
        expect(amounts.every(Number.isSafeInteger)).toBe(true);
      }),
      RUNS,
    );
  });
});

describe('8. horizon boundedness', () => {
  it('an item outside [from, to] changes nothing, the band included', async () => {
    const outside = caseArb.chain(({ input, span }) =>
      itemArb(
        input.today,
        fc.oneof(
          fc.integer({ min: -400, max: -1 }),
          fc.integer({ min: span + 1, max: span + 400 }),
        ),
      ).map((item) => ({ input, item })),
    );
    await fc.assert(
      fc.property(outside, ({ input, item }) => {
        expect(computeSafeToSpend(withItem(input, item))).toEqual(
          computeSafeToSpend(input),
        );
      }),
      RUNS,
    );
  });

  it('the last day is inside; today is inside for an occurrence only', async () => {
    await fc.assert(
      fc.property(caseWithUpcomingItem, ({ input, item }) => {
        const expense = {
          ...item,
          direction: 'out' as const,
          isDebtPayment: false,
        };
        const change = (over: Partial<ScheduledItem>) =>
          total(withItem(input, { ...expense, ...over })) - total(input);
        expect(change({ date: input.horizon.to })).toBe(-expense.amountMinor);
        expect(change({ date: input.today, sourceKind: 'recurring' })).toBe(
          -expense.amountMinor,
        );
        // A transaction dated today is actual: already in the balance.
        expect(
          Math.abs(change({ date: input.today, sourceKind: 'transaction' })),
        ).toBe(0);
      }),
      RUNS,
    );
  });
});

/**
 * The dedupe itself (`dedupeMaterialized`) is M8-B03's, with its own
 * idempotence test. What holds here is the half this function owns: a row
 * already settled into the balance adds nothing, so handing over a list with
 * the settled rows removed, or removed twice, gives the same answer.
 */
describe('9. dedupe idempotence', () => {
  it('dropping what is already actual changes nothing', async () => {
    const unsettled = (input: SafeToSpendInput): SafeToSpendInput => ({
      ...input,
      scheduled: input.scheduled.filter(
        (s) => s.sourceKind === 'recurring' || s.date > input.today,
      ),
    });
    await fc.assert(
      fc.property(caseArb, ({ input }) => {
        const once = unsettled(input);
        expect(computeSafeToSpend(once)).toEqual(computeSafeToSpend(input));
        expect(computeSafeToSpend(unsettled(once))).toEqual(
          computeSafeToSpend(once),
        );
      }),
      RUNS,
    );
  });

  it('paying a bill early leaves the total where it was', async () => {
    await fc.assert(
      fc.property(
        caseWithUpcomingItem,
        accountArb,
        ({ input, item }, payer) => {
          const account = {
            ...payer,
            excludeFromSafeToSpend: false,
            archivedAt: null,
          };
          const bill = {
            ...item,
            direction: 'out' as const,
            isDebtPayment: false,
            sourceKind: 'transaction' as const,
          };
          const scheduled = withItem(
            { ...input, accounts: [...input.accounts, account] },
            bill,
          );
          const paid = withItem(
            {
              ...input,
              accounts: [
                ...input.accounts,
                {
                  ...account,
                  balanceMinor: account.balanceMinor - bill.amountMinor,
                },
              ],
            },
            { ...bill, date: input.today },
          );
          expect(total(paid)).toBe(total(scheduled));
        },
      ),
      RUNS,
    );
  });
});

describe('10. band consistency', () => {
  it('red ⟺ total <= 0, and green needs known income', async () => {
    await fc.assert(
      fc.property(caseArb, fc.boolean(), ({ input }, noIncome) => {
        const value = noIncome
          ? {
              ...input,
              receivedIncomeThisPeriodMinor: 0,
              scheduled: input.scheduled.filter((s) => s.direction === 'out'),
            }
          : input;
        const result = computeSafeToSpend(value);
        expect(result.status === 'red').toBe(result.totalMinor <= 0);
        if (noIncome) expect(result.status).not.toBe('green');
      }),
      RUNS,
    );
  });

  // A property that never meets a band proves nothing about it.
  it('the generator reaches all three bands', async () => {
    const samples = await fc.sample(caseArb, {
      numRuns: 500,
      seed: 20_261_215,
    });
    const bands = samples.map(({ input }) => computeSafeToSpend(input).status);
    expect(new Set(bands)).toEqual(new Set(['green', 'amber', 'red']));
  });
});
