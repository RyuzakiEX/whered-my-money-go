import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A contribution whose answer never arrived may be saved. Saying "nothing
 * was saved" invites adding it twice, which counts the money twice. The other
 * paths run against the real database in tests/integration.
 */

const GOAL = '0b6f3a4e-8f1c-4c2a-9d3e-5a7b8c9d0e1f';
const FROM = '1c7a4b5f-9a2d-4d3b-8e4f-6b8c9d0e1f2a';
const TO = '2d8b5c6a-0b3e-4e4c-9f5a-7c9d0e1f2a3b';
const LOST = { data: null, status: 0, error: { code: '', message: 'fetch' } };
const REFUSED = {
  data: null,
  status: 500,
  error: { code: '57014', message: 'timeout' },
};

/** What the write answers; reads answer from the two rows below. */
let write: unknown = LOST;
const goal = {
  id: GOAL,
  currency: 'PHP',
  account_id: null,
  status: 'active',
};
const accounts = [FROM, TO].map((id) => ({
  id,
  currency: 'PHP',
  archived_at: null,
}));

function query(table: string): unknown {
  let answer: unknown =
    table === 'accounts'
      ? { data: accounts, error: null }
      : { data: goal, error: null };
  const chain: Record<string, unknown> = {};
  for (const method of ['select', 'eq', 'in']) chain[method] = () => chain;
  chain['insert'] = () => {
    answer = write;
    return chain;
  };
  for (const end of ['single', 'maybeSingle']) {
    chain[end] = () => Promise.resolve(answer);
  }
  chain['then'] = (resolve: (value: unknown) => unknown) =>
    Promise.resolve(answer).then(resolve);
  return chain;
}

vi.mock('@/lib/server/supabase/server', () => ({
  createServerSupabaseClient: () =>
    Promise.resolve({
      auth: {
        getClaims: () =>
          Promise.resolve({ data: { claims: { sub: 'user-1' } }, error: null }),
      },
      from: query,
      rpc: () => Promise.resolve(write),
    }),
}));
const updateTag = vi.fn();
vi.mock('next/cache', () => ({ updateTag }));

const { addContribution } = await import('@/lib/server/actions/goals');

const logOnly = { goalId: GOAL, amount: '500', occurredOn: '2026-11-20' };
const cases = [
  ['log only', logOnly],
  ['with a transfer', { ...logOnly, accountId: FROM, toAccountId: TO }],
] as const;

beforeEach(() => {
  updateTag.mockClear();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
});

describe('a contribution whose answer was lost', () => {
  it.each(cases)('is reported as unconfirmed: %s', async (_, input) => {
    write = LOST;
    expect(await addContribution(input)).toEqual({
      ok: false,
      error: { kind: 'unconfirmed' },
    });
    // It may be saved, so the goal's figures are stale.
    expect(updateTag).toHaveBeenCalled();
  });

  it.each(cases)('a refusal still says it failed: %s', async (_, input) => {
    write = REFUSED;
    expect(await addContribution(input)).toMatchObject({
      ok: false,
      error: { kind: 'unexpected' },
    });
    expect(updateTag).not.toHaveBeenCalled();
  });
});
