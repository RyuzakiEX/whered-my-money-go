import { randomUUID } from 'node:crypto';

import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type { TablesInsert } from '@/types/database';

/**
 * M3-B06: listTransactions against the local stack — every filter, keyset
 * pagination in each ordering, the description search's literal matching,
 * and isolation from another user's rows.
 */

const jar = new Map<string, string>();
vi.mock('next/headers', () => ({
  cookies: () =>
    Promise.resolve({
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      set: (name: string, value: string) => {
        if (value === '') jar.delete(name);
        else jar.set(name, value);
      },
    }),
}));

const { createAdminClient } = await import('@/lib/server/supabase/admin');
const { createServerSupabaseClient } =
  await import('@/lib/server/supabase/server');
const { listTransactions, TRANSACTION_SORTS } =
  await import('@/lib/server/queries/transactions');
type ListOptions = Parameters<typeof listTransactions>[0];

const admin = createAdminClient();
const password = `pw-${randomUUID()}`;
const users: string[] = [];

async function createUser() {
  const email = `m3-b06-${randomUUID()}@example.test`;
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (error) throw error;
  users.push(data.user.id);
  return { id: data.user.id, email };
}

async function signInAs(email: string) {
  jar.clear();
  const client = await createServerSupabaseClient();
  const { error } = await client.auth.signInWithPassword({ email, password });
  if (error) throw error;
}

async function account(userId: string, name: string) {
  const { data, error } = await admin
    .from('accounts')
    .insert({ user_id: userId, name, type: 'cash', currency: 'PHP' })
    .select('id')
    .single();
  if (error) throw error;
  return data.id;
}

/** The id of one of the user's seeded spec §7 default categories. */
async function category(
  userId: string,
  name: string,
  type: 'income' | 'expense',
) {
  const { data, error } = await admin
    .from('categories')
    .select('id')
    .eq('user_id', userId)
    .eq('name', name)
    .eq('type', type)
    .single();
  if (error) throw error;
  return data.id;
}

interface Seeded {
  id: string;
  description: string;
  amount_minor: number;
  occurred_on: string;
}

async function seed(
  rows: Omit<TablesInsert<'transactions'>, 'currency'>[],
): Promise<Seeded[]> {
  const { data, error } = await admin
    .from('transactions')
    .insert(
      // Every row names every column: in a bulk insert PostgREST sends null,
      // not the default, for a column some rows omit.
      rows.map((r) => ({
        currency: 'PHP',
        category_id: null,
        description: null,
        transfer_group_id: null,
        transfer_direction: null,
        ...r,
      })),
    )
    .select('id, description, amount_minor, occurred_on');
  if (error) throw error;
  return data.map((r) => ({ ...r, description: r.description ?? '' }));
}

/** Counts PostgREST round trips made while `run` executes. */
async function restCalls(run: () => Promise<unknown>): Promise<number> {
  const real = globalThis.fetch;
  let calls = 0;
  const spy = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation((input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.includes('/rest/v1/')) calls++;
      return real(input, init);
    });
  try {
    await run();
  } finally {
    spy.mockRestore();
  }
  return calls;
}

/** Descriptions of one page, in order. */
async function descriptions(options: ListOptions = {}) {
  const page = await listTransactions({ limit: 100, ...options });
  return page.items.map((t) => t.description);
}

/** Every page in turn, following nextCursor until it is null. */
async function allPages(options: ListOptions) {
  const pages: string[][] = [];
  let cursor: string | null = null;
  do {
    const page = await listTransactions({ ...options, cursor });
    pages.push(page.items.map((t) => t.id));
    cursor = page.nextCursor;
    if (pages.length > 20) throw new Error('pagination did not terminate');
  } while (cursor !== null);
  return pages;
}

let owner: { id: string; email: string };
let other: { id: string; email: string };
let wallet: string;
let bank: string;
let otherWallet: string;
let food: string;
let rows: Seeded[];
let otherRow: Seeded;

