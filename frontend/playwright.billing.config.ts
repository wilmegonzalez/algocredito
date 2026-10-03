import { defineConfig } from '@playwright/test';

/** Separate from real-provider E2E: real app/DB, loopback contract simulator. */
export default defineConfig({
  testDir: './e2e/billing', testMatch: /.*\.e2e\.ts/,
  workers: 1, fullyParallel: false, timeout: 45_000,
  expect: { timeout: 12_000 }, reporter: [['list']],
  // Do not persist card entry, sp_, DPoP or session material in traces/HAR.
  use: { trace: 'off', screenshot: 'off', video: 'off', ignoreHTTPSErrors: true },
  projects: [{ name: 'billing-loopback', use: { browserName: 'chromium', channel: 'chrome' } }]
});
