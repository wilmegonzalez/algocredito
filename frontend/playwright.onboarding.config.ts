import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './e2e/onboarding', testMatch: '**/*.e2e.ts', workers: 1, fullyParallel: false, timeout: 60000,
  expect: { timeout: 12000 }, reporter: [['list']],
  use: { channel: process.env['UI_E2E_BROWSER'] === 'webkit' ? undefined : 'chromium', trace: 'off', screenshot: 'off', video: 'off' },
  projects: [
    { name: 'desktop', use: { browserName: process.env['UI_E2E_BROWSER'] === 'webkit' ? 'webkit' : 'chromium', viewport: { width: 1440, height: 960 } } },
    { name: 'tablet', use: { browserName: process.env['UI_E2E_BROWSER'] === 'webkit' ? 'webkit' : 'chromium', viewport: { width: 768, height: 1024 }, hasTouch: true } },
    { name: 'mobile', use: { browserName: process.env['UI_E2E_BROWSER'] === 'webkit' ? 'webkit' : 'chromium', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } }
  ]
});
