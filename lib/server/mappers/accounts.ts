// Account rows -> the Account domain type (M2-B05).
//
// MAY BE IMPORTED BY: lib/server/**.
//
// The only place that knows the `accounts` column names: queries select
// ACCOUNT_COLUMNS and hand rows here, so no generated row type escapes into
// lib/core or components (docs/architecture/api-and-data-access.md#mapper-discipline).

import { isSupportedCurrency } from '@/lib/core/money/currency';
import type { Minor } from '@/lib/core/money/parse';
import type { Account } from '@/lib/core/types';
import type { Tables } from '@/types/database';

/** Named columns, never `*`: a column added later must not flow out unasked. */
export const ACCOUNT_COLUMNS =
  'id, name, type, currency, opening_balance_minor, exclude_from_safe_to_spend, archived_at, created_at';

/**
 * The account columns plus its derived balance, embedded from the
 * account_balances view through the `account_balance` computed relationship
 * (M2-B02), so an account and its balance arrive in one round trip.
 */
export const ACCOUNT_WITH_BALANCE_COLUMNS = `${ACCOUNT_COLUMNS}, account_balance(current_balance_minor)`;

export type AccountRow = Pick<
  Tables<'accounts'>,
  | 'id'
  | 'name'
  | 'type'
  | 'currency'
  | 'opening_balance_minor'
  | 'exclude_from_safe_to_spend'
  | 'archived_at'
  | 'created_at'
>;

/**
 * `balanceMinor` is supplied by the caller, because it is not a column: it is
 * derived from the ledger (docs/adr/0007-derived-account-balances.md).
 */
export function toDomainAccount(row: AccountRow, balanceMinor: Minor): Account {
  // accounts_currency_allowed guarantees this; reaching the throw is a schema
  // bug, and a wrong currency would mis-format every amount on the account.
  if (!isSupportedCurrency(row.currency)) {
    throw new Error(`account has an unsupported currency: ${row.currency}`);
  }
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    currency: row.currency,
    openingBalanceMinor: row.opening_balance_minor,
    balanceMinor,
    excludeFromSafeToSpend: row.exclude_from_safe_to_spend,
    archivedAt: row.archived_at,
    createdAt: row.created_at,
  };
}

/**
 * The balance from an account_balances row (docs/adr/0007-derived-account-balances.md).
 *
 * The view returns a row for every account the caller can read, and coalesces
 * an empty ledger to the opening balance, so neither null can happen. If one
 * does, it is a schema bug: throw, rather than fall back to the opening
 * balance and show a wrong figure that looks like an answer.
 */
export function balanceFromView(
  view: Pick<Tables<'account_balances'>, 'current_balance_minor'> | null,
): Minor {
  if (view?.current_balance_minor == null) {
    throw new Error('account balance missing from account_balances');
  }
  return view.current_balance_minor;
}
