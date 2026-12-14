import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { budgetPeriodOf, shiftPeriod } from '@/lib/core/budgets/period';
import { endOfMonth } from '@/lib/core/dates/calendar-date';
import { todayIn } from '@/lib/utils/today';

/**
 * M6-B06: listGoals against the local stack — each goal's saved amount
 * derived in SQL, its projection from lib/core matching a hand-computed
 * expectation, a constant number of round trips however many goals and
 * contributions, and nothing of a second user's.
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
const { listGoals } = await import('@/lib/server/queries/goals');

const admin = createAdminClient();
const password = `pw-${randomUUID()}`;
const users: string[] = [];

async function createUser() {
  const email = `m6-b06q-${randomUUID()}@example.test`;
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

async function goal(
  userId: string,
  name: string,
  targetAmountMinor: number,
  extra: { target_date?: string; display_order?: number } = {},
) {
  const { data, error } = await admin
    .from('goals')
    .insert({
      user_id: userId,
      name,
      target_amount_minor: targetAmountMinor,
      currency: 'PHP',
      ...extra,
    })
    .select('id')
    .single();
  if (error) throw error;
  return data.id;
}

async function contribute(
  userId: string,
  goalId: string,
  rows: readonly (readonly [occurredOn: string, amountMinor: number])[],
) {
  const { error } = await admin.from('goal_contributions').insert(
    rows.map(([occurredOn, amountMinor]) => ({
      user_id: userId,
      goal_id: goalId,
      amount_minor: amountMinor,
      currency: 'PHP',
      occurred_on: occurredOn,
    })),
  );
  if (error) throw error;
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

// Relative to the profile's today (Asia/Manila, the default), so the
// expectations hold on any day the suite runs.
const today = todayIn('Asia/Manila');
const thisMonth = budgetPeriodOf(today).periodStart;
const monthsAgo = (n: number, day = '10') =>
  `${shiftPeriod(thisMonth, -n).slice(0, 8)}${day}`;
const monthKey = (n: number) => shiftPeriod(thisMonth, -n).slice(0, 7);

let owner: { id: string; email: string };
let other: { id: string; email: string };
let japan: string;
let fund: string;
let laptop: string;

beforeAll(async () => {
  owner = await createUser();
  other = await createUser();

  // ₱6,000 in each of the last three completed months, plus ₱24,000 five
  // months ago (outside the window): ₱42,000 of ₱120,000.
  japan = await goal(owner.id, 'Japan Trip', 12_000_000, { display_order: 1 });
  await contribute(owner.id, japan, [
    [monthsAgo(5), 2_400_000],
    [monthsAgo(3), 600_000],
    [monthsAgo(2), 600_000],
    [monthsAgo(1), 600_000],
  ]);
  // Nothing saved yet: "at this rate, never".
  fund = await goal(owner.id, 'Emergency Fund', 10_000_000, {
    display_order: 0,
  });
  // Reached: the trigger marks it achieved.
  laptop = await goal(owner.id, 'Laptop', 500_000, { display_order: 2 });
  await contribute(owner.id, laptop, [[monthsAgo(1), 500_000]]);

  const theirs = await goal(other.id, 'Their goal', 1_000);
  await contribute(other.id, theirs, [[monthsAgo(1), 999]]);
});

afterAll(async () => {
  // Throws: a user that cannot be deleted is a bug (one hid here once).
  for (const id of users) {
    const { error } = await admin.auth.admin.deleteUser(id);
    if (error) throw error;
  }
});

describe('listGoals', () => {
  it('is null without a session', async () => {
    jar.clear();
    expect(await listGoals()).toBeNull();
  });

  it('lists only the user’s goals, by display order', async () => {
    await signInAs(owner.email);
    const view = await listGoals();
    expect(view?.today).toBe(today);
    expect(view?.currency).toBe('PHP');
    expect(view?.items.map((i) => i.goal.name)).toEqual([
      'Emergency Fund',
      'Japan Trip',
      'Laptop',
    ]);
  });

  it('derives the saved amount and projects from the trailing window', async () => {
    await signInAs(owner.email);
    const item = (await listGoals())?.items.find((i) => i.goal.id === japan);
    expect(item?.goal.currentAmountMinor).toBe(4_200_000);
    expect(item?.contributionCount).toBe(4);
    expect(item?.projection).toMatchObject({
      remainingMinor: 7_800_000,
      progressBps: 3_500,
      observedMonthlyRateMinor: 600_000,
      trailingWindow: {
        periods: [monthKey(3), monthKey(2), monthKey(1)],
        contributedMinor: 1_800_000,
        periodsCounted: 3,
      },
      projectedCompletion: {
        kind: 'projected',
        monthsNeeded: 13,
        date: endOfMonth(shiftPeriod(thisMonth, 13)),
      },
      confidence: 'high',
    });
  });

  it('a goal with nothing saved is "at this rate, never"', async () => {
    await signInAs(owner.email);
    const item = (await listGoals())?.items.find((i) => i.goal.id === fund);
    expect(item?.goal.currentAmountMinor).toBe(0);
    expect(item?.contributionCount).toBe(0);
    expect(item?.projection.projectedCompletion).toEqual({
      kind: 'never_at_this_rate',
      date: null,
    });
  });

  it('a funded goal is achieved, with its stamp', async () => {
    await signInAs(owner.email);
    const item = (await listGoals())?.items.find((i) => i.goal.id === laptop);
    expect(item?.goal.status).toBe('achieved');
    expect(item?.goal.achievedAt).not.toBeNull();
    expect(item?.projection.projectedCompletion.kind).toBe('already_reached');
  });

  it('shows the other user only their own goal', async () => {
    await signInAs(other.email);
    const view = await listGoals();
    expect(view?.items.map((i) => i.goal.name)).toEqual(['Their goal']);
    expect(view?.items[0]?.goal.currentAmountMinor).toBe(999);
  });

  it('makes the same number of round trips with 1 goal or 12', async () => {
    const small = await createUser();
    const big = await createUser();
    await goal(small.id, 'Only', 1_000);
    for (let i = 0; i < 12; i += 1) {
      const id = await goal(big.id, `Goal ${String(i)}`, 1_000_000);
      await contribute(big.id, id, [
        [monthsAgo(1), 100 + i],
        [monthsAgo(2), 200 + i],
        [monthsAgo(4), 300 + i],
      ]);
    }

    await signInAs(small.email);
    const few = await restCalls(() => listGoals());
    await signInAs(big.email);
    const many = await restCalls(() => listGoals());
    expect(many).toBe(few);
    // profile + goals + goal_progress + the window's contributions.
    expect(few).toBeLessThanOrEqual(4);
  });
});
