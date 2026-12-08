// Seeds the live smoke account (M9-B09):
//   npm run db:seed:smoke -- --target=preview|production
//
// One fixed user with one account and two past transactions — a small,
// known dataset the smoke spec checks on every run without creating users.
// Unlike the demo seed this may write to production: it only ever deletes
// and recreates its own user (SMOKE_EMAIL), and the target must be named.
// Idempotent: a re-run converges on exactly this dataset.

import { createClient } from '@supabase/supabase-js';

import { hostedTarget, loadHostedEnv } from '../hosted/targets.mjs';

import {
  SMOKE_ACCOUNT,
  SMOKE_BALANCE_MINOR,
  SMOKE_EMAIL,
  SMOKE_TRANSACTIONS,
} from './data.mjs';

function fail(message) {
  console.error(`\n  ${message}\n`);
  process.exit(1);
}

loadHostedEnv();
const arg = process.argv.find((a) => a.startsWith('--target='));
if (!arg) fail('Name the target: --target=preview or --target=production.');
let target;
try {
  target = hostedTarget(arg.slice('--target='.length), { needService: true });
} catch (error) {
  fail(error.message);
}
const password = process.env.SMOKE_PASSWORD ?? '';
if (password.length < 12) fail('Set SMOKE_PASSWORD (12+ characters).');

const opening = SMOKE_ACCOUNT.openingBalanceMinor;
const net = SMOKE_TRANSACTIONS.reduce(
  (sum, t) => sum + (t.type === 'income' ? t.amountMinor : -t.amountMinor),
  0,
);
if (opening + net !== SMOKE_BALANCE_MINOR) {
  fail('data.mjs disagrees with itself: SMOKE_BALANCE_MINOR is wrong.');
}

const admin = createClient(target.url, target.serviceKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

async function must(promise, what) {
  const { data, error } = await promise;
  if (error) fail(`${what}: ${error.message}`);
  return data;
}

// Only this one user is ever touched.
const { users } = await must(
  admin.auth.admin.listUsers({ perPage: 1000 }),
  'list users',
);
const previous = users.find((u) => u.email === SMOKE_EMAIL);
if (previous) {
  await must(admin.auth.admin.deleteUser(previous.id), 'delete smoke user');
}
const created = await must(
  admin.auth.admin.createUser({
    email: SMOKE_EMAIL,
    password,
    email_confirm: true,
  }),
  'create smoke user',
);
const userId = created.user.id;
await must(
  admin
    .from('profiles')
    .update({
      display_name: 'Smoke Test',
      timezone: 'Asia/Manila',
      currency: 'PHP',
      onboarding_completed_at: new Date().toISOString(),
    })
    .eq('id', userId),
  'update profile',
);
const account = await must(
  admin
    .from('accounts')
    .insert({
      user_id: userId,
      name: SMOKE_ACCOUNT.name,
      type: SMOKE_ACCOUNT.type,
      opening_balance_minor: opening,
      currency: 'PHP',
    })
    .select('id')
    .single(),
  'insert account',
);
await must(
  admin.from('transactions').insert(
    SMOKE_TRANSACTIONS.map((t) => ({
      user_id: userId,
      account_id: account.id,
      type: t.type,
      amount_minor: t.amountMinor,
      currency: 'PHP',
      occurred_on: t.occurredOn,
      description: t.description,
    })),
  ),
  'insert transactions',
);
console.log(`Seeded ${SMOKE_EMAIL} on ${target.name}.`);
