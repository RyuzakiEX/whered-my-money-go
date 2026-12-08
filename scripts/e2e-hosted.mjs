// Runs E2E against a hosted Supabase project (M9-B09):
//   npm run test:e2e:preview      local production build on the preview project
//   npm run test:e2e:production   the deployed site on the production project
//
// Credentials come from .env.hosted.local (docs/ops/testing-strategy.md
// #hosted-e2e). The service-role key is read for preview only, and only by
// the demo seed that runs before the demo specs; no test reads it.

import { spawnSync } from 'node:child_process';

import { hostedTarget, loadHostedEnv } from './hosted/targets.mjs';

loadHostedEnv();
const name = process.argv[2];
let target;
try {
  target = hostedTarget(name, { needService: name === 'preview' });
} catch (error) {
  console.error(`\n  ${error.message}\n`);
  process.exit(1);
}
if ((process.env.SMOKE_PASSWORD ?? '') === '') {
  console.error('\n  Set SMOKE_PASSWORD (see .env.hosted.local).\n');
  process.exit(1);
}

const env = {
  ...process.env,
  E2E_TARGET: target.name,
  // Existing variables win over .env.local, for Next and for the tests.
  NEXT_PUBLIC_SUPABASE_URL: target.url,
  NEXT_PUBLIC_SUPABASE_ANON_KEY: target.anonKey,
  NEXT_PUBLIC_SITE_URL: target.siteUrl,
  ...(target.name === 'preview'
    ? { SUPABASE_SERVICE_ROLE_KEY: target.serviceKey }
    : {}),
};

function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit', env });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

if (target.name === 'preview') {
  // NEXT_PUBLIC_* are inlined at build time: build for this project.
  // This replaces any local production build in .next.
  run('npx', ['next', 'build']);
}
run('npx', [
  'playwright',
  'test',
  '--config=playwright.hosted.config.ts',
  ...process.argv.slice(3),
]);