beforeAll(async () => {
  owner = await createUser();
  other = await createUser();
  wallet = await account(owner.id, 'Wallet');
  bank = await account(owner.id, 'Bank');
  otherWallet = await account(other.id, 'Not yours');
  food = await category(owner.id, 'Food', 'expense');
  const transport = await category(owner.id, 'Transportation', 'expense');
  const salary = await category(owner.id, 'Salary', 'income');
  const group = randomUUID();
  const u = owner.id;

  // Dates repeat (11-03, 11-05, 11-10, 10-15) and amounts repeat (25,000;
  // 100,000), so every ordering has ties for the id to break.
  rows = await seed([
    {
      user_id: u,
      account_id: wallet,
      type: 'expense',
      category_id: food,
      amount_minor: 25_000,
      occurred_on: '2026-11-03',
      description: 'Jollibee lunch',
    },
    {
      user_id: u,
      account_id: wallet,
      type: 'expense',
      category_id: transport,
      amount_minor: 18_000,
      occurred_on: '2026-11-03',
      description: 'Grab ride',
    },
    {
      user_id: u,
      account_id: bank,
      type: 'income',
      category_id: salary,
      amount_minor: 5_000_000,
      occurred_on: '2026-11-01',
      description: 'November salary',
    },
    {
      user_id: u,
      account_id: bank,
      type: 'expense',
      amount_minor: 25_000,
      occurred_on: '2026-11-10',
      description: '100% cotton shirt',
    },
    {
      user_id: u,
      account_id: wallet,
      type: 'expense',
      amount_minor: 9_900,
      occurred_on: '2026-11-10',
      description: '1000 cotton buds',
    },
    {
      user_id: u,
      account_id: bank,
      type: 'expense',
      amount_minor: 300_000,
      occurred_on: '2026-10-15',
      description: '5*star hotel',
    },
    {
      user_id: u,
      account_id: wallet,
      type: 'expense',
      amount_minor: 4_500,
      occurred_on: '2026-10-15',
      description: '5 good star',
    },
    {
      user_id: u,
      account_id: wallet,
      type: 'transfer',
      amount_minor: 100_000,
      occurred_on: '2026-11-05',
      description: 'To savings (out)',
      transfer_group_id: group,
      transfer_direction: 'out',
    },
    {
      user_id: u,
      account_id: bank,
      type: 'transfer',
      amount_minor: 100_000,
      occurred_on: '2026-11-05',
      description: 'To savings (in)',
      transfer_group_id: group,
      transfer_direction: 'in',
    },
    // Scheduled, not actual: still listed (the page shows it above today).
    {
      user_id: u,
      account_id: bank,
      type: 'expense',
      amount_minor: 1_500_000,
      occurred_on: '2999-01-01',
      description: 'Rent (scheduled)',
    },
  ]);
  // Another user's row, matching A's filters on everything but ownership.
  const otherRows = await seed([
    {
      user_id: other.id,
      account_id: otherWallet,
      type: 'expense',
      amount_minor: 25_000,
      occurred_on: '2026-11-03',
      description: 'Jollibee lunch',
    },
  ]);
  otherRow = otherRows[0]!;
});

afterEach(() => {
  jar.clear();
});

afterAll(async () => {
  for (const id of users) {
    const { error } = await admin.auth.admin.deleteUser(id);
    if (error) throw error;
  }
});

const byDescription = (...names: string[]) => [...names].sort();

