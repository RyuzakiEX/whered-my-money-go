// E2E against a hosted Supabase project (M9-B09). Run it through
// `npm run test:e2e:preview` or `npm run test:e2e:production`
// (scripts/e2e-hosted.mjs), which sets E2E_TARGET and the credentials.
//
// The local suite's per-test sign-ups never run here: on production they
// would write real accounts, and hosted Auth rate-limits sign-ups. Preview
// runs the demo-seed specs and the live smoke spec; production runs only the
// smoke spec, signed in as its one fixed account.

import { defineConfig, devices } from '@playwright/test';

import { SITE_URLS, type HostedName } from './scripts/hosted/targets.mjs';

const target = process.env['E2E_TARGET'] as HostedName | undefined;
if (target !== 'preview' && target !== 'production') {
  throw new Error(
    'Run hosted E2E through npm run test:e2e:preview or test:e2e:production.',
  );
}

const SMOKE = /live-smoke\.spec\.ts$/;
const DEMO_SPECS = /(dashboard-metrics|spending-breakdown)\.spec\.ts$/;
const browser = { ...devices['Desktop Chrome'] };

export default defineConfig({
  testDir: 'tests/e2e',
  // Hosted round trips are slower, and one worker keeps the load gentle.
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: process.env['CI']
    ? [['list'], ['github']]
    : [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: SITE_URLS[target],
    // No traces or screenshots in CI: the repository is public, so its
    // artifacts are too, and a trace records the typed password (M9-B10).
    trace: process.env['CI'] ? 'off' : 'retain-on-failure',
    screenshot: process.env['CI'] ? 'off' : 'only-on-failure',
  },
  projects:
    target === 'preview'
      ? [
          { name: 'smoke', use: browser, testMatch: SMOKE },
          { name: 'demo-seed', testMatch: /demo\.setup\.ts$/ },
          {
            name: 'demo',
            use: browser,
            testMatch: DEMO_SPECS,
            dependencies: ['demo-seed'],
          },
        ]
      : [{ name: 'smoke', use: browser, testMatch: SMOKE }],
  // Preview deployments sit behind Vercel's team login, so preview runs a
  // local production build pointed at the preview project (built by
  // scripts/e2e-hosted.mjs). Production tests the deployed site itself.
  ...(target === 'preview'
    ? {
        webServer: {
          command: 'npm run start',
          url: SITE_URLS.preview,
          reuseExistingServer: false,
          timeout: 120_000,
        },
      }
    : {}),
});
