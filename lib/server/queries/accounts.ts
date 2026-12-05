// Account reads (M2-B05).
//
// MAY BE IMPORTED BY: app/ Server Components, lib/server/actions/**.
//
// The user comes from the verified session, never from an argument, and RLS
// scopes every read to that same user. Another user's account is therefore
// indistinguishable from a missing one. Throws on an infrastructure failure —
// reads do not return an envelope (docs/architecture/api-and-data-access.md).
//
// Balances: derived, never stored (docs/adr/0007-derived-account-balances.md).
// Every balance comes from the account_balances view (M2-B02): the opening
// balance plus the account's actual transactions. Account reads embed it, so
// an account and its balance are still one round trip.

import { cache } from 'react';
import { z } from 'zod';

import type { Minor } from '@/lib/core/money/parse';
import type { Account } from '@/lib/core/types';
import { sessionUserId } from '@/lib/server/auth/session';
import {
  ACCOUNT_WITH_BALANCE_COLUMNS,
  balanceFromView,
  toDomainAccount,
} from '@/lib/server/mappers/accounts';
import { createServerSupabaseClient } from '@/lib/server/supabase/server';

/** A malformed id names no account; asking Postgres would raise 22P02. */
const isUuid = (id: string) => z.uuid().safeParse(id).success;

export interface ListAccountsOptions {
  /** Archived accounts are hidden unless asked for. */
  readonly includeArchived?: boolean;
}

/**
 * The user's accounts, ordered by type (in the enum's declared order) and then
 * by name. One query, however many accounts.
 */
export async function listAccounts(
  options: ListAccountsOptions = {},
): Promise<Account[]> {
  const supabase = await createServerSupabaseClient();
  const userId = await sessionUserId(supabase);
  if (!userId) return [];

  let query = supabase
    .from('accounts')
    .select(ACCOUNT_WITH_BALANCE_COLUMNS)
    .eq('user_id', userId);
  if (!options.includeArchived) query = query.is('archived_at', null);

  const { data, error } = await query
    .order('type', { ascending: true })
    .order('name', { ascending: true });
  if (error) throw new Error(`accounts read failed: ${error.code}`);

  return data.map((row) =>
    toDomainAccount(row, balanceFromView(row.account_balance)),
  );
}

/**
 * One account, archived or not, or null — when it does not exist, belongs to
 * another user, or the id is malformed. The caller cannot tell which, by
 * design: "not yours" must read as "not there".
 *
 * Wrapped in React's cache(): an account page reads it for its metadata and
 * again for its body, and one request should ask the database once.
 */
export const getAccount = cache(async function getAccount(
  id: string,
): Promise<Account | null> {
  if (!isUuid(id)) return null;
  const supabase = await createServerSupabaseClient();
  const userId = await sessionUserId(supabase);
  if (!userId) return null;

  const { data, error } = await supabase
    .from('accounts')
    .select(ACCOUNT_WITH_BALANCE_COLUMNS)
    .eq('user_id', userId)
    .eq('id', id)
    .maybeSingle();
  if (error) throw new Error(`account read failed: ${error.code}`);

  return data
    ? toDomainAccount(data, balanceFromView(data.account_balance))
    : null;
});

/**
 * Balances for a set of accounts, in one query. Ids that are malformed, missing,
 * or another user's are simply absent from the result. Archived accounts are
 * NOT filtered out: this answers for the ids it is given, and an archived
 * account's own page still shows its balance. A total, a picker, or a Safe to
 * Spend input must start from listAccounts(), which hides archived accounts.
 */
export async function getAccountBalances(
  ids: readonly string[],
): Promise<Map<string, Minor>> {
  const wanted = [...new Set(ids)].filter(isUuid);
  if (wanted.length === 0) return new Map();
  const supabase = await createServerSupabaseClient();
  const userId = await sessionUserId(supabase);
  if (!userId) return new Map();

  const { data, error } = await supabase
    .from('account_balances')
    .select('account_id, current_balance_minor')
    .eq('user_id', userId)
    .in('account_id', wanted);
  if (error) throw new Error(`account balances read failed: ${error.code}`);

  return new Map(data.map((row) => [row.account_id, balanceFromView(row)]));
}
