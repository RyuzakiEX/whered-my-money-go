// A light check that a hosted project is up and answering (M9-B10):
//   npm run ping:hosted -- preview|production
//
// Signs in as the smoke account (M9-B09) with the anon key and reads its
// account through RLS: real Auth and database activity, which is what keeps
// a free-tier project from pausing, without building the app. Exits non-zero
// on any failure, so a scheduled run that cannot reach the project fails.

import { createClient } from '@supabase/supabase-js';

import { SMOKE_ACCOUNT, SMOKE_EMAIL } from '../seed-smoke/data.mjs';

import { hostedTarget, loadHostedEnv } from './targets.mjs';

function fail(message) {
  console.error(`\n  ping failed: ${message}\n`);
  process.exit(1);
}

loadHostedEnv();
let target;
try {
  target = hostedTarget(process.argv[2]);
} catch (error) {
  fail(error.message);
}
const password = process.env.SMOKE_PASSWORD ?? '';
if (password === '') fail('SMOKE_PASSWORD is not set.');

const client = createClient(target.url, target.anonKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const signIn = await client.auth.signInWithPassword({
  email: SMOKE_EMAIL,
  password,
});
if (signIn.error) fail(`sign-in: ${signIn.error.message}`);

const { data, error } = await client.from('accounts').select('name');
if (error) fail(`read: ${error.message}`);
if (!data.some((row) => row.name === SMOKE_ACCOUNT.name)) {
  fail(`the smoke account's "${SMOKE_ACCOUNT.name}" is missing; reseed it.`);
}
await client.auth.signOut();
console.log(
  `${target.name} is up: signed in and read ${String(data.length)} account(s).`,
);
