import { defineConfig } from '@playwright/test';
const webkit = process.env['UI_E2E_BROWSER'] === 'webkit';
export default defineConfig({
  testDir: './e2e/design-system', testMatch: '**/*.e2e.ts', workers: 1,
  fullyParallel: false, timeout: 120_000, expect: { timeout: 12_000 }, reporter: [['list']],
  use: { trace: 'off', screenshot: 'off', video: 'off' },
  projects: webkit ? [
    { name: 'mobile', use: { browserName: 'webkit', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } }
  ] : [
    { name: 'desktop', use: { browserName: 'chromium', channel: 'chromium', viewport: { width: 1440, height: 960 } } },
    { name: 'tablet', use: { browserName: 'chromium', channel: 'chromium', viewport: { width: 768, height: 1024 }, hasTouch: true } },
    { name: 'mobile', use: { browserName: 'chromium', channel: 'chromium', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } }
  ]
});
