import { defineConfig } from '@playwright/test';
// 2H: validación integral de Cuentas en escritorio y tablet (WebKit: tablet), sobre la compilación de producción.
const webkit = process.env['UI_E2E_BROWSER'] === 'webkit';
export default defineConfig({
  testDir: './e2e/accounts-integration', testMatch: '**/*.e2e.ts', workers: 1,
  fullyParallel: false, timeout: 240_000, expect: { timeout: 12_000 }, reporter: [['list']],
  use: { trace: 'off', screenshot: 'off', video: 'off' },
  projects: webkit ? [
    { name: 'tablet', use: { browserName: 'webkit', viewport: { width: 768, height: 1024 }, hasTouch: true } }
  ] : [
    { name: 'desktop', use: { browserName: 'chromium', channel: 'chrome', viewport: { width: 1440, height: 960 } } },
    { name: 'tablet', use: { browserName: 'chromium', channel: 'chrome', viewport: { width: 768, height: 1024 }, hasTouch: true } }
  ]
});
