import { defineConfig } from '@playwright/test';

const browser = process.env['BILLING_E2E_BROWSER'] ?? 'chromium';
if (!['chromium','webkit','firefox'].includes(browser)) throw new Error('Unsupported local billing test browser.');
const mobile = process.env['BILLING_E2E_MOBILE'] === '1';
if (mobile && browser === 'firefox') throw new Error('Use Chromium or WebKit for mobile emulation.');

/** Separate from real-provider E2E: real app/DB, loopback contract simulator. */
export default defineConfig({
  testDir: './e2e/billing', testMatch: process.env['BILLING_E2E_TERMINAL_RECOVERY']==='1' ? 'billing-terminal-recovery.e2e.ts'
    : process.env['BILLING_E2E_UPDATED_CONTRACT']==='1' ? 'billing-updated.e2e.ts' : 'billing.e2e.ts',
  workers: 1, fullyParallel: false, timeout: 45_000,
  expect: { timeout: 12_000 }, reporter: [['list']],
  // Do not persist card entry, sp_, DPoP or session material in traces/HAR.
  use: { trace: 'off', screenshot: 'off', video: 'off', ignoreHTTPSErrors: true },
  projects: [{ name: 'billing-loopback', use: {
    browserName: browser as 'chromium' | 'webkit' | 'firefox',
    ...(browser === 'chromium' ? {channel:'chrome'} : {}),
    ...(mobile ? {viewport:{width:390,height:844},screen:{width:390,height:844},hasTouch:true,isMobile:true} : {})
  } }]
});
