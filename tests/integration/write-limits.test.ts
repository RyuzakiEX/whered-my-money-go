import { randomUUID } from 'node:crypto';

import { createClient } from '@supabase/supabase-js';
import { afterAll, expect, it } from 'vitest';

import { createAdminClient } from '@/lib/server/supabase/admin';

/**
 * The row limit under parallel requests (20261227090000). pgTAP runs in one
 * transaction, so it cannot show this: an uncommitted insert is invisible to
 * the others, and without the lock every one of these would pass.
 */

const admin = createAdminClient();
let userId = '';
afterAll(async () => {
  if (userId) await admin.auth.admin.deleteUser(userId);
});

it('parallel bulk inserts cannot pass the limit together', async () => {
  const client = createClient(
    process.env['NEXT_PUBLIC_SUPABASE_URL'] ?? '',
    process.env['NEXT_PUBLIC_SUPABASE_ANON_KEY'] ?? '',
    { auth: { persistSession: false } },
  );
  const { data } = await client.auth.signUp({
    email: `limits-${randomUUID()}@example.test`,
    password: `Pw-${randomUUID()}`,
  });
  userId = data.user?.id ?? '';
  const results = await Promise.all(
    // 150 each against 200 accounts: exactly one can fit.
    Array.from({ length: 8 }, () =>
      client.from('accounts').insert(
        Array.from({ length: 150 }, () => ({
          user_id: userId,
          name: randomUUID(),
          type: 'cash',
          currency: 'PHP',
        })),
      ),
    ),
  );
  const codes = results.map((r) => r.error?.code ?? 'ok').sort();
  expect(codes).toEqual([...Array<string>(7).fill('53400'), 'ok']);
});
