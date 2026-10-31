import { defineConfig } from '@playwright/test';
const browserName = process.env['UI_E2E_BROWSER'] === 'webkit' ? 'webkit' : 'chromium';
export default defineConfig({
  testDir: './e2e/password-recovery', testMatch: '**/*.e2e.ts', workers: 1, fullyParallel: false, timeout: 60000,
  expect: { timeout: 12000 }, reporter: [['list']],
  use: { channel: browserName === 'webkit' ? undefined : 'chromium', trace: 'off', screenshot: 'off', video: 'off' },
  projects: [
    { name: 'desktop', use: { browserName, viewport: { width: 1440, height: 960 } } },
    { name: 'tablet', use: { browserName, viewport: { width: 768, height: 1024 }, hasTouch: true } },
    { name: 'mobile', use: { browserName, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } }
  ]
});
