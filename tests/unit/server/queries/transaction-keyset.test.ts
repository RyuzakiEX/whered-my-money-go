import { describe, expect, it } from 'vitest';

import {
  TRANSACTION_SORTS,
  decodeCursor,
  descriptionPattern,
  encodeCursor,
  keysetBound,
  keysetFilter,
} from '@/lib/server/queries/transaction-keyset';

/** M3-B06: the transaction list's keyset cursor and description search. */

const ID = '0b6f3a4e-8f1c-4c2a-9d3e-5a7b8c9d0e1f';
const raw = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString('base64url');

describe('encodeCursor / decodeCursor', () => {
  it('round-trips a date position and an amount position', () => {
    const date = { sort: 'date_desc', key: '2026-11-20', id: ID } as const;
    const amount = { sort: 'amount_asc', key: 123456, id: ID } as const;
    expect(decodeCursor(encodeCursor(date), 'date_desc')).toEqual(date);
    expect(decodeCursor(encodeCursor(amount), 'amount_asc')).toEqual(amount);
  });

  it('is opaque: base64url, no JSON or filter syntax visible', () => {
    const cursor = encodeCursor({
      sort: 'date_asc',
      key: '2026-11-20',
      id: ID,
    });
    expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  // A cursor from another ordering would start the page at a meaningless
  // position: the first page is the honest answer.
  it('refuses a cursor made for a different ordering', () => {
    const cursor = encodeCursor({
      sort: 'date_desc',
      key: '2026-11-20',
      id: ID,
    });
    for (const sort of TRANSACTION_SORTS.filter((s) => s !== 'date_desc')) {
      expect(decodeCursor(cursor, sort)).toBeNull();
    }
  });

  it('refuses garbage rather than throwing', () => {
    for (const cursor of ['', 'not base64 at all!', raw('a string'), raw({})]) {
      expect(decodeCursor(cursor, 'date_desc')).toBeNull();
    }
  });

  // The key and id are placed in a PostgREST filter string; anything but the
  // exact shape could smuggle in a filter of its own.
  it('refuses a crafted key or id that would add a filter', () => {
    const crafted = [
      ['date_desc', '2026-11-20,user_id.neq.x', ID],
      ['date_desc', '2026-11-20', `${ID},user_id.neq.x`],
      ['date_desc', 20261120, ID],
      // The right digits but no such day: Postgres would raise 22008.
      ['date_desc', '2026-02-30', ID],
      ['date_desc', '2026-13-45', ID],
      ['amount_desc', '100', ID],
      ['amount_desc', 1.5, ID],
      ['amount_desc', -5, ID],
      ['amount_desc', 0, ID],
      ['amount_desc', 2 ** 60, ID],
      ['nonsense', '2026-11-20', ID],
    ];
    for (const tuple of crafted) {
      const sort = tuple[0] === 'amount_desc' ? 'amount_desc' : 'date_desc';
      expect(decodeCursor(raw(tuple), sort), JSON.stringify(tuple)).toBeNull();
    }
  });
});

describe('keysetFilter', () => {
  it('selects rows strictly after the position, id breaking ties', () => {
    expect(keysetFilter({ sort: 'date_desc', key: '2026-11-20', id: ID })).toBe(
      `occurred_on.lt.2026-11-20,and(occurred_on.eq.2026-11-20,id.lt.${ID})`,
    );
    expect(keysetFilter({ sort: 'date_asc', key: '2026-11-20', id: ID })).toBe(
      `occurred_on.gt.2026-11-20,and(occurred_on.eq.2026-11-20,id.gt.${ID})`,
    );
    expect(keysetFilter({ sort: 'amount_desc', key: 500, id: ID })).toBe(
      `amount_minor.lt.500,and(amount_minor.eq.500,id.lt.${ID})`,
    );
    expect(keysetFilter({ sort: 'amount_asc', key: 500, id: ID })).toBe(
      `amount_minor.gt.500,and(amount_minor.eq.500,id.gt.${ID})`,
    );
  });
});

// The `or` alone cannot start an index scan; this inclusive bound can, so a
// deep page seeks to its position instead of reading every row before it.
describe('keysetBound', () => {
  it('bounds the sort column inclusively, in the direction of the ordering', () => {
    expect(
      keysetBound({ sort: 'date_desc', key: '2026-11-20', id: ID }),
    ).toEqual({ column: 'occurred_on', operator: 'lte', value: '2026-11-20' });
    expect(
      keysetBound({ sort: 'date_asc', key: '2026-11-20', id: ID }),
    ).toEqual({ column: 'occurred_on', operator: 'gte', value: '2026-11-20' });
    expect(keysetBound({ sort: 'amount_desc', key: 500, id: ID })).toEqual({
      column: 'amount_minor',
      operator: 'lte',
      value: '500',
    });
  });
});

describe('descriptionPattern', () => {
  it('is null for a blank search', () => {
    expect(descriptionPattern('')).toBeNull();
    expect(descriptionPattern('   ')).toBeNull();
  });

  it('trims, and leaves ordinary text as it is', () => {
    expect(descriptionPattern('  Jollibee 2  ')).toBe('Jollibee 2');
    expect(descriptionPattern('100% a_b ₱500 #1 - ok, "q"')).toBe(
      '100% a_b ₱500 #1 - ok, "q"',
    );
  });

  // Whether Postgres reads backslash + character as an escape depends on the
  // locale's ctype, so nothing outside the ASCII metacharacters is escaped:
  // a vowel sign or combining accent stays exactly as typed.
  it('never escapes letters, marks, or other non-ASCII text', () => {
    expect(descriptionPattern('किताब')).toBe('किताब');
    expect(descriptionPattern('cafe\u0301')).toBe('cafe\u0301');
    expect(descriptionPattern('Café')).toBe('Café');
  });

  it('escapes every regex metacharacter', () => {
    expect(descriptionPattern('5*star')).toBe('5\\*star');
    expect(descriptionPattern('(.+)?[x]|^$\\{2}')).toBe(
      '\\(\\.\\+\\)\\?\\[x\\]\\|\\^\\$\\\\\\{2\\}',
    );
  });
});
