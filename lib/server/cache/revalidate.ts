// Named invalidation helpers — one per kind of mutation. Every Server Action
// calls exactly one, so an action states intent rather than plumbing, and the
// invalidation matrix in docs/architecture/state-and-caching.md is checked by
// unit test against these.
//
// MAY BE IMPORTED BY: lib/server/actions/**.
//
// `updateTag`, not `revalidateTag`: in Next 16, updateTag is the Server Action
// API for read-your-own-writes — it expires the entry at once, so the next
// request recomputes. revalidateTag(tag, 'max') may serve stale content while
// it revalidates, and a user who just changed their currency must not see the
// old one on reload.

import { updateTag } from 'next/cache';

import { tags, type TagName } from './tags';

/** Which tags each mutation invalidates — the matrix, as data. */
export const INVALIDATES: Readonly<
  Record<
    | 'profileChange'
    | 'accountChange'
    | 'accountRemoval'
    | 'transactionChange'
    | 'transferCreation'
    | 'categoryChange'
    | 'budgetChange'
    | 'goalChange'
    | 'goalContribution'
    | 'recurringChange'
    | 'recurringPayment',
    readonly TagName[]
  >
> = {
  // Currency and timezone feed every formatted amount and every
  // calendar-date calculation, so a profile change invalidates everything.
  profileChange: [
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
  ],
  // "Create / update account": a new or edited account moves the balances,
  // the totals, Safe to Spend, and the Timeline's starting balance.
  accountChange: ['accounts', 'dashboard', 'sts', 'timeline'],
  // "Archive / delete account": also the transactions and recurring rules
  // that hang off the account, which leave every list with it.
  accountRemoval: [
    'accounts',
    'transactions',
    'recurring',
    'dashboard',
    'sts',
    'timeline',
  ],
  // "Create / update / delete transaction": the list, every balance, budget
  // usage (spent is derived from transactions), the dashboard totals, Safe to
  // Spend, and the Timeline.
  transactionChange: [
    'accounts',
    'transactions',
    'budgets',
    'dashboard',
    'sts',
    'timeline',
  ],
  // "Create transfer (two legs)": both accounts' balances, the list, and
  // everything built on balances. Not `budgets`: a transfer is not spending,
  // so no budget's spent figure moves.
  transferCreation: [
    'accounts',
    'transactions',
    'dashboard',
    'sts',
    'timeline',
  ],
  // "Create / update / delete category": the settings list and every picker,
  // the transaction list (which shows each row's category, and loses it when
  // the category is deleted), budgets (which hang off a category), and the
  // dashboard's spending-by-category breakdown.
  categoryChange: ['transactions', 'categories', 'budgets', 'dashboard'],
  // "Create / update / delete budget": the budget page and the dashboard's
  // budget-health widget. Not `sts`: Safe to Spend's PlannedSavings term comes
  // from goals, not budgets.
  budgetChange: ['budgets', 'dashboard'],
  // "Create / update / delete goal": the goals page, the dashboard's goals
  // widget, and Safe to Spend — its PlannedSavings term comes from goals.
  goalChange: ['goals', 'dashboard', 'sts'],
  // "Add goal contribution": as a goal change, plus balances, the
  // transaction list and the Timeline, because a contribution may be linked
  // to a real transaction moving money into savings.
  goalContribution: [
    'accounts',
    'transactions',
    'goals',
    'dashboard',
    'sts',
    'timeline',
  ],
  // "Create / update / pause / delete recurring": the rules list, and every
  // projection made from it. Not `accounts`: a rule moves no money itself.
  recurringChange: ['recurring', 'dashboard', 'sts', 'timeline'],
  // "Record a payment against a rule": a transaction, which also settles one
  // of the rule's occurrences.
  recurringPayment: [
    'accounts',
    'transactions',
    'budgets',
    'recurring',
    'dashboard',
    'sts',
    'timeline',
  ],
};

function invalidate(row: keyof typeof INVALIDATES, userId: string): void {
  for (const name of INVALIDATES[row]) {
    updateTag(tags[name](userId));
  }
}

export function revalidateForProfileChange(userId: string): void {
  invalidate('profileChange', userId);
}

export function revalidateForAccountChange(userId: string): void {
  invalidate('accountChange', userId);
}

/** Archive, restore, and delete: restoring undoes an archive, same row. */
export function revalidateForAccountRemoval(userId: string): void {
  invalidate('accountRemoval', userId);
}

/** Create, update, and delete transaction (M3-B07). */
export function revalidateForTransactionChange(userId: string): void {
  invalidate('transactionChange', userId);
}

/** Create transfer (M3-B09). Deleting one goes through deleteTransaction. */
export function revalidateForTransferCreation(userId: string): void {
  invalidate('transferCreation', userId);
}

/** Create, update, and delete category (M3-B08). */
export function revalidateForCategoryChange(userId: string): void {
  invalidate('categoryChange', userId);
}

/** Create, update, and delete budget (M5-B05). */
export function revalidateForBudgetChange(userId: string): void {
  invalidate('budgetChange', userId);
}

/** Create, update, and delete goal (M6-B06). */
export function revalidateForGoalChange(userId: string): void {
  invalidate('goalChange', userId);
}

/** Add goal contribution (M6-B06). */
export function revalidateForGoalContribution(userId: string): void {
  invalidate('goalContribution', userId);
}

/** Create, update, pause, resume, and delete a recurring rule (M8-B07). */
export function revalidateForRecurringChange(userId: string): void {
  invalidate('recurringChange', userId);
}

/** Record a payment against a recurring rule (M8-B09). */
export function revalidateForRecurringPayment(userId: string): void {
  invalidate('recurringPayment', userId);
}
