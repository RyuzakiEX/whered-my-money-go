import { execFileSync } from 'node:child_process';

import { test as setup } from '@playwright/test';

import { DEMO_ANCHOR } from './demo';

/**
 * Seeds the M4-B04 demo user once, before the `demo` project (M4-B05). The
 * anchor is today in Asia/Manila — the demo user's timezone — so the app's
 * "this month" is the generator's, and the specs compute the expected
 * figures from the same anchor.
 */
setup('seed the demo user', () => {
  setup.setTimeout(120_000);
  execFileSync(
    process.execPath,
    ['scripts/seed-demo/run.mjs', `--anchor=${DEMO_ANCHOR}`],
    { stdio: 'inherit' },
  );
});