describe('listTransactions: filters', () => {
  it("with no filter, lists all of the user's rows, scheduled ones included", async () => {
    await signInAs(owner.email);
    const page = await listTransactions();
    expect(page.items).toHaveLength(10);
    expect(page.nextCursor).toBeNull();
    expect(page.items[0]?.description).toBe('Rent (scheduled)');
  });

  it('by account', async () => {
    await signInAs(owner.email);
    expect((await descriptions({ accountId: wallet })).sort()).toEqual(
      byDescription(
        'Jollibee lunch',
        'Grab ride',
        '1000 cotton buds',
        '5 good star',
        'To savings (out)',
      ),
    );
  });

  it('by category, carrying the category chip and account name', async () => {
    await signInAs(owner.email);
    const page = await listTransactions({ categoryId: food });
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({
      description: 'Jollibee lunch',
      type: 'expense',
      categoryId: food,
      account: { id: wallet, name: 'Wallet' },
      category: { id: food, name: 'Food' },
    });
    expect(page.items[0]?.category?.color).toMatch(/^#[0-9A-Fa-f]{6}$/);
  });

  it('by type, transfer legs keeping their direction', async () => {
    await signInAs(owner.email);
    expect(await descriptions({ type: 'income' })).toEqual(['November salary']);
    const legs = await listTransactions({ type: 'transfer' });
    expect(
      legs.items.map((t) => [t.accountId, t.transferDirection]).sort(),
    ).toEqual(
      [
        [bank, 'in'],
        [wallet, 'out'],
      ].sort(),
    );
  });

  it('by date range, both ends inclusive, either end open', async () => {
    await signInAs(owner.email);
    expect(
      (await descriptions({ from: '2026-11-01', to: '2026-11-05' })).sort(),
    ).toEqual(
      byDescription(
        'Jollibee lunch',
        'Grab ride',
        'November salary',
        'To savings (out)',
        'To savings (in)',
      ),
    );
    expect((await descriptions({ from: '2026-11-10' })).sort()).toEqual(
      byDescription(
        '100% cotton shirt',
        '1000 cotton buds',
        'Rent (scheduled)',
      ),
    );
    expect((await descriptions({ to: '2026-10-15' })).sort()).toEqual(
      byDescription('5*star hotel', '5 good star'),
    );
  });

  it('by description, case-insensitively, anywhere in the text', async () => {
    await signInAs(owner.email);
    expect((await descriptions({ search: 'COTTON' })).sort()).toEqual(
      byDescription('100% cotton shirt', '1000 cotton buds'),
    );
    expect(await descriptions({ search: '  salary ' })).toEqual([
      'November salary',
    ]);
  });

  // `%` is a LIKE wildcard: unescaped, "100%" would also match "1000 cotton".
  it('searches a % literally', async () => {
    await signInAs(owner.email);
    expect(await descriptions({ search: '100%' })).toEqual([
      '100% cotton shirt',
    ]);
  });

  // PostgREST turns every `*` in an ilike pattern into `%`, escaped or not;
  // the regex search keeps it literal.
  it('searches a * literally', async () => {
    await signInAs(owner.email);
    expect(await descriptions({ search: '5*star' })).toEqual(['5*star hotel']);
  });

  // Postgres must accept every pattern the escaping produces: these used to
  // be candidates for "invalid escape" (marks) or regex syntax errors.
  it('a search in any script, or full of regex syntax, never throws', async () => {
    await signInAs(owner.email);
    for (const search of ['किताब', 'cafe\u0301', '(.+)?[x]|^$\\{2}', '***=']) {
      expect(await descriptions({ search }), search).toEqual([]);
    }
  });

  it('two filters in combination', async () => {
    await signInAs(owner.email);
    expect(
      (await descriptions({ type: 'expense', accountId: wallet })).sort(),
    ).toEqual(
      byDescription(
        'Jollibee lunch',
        'Grab ride',
        '1000 cotton buds',
        '5 good star',
      ),
    );
    expect(
      await descriptions({
        search: 'cotton',
        from: '2026-11-10',
        accountId: bank,
      }),
    ).toEqual(['100% cotton shirt']);
  });

  it('an empty result is an empty page with no cursor', async () => {
    await signInAs(owner.email);
    expect(await listTransactions({ search: 'no such thing' })).toEqual({
      items: [],
      nextCursor: null,
    });
  });

  it('is one round trip, account and category included', async () => {
    await signInAs(owner.email);
    expect(await restCalls(() => listTransactions())).toBe(1);
  });
});

describe('listTransactions: isolation', () => {
  it("never returns another user's transactions, even matching every filter", async () => {
    await signInAs(owner.email);
    const ids = (
      await listTransactions({ search: 'Jollibee', limit: 100 })
    ).items.map((t) => t.id);
    expect(ids).not.toContain(otherRow.id);
    expect(ids).toHaveLength(1);
  });

  it("reads another user's account as empty, not as an error", async () => {
    await signInAs(owner.email);
    expect(await listTransactions({ accountId: otherWallet })).toEqual({
      items: [],
      nextCursor: null,
    });
  });

  it('the other user sees only their own row', async () => {
    await signInAs(other.email);
    expect((await listTransactions()).items.map((t) => t.id)).toEqual([
      otherRow.id,
    ]);
  });

  it('signed out, the list is empty', async () => {
    jar.clear();
    expect(await listTransactions()).toEqual({ items: [], nextCursor: null });
  });

  it('a malformed account or category id names nothing', async () => {
    await signInAs(owner.email);
    expect((await listTransactions({ accountId: 'not-a-uuid' })).items).toEqual(
      [],
    );
    expect(
      (await listTransactions({ categoryId: 'not-a-uuid' })).items,
    ).toEqual([]);
  });
});

describe('listTransactions: keyset pagination', () => {
  /** The expected order, computed independently of the query. */
  function expectedOrder(sort: (typeof TRANSACTION_SORTS)[number]) {
    const ascending = sort.endsWith('_asc');
    const key = (r: Seeded) =>
      sort.startsWith('date') ? r.occurred_on : r.amount_minor;
    return [...rows]
      .sort((a, b) => {
        const ka = key(a);
        const kb = key(b);
        const byKey = ka < kb ? -1 : ka > kb ? 1 : 0;
        const cmp =
          byKey !== 0 ? byKey : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
        return ascending ? cmp : -cmp;
      })
      .map((r) => r.id);
  }

  for (const sort of TRANSACTION_SORTS) {
    it(`${sort}: pages of 3 cover every row once, in order, the last with no cursor`, async () => {
      await signInAs(owner.email);
      const pages = await allPages({ sort, limit: 3 });
      expect(pages.map((p) => p.length)).toEqual([3, 3, 3, 1]);
      const flat = pages.flat();
      expect(new Set(flat).size).toBe(flat.length);
      expect(flat).toEqual(expectedOrder(sort));
    });
  }

  it('a page that ends exactly at the last row has no cursor, so no empty page follows', async () => {
    await signInAs(owner.email);
    expect((await allPages({ limit: 5 })).map((p) => p.length)).toEqual([5, 5]);
    expect((await allPages({ limit: 10 })).map((p) => p.length)).toEqual([10]);
  });

  it('pages under a filter page within the filter', async () => {
    await signInAs(owner.email);
    const pages = await allPages({ accountId: wallet, limit: 2 });
    expect(pages.map((p) => p.length)).toEqual([2, 2, 1]);
  });

  it('a cursor naming an impossible date restarts from the first page, not a 500', async () => {
    await signInAs(owner.email);
    const id = rows[0]!.id;
    const cursor = Buffer.from(
      JSON.stringify(['date_desc', '2026-02-30', id]),
    ).toString('base64url');
    const first = await listTransactions({ limit: 3 });
    const page = await listTransactions({ limit: 3, cursor });
    expect(page.items.map((t) => t.id)).toEqual(first.items.map((t) => t.id));
  });

  it('an unusable cursor restarts from the first page', async () => {
    await signInAs(owner.email);
    const first = await listTransactions({ limit: 3 });
    expect(first.nextCursor).not.toBeNull();
    const fromGarbage = await listTransactions({ limit: 3, cursor: 'garbage' });
    expect(fromGarbage.items.map((t) => t.id)).toEqual(
      first.items.map((t) => t.id),
    );
    // A date cursor handed to an amount ordering is not a position in it.
    const crossed = await listTransactions({
      limit: 3,
      sort: 'amount_desc',
      cursor: first.nextCursor,
    });
    const amountFirst = await listTransactions({
      limit: 3,
      sort: 'amount_desc',
    });
    expect(crossed.items.map((t) => t.id)).toEqual(
      amountFirst.items.map((t) => t.id),
    );
  });
});

describe('listTransactions: invalid options', () => {
  it('throws on an option the filter bar should have validated', async () => {
    await signInAs(owner.email);
    await expect(listTransactions({ from: '2026-13-40' })).rejects.toThrow();
    await expect(listTransactions({ limit: 0 })).rejects.toThrow();
    await expect(listTransactions({ limit: 101 })).rejects.toThrow();
    await expect(
      listTransactions({ type: 'nonsense' as 'income' }),
    ).rejects.toThrow();
  });
});
