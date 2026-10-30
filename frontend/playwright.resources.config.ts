import { defineConfig } from '@playwright/test';
const webkit = process.env['UI_E2E_BROWSER'] === 'webkit';
export default defineConfig({
  testDir: './e2e/resources', testMatch: '**/*.e2e.ts', workers: 1, fullyParallel: false,
  timeout: 240_000, expect: { timeout: 15_000 }, reporter: [['list']],
  use: { trace: 'off', screenshot: 'off', video: 'off' },
  projects: [{ name: 'desktop', use: { browserName: webkit ? 'webkit' : 'chromium',
    ...(webkit ? {} : { channel: 'chrome' }), viewport: { width: 1280, height: 800 } } }]
});
