import { beforeEach, describe, expect, it, vi } from 'vitest';

const updateTag = vi.fn();
vi.mock('next/cache', () => ({ updateTag }));

const {
  revalidateForAccountChange,
  revalidateForAccountRemoval,
  revalidateForBudgetChange,
  revalidateForGoalChange,
  revalidateForGoalContribution,
  revalidateForCategoryChange,
  revalidateForProfileChange,
  revalidateForRecurringChange,
  revalidateForRecurringPayment,
  revalidateForTransferCreation,
  revalidateForTransactionChange,
} = await import('@/lib/server/cache/revalidate');
const { tags } = await import('@/lib/server/cache/tags');

/**
 * The invalidation matrix in docs/architecture/state-and-caching.md is the
 * specification; this test is its executable form. A helper that misses a
 * tag means a user changes something and watches a figure not move.
 */

beforeEach(() => {
  updateTag.mockClear();
});

describe('tags', () => {
  it('namespaces every tag by user, so users cannot touch each other', () => {
    for (const make of Object.values(tags)) {
      expect(make('u-1')).toMatch(/^user:u-1:/);
      expect(make('u-1')).not.toBe(make('u-2'));
    }
  });
});

/**
 * The "Update profile" row of the matrix in
 * docs/architecture/state-and-caching.md, written out — plus `profile`
 * itself (M1-B07). Comparing against "every tag that exists" would be
 * circular: it passes whatever the helper does (code review of #53).
 */
const PROFILE_CHANGE_ROW = [
  'accounts',
  'transactions',
  'categories',
  'budgets',
  'goals',
  'recurring',
  'dashboard',
  'sts',
  'timeline',
  'profile',
] as const;

describe('revalidateForProfileChange', () => {
  it('invalidates exactly the documented row, for that user', () => {
    revalidateForProfileChange('u-1');
    const invalidated = updateTag.mock.calls
      .map(([tag]) => tag as string)
      .sort();
    expect(invalidated).toEqual(
      PROFILE_CHANGE_ROW.map((name) => tags[name]('u-1')).sort(),
    );
  });

  it("never touches another user's tags", () => {
    revalidateForProfileChange('u-1');
    for (const [tag] of updateTag.mock.calls) {
      expect(tag).toMatch(/^user:u-1:/);
    }
  });
});

/**
 * The account rows of the matrix (M2-B06), written out for the same reason.
 * "Create / update account" and "Archive / delete account"; restoring an
 * archived account undoes an archive, so it takes the archive row.
 */
const ACCOUNT_CHANGE_ROW = [
  'accounts',
  'dashboard',
  'sts',
  'timeline',
] as const;
const ACCOUNT_REMOVAL_ROW = [
  'accounts',
  'transactions',
  'recurring',
  'dashboard',
  'sts',
  'timeline',
] as const;

/**
 * "Create / update / delete transaction" (M3-B07), written out: `budgets`
 * because a budget's spent figure is derived from transactions.
 */
const TRANSACTION_CHANGE_ROW = [
  'accounts',
  'transactions',
  'budgets',
  'dashboard',
  'sts',
  'timeline',
] as const;

/**
 * "Create / update / delete category" (M3-B08), written out. Not `accounts`,
 * `sts`, or `timeline`: no balance or projection depends on how a transaction
 * is labelled.
 */
const CATEGORY_CHANGE_ROW = [
  'transactions',
  'categories',
  'budgets',
  'dashboard',
] as const;

/**
 * "Create transfer (two legs)" (M3-B09), written out: no `budgets`, because
 * moving money between accounts is not spending it.
 */
const TRANSFER_CREATION_ROW = [
  'accounts',
  'transactions',
  'dashboard',
  'sts',
  'timeline',
] as const;

/**
 * "Create / update / delete budget" (M5-B05), written out: no `sts`, because
 * Safe to Spend's PlannedSavings term comes from goals, not budgets.
 */
const BUDGET_CHANGE_ROW = ['budgets', 'dashboard'] as const;

/** "Create / update / delete goal" (M6-B06): `sts`, for PlannedSavings. */
const GOAL_CHANGE_ROW = ['goals', 'dashboard', 'sts'] as const;

/** "Add goal contribution" (M6-B06), written out. */
const GOAL_CONTRIBUTION_ROW = [
  'accounts',
  'transactions',
  'goals',
  'dashboard',
  'sts',
  'timeline',
] as const;

/** "Create / update / pause / delete recurring" (M8-B07), written out. */
const RECURRING_CHANGE_ROW = [
  'recurring',
  'dashboard',
  'sts',
  'timeline',
] as const;

/** "Record a payment against a rule" (M8-B09), written out. */
const RECURRING_PAYMENT_ROW = [
  'accounts',
  'transactions',
  'budgets',
  'recurring',
  'dashboard',
  'sts',
  'timeline',
] as const;

describe.each([
  [
    'revalidateForRecurringPayment',
    revalidateForRecurringPayment,
    RECURRING_PAYMENT_ROW,
  ],
  [
    'revalidateForRecurringChange',
    revalidateForRecurringChange,
    RECURRING_CHANGE_ROW,
  ],
  ['revalidateForGoalChange', revalidateForGoalChange, GOAL_CHANGE_ROW],
  [
    'revalidateForGoalContribution',
    revalidateForGoalContribution,
    GOAL_CONTRIBUTION_ROW,
  ],
  ['revalidateForBudgetChange', revalidateForBudgetChange, BUDGET_CHANGE_ROW],
  [
    'revalidateForTransferCreation',
    revalidateForTransferCreation,
    TRANSFER_CREATION_ROW,
  ],
  [
    'revalidateForCategoryChange',
    revalidateForCategoryChange,
    CATEGORY_CHANGE_ROW,
  ],
  [
    'revalidateForTransactionChange',
    revalidateForTransactionChange,
    TRANSACTION_CHANGE_ROW,
  ],
  [
    'revalidateForAccountChange',
    revalidateForAccountChange,
    ACCOUNT_CHANGE_ROW,
  ],
  [
    'revalidateForAccountRemoval',
    revalidateForAccountRemoval,
    ACCOUNT_REMOVAL_ROW,
  ],
] as const)('%s', (_, helper, row) => {
  it('invalidates exactly the documented row, for that user', () => {
    helper('u-1');
    const invalidated = updateTag.mock.calls
      .map(([tag]) => tag as string)
      .sort();
    expect(invalidated).toEqual(row.map((name) => tags[name]('u-1')).sort());
  });
});
