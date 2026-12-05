// Keyset pagination and search for the transaction list (M3-B06).
//
// MAY BE IMPORTED BY: lib/server/queries/**.
//
// Pure: no I/O, so every rule here is unit-tested without a database.
//
// Keyset, not offset (docs/architecture/system-architecture.md#performance-and-scale):
// a page starts strictly after the last row of the previous one, compared on
// (sort key, id). Offset re-reads and discards every earlier row on every
// page, and skips or repeats a row whenever one is inserted or deleted
// between two page loads; a keyset does neither.

import { z } from 'zod';

/**
 * The orderings. The amount sorts compare raw `amount_minor`, which is only a
 * comparison of money within ONE currency: ₱100.00 (10000) outranks ¥5,000
 * (5000). There is no exchange rate in the MVP, so a list mixing currencies is
 * ordered by minor units, not value; the list page should offer amount sorting
 * within one currency (an account filter, or a single-currency user).
 */
export const TRANSACTION_SORTS = [
  'date_desc',
  'date_asc',
  'amount_desc',
  'amount_asc',
] as const;

export type TransactionSort = (typeof TRANSACTION_SORTS)[number];

export const DEFAULT_TRANSACTION_SORT: TransactionSort = 'date_desc';

interface SortSpec {
  /** The column the list is ordered by; `id` always breaks ties. */
  readonly column: 'occurred_on' | 'amount_minor';
  readonly ascending: boolean;
}

export const SORT_SPECS: Readonly<Record<TransactionSort, SortSpec>> = {
  date_desc: { column: 'occurred_on', ascending: false },
  date_asc: { column: 'occurred_on', ascending: true },
  amount_desc: { column: 'amount_minor', ascending: false },
  amount_asc: { column: 'amount_minor', ascending: true },
};

/** Where the next page starts: the last row of this one. */
export interface KeysetPosition {
  readonly sort: TransactionSort;
  /** The last row's `occurred_on` or `amount_minor`, by `sort`. */
  readonly key: string | number;
  readonly id: string;
}

// Each value is checked to its exact shape before it is ever placed in a
// PostgREST filter string, so a crafted cursor cannot add a filter of its own.
// A real calendar date, not just the digit pattern: '2026-02-30' would pass a
// regex and then make Postgres raise 22008 — a 500, not a first page.
const dateKey = z.iso.date();
const amountKey = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const cursorSchema = z.tuple([
  z.enum(TRANSACTION_SORTS),
  z.unknown(),
  z.uuid(),
]);

/**
 * The opaque cursor for a position: base64url of a small JSON tuple. Opaque
 * so a caller treats it as a token, not something to build or edit.
 */
export function encodeCursor(position: KeysetPosition): string {
  return Buffer.from(
    JSON.stringify([position.sort, position.key, position.id]),
  ).toString('base64url');
}

/**
 * The position in `cursor`, or null when it is not one this module made for
 * `sort` — garbage, edited, or from a different ordering. Null means "start
 * from the first page": a cursor is user input (it can sit in the URL), and
 * like any hand-edited parameter it falls back rather than throws
 * (docs/architecture/state-and-caching.md#url-as-view-state).
 */
export function decodeCursor(
  cursor: string,
  sort: TransactionSort,
): KeysetPosition | null {
  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  const parsed = cursorSchema.safeParse(raw);
  if (!parsed.success) return null;
  const [cursorSort, key, id] = parsed.data;
  if (cursorSort !== sort) return null;
  const keyShape =
    SORT_SPECS[sort].column === 'occurred_on' ? dateKey : amountKey;
  const checkedKey = keyShape.safeParse(key);
  if (!checkedKey.success) return null;
  return { sort, key: checkedKey.data, id };
}

/**
 * The PostgREST `or` filter selecting the rows strictly after `position` in
 * its ordering: a greater (or, descending, lesser) sort key, or an equal key
 * and a greater (lesser) id.
 */
export function keysetFilter(position: KeysetPosition): string {
  const { column, ascending } = SORT_SPECS[position.sort];
  const op = ascending ? 'gt' : 'lt';
  const key = String(position.key);
  return `${column}.${op}.${key},and(${column}.eq.${key},id.${op}.${position.id})`;
}

/**
 * An inclusive bound on the sort column, implied by keysetFilter and sent
 * alongside it. Postgres cannot turn the `or` into an index condition, so
 * without this a later page reads and discards every row before its position
 * (measured in the M3-B06 PR: 3,828 rows filtered out to return 51); with it,
 * the scan of transactions_user_occurred_idx starts at the position.
 */
export function keysetBound(position: KeysetPosition): {
  readonly column: SortSpec['column'];
  readonly operator: 'gte' | 'lte';
  readonly value: string;
} {
  const { column, ascending } = SORT_SPECS[position.sort];
  return {
    column,
    operator: ascending ? 'gte' : 'lte',
    value: String(position.key),
  };
}

/** The longest description search accepted: longer than any description. */
export const SEARCH_MAX_LENGTH = 200;

/**
 * A case-insensitive POSIX regex (PostgREST `imatch`, Postgres `~*`) matching
 * `search` as literal text anywhere in the description, or null for a blank
 * search.
 *
 * A regex rather than `ilike` because PostgREST rewrites every `*` in an
 * `ilike` pattern to `%`, escaped or not, so a search for "5*star" would also
 * match "5 good star".
 *
 * Only the regex metacharacters are escaped, all ASCII punctuation, where a
 * backslash always means "literal". Nothing else is touched: whether Postgres
 * reads backslash + some other character as an escape sequence depends on the
 * locale's character classes, so escaping, say, a Devanagari vowel sign could
 * raise "invalid escape" on one database and work on another. `%` and `_` are
 * plain text in a regex, and the `x` flag (where `#` and spaces matter) is
 * never set.
 */
export function descriptionPattern(search: string): string | null {
  const term = search.trim();
  if (term === '') return null;
  return term.replace(/[\\.^$*+?()[\]{}|]/g, '\\$&');
}
