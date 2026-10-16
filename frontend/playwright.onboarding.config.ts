import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './e2e/onboarding', testMatch: '**/*.e2e.ts', workers: 1, fullyParallel: false, timeout: 60000,
  expect: { timeout: 12000 }, reporter: [['list']],
  use: { trace: 'off', screenshot: 'off', video: 'off' },
  projects: [
    { name: 'desktop', use: { browserName: 'chromium', channel: 'chrome', viewport: { width: 1440, height: 960 } } },
    { name: 'tablet', use: { browserName: 'chromium', channel: 'chrome', viewport: { width: 768, height: 1024 }, hasTouch: true } },
    { name: 'mobile', use: { browserName: 'chromium', channel: 'chrome', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } }
  ]
});
