import { defineConfig, devices } from '@playwright/test';

/** E2E de AlgoCrédito Admin contra el API real en el clúster desechable de admin-panel-local.test.sh. */
const uiPort = Number(process.env.ADMIN_E2E_UI_PORT ?? 4392);
export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.e2e.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 120_000,
  reporter: [['list']],
  use: { baseURL: `http://localhost:${uiPort}`, trace: 'off', screenshot: 'off', video: 'off', actionTimeout: 15_000, navigationTimeout: 30_000 },
  projects: [
    { name: 'chromium-desktop', use: { ...devices['Desktop Chrome'], channel: 'chromium', viewport: { width: 1366, height: 860 } } },
    { name: 'chromium-tablet', testIgnore: '**/passkeys.e2e.ts', use: { ...devices['Desktop Chrome'], channel: 'chromium', viewport: { width: 820, height: 1100 }, hasTouch: true } },
    { name: 'chromium-mobile', testIgnore: '**/passkeys.e2e.ts', use: { ...devices['Pixel 7'], channel: 'chromium' } },
    { name: 'webkit-desktop', testIgnore: '**/passkeys.e2e.ts', use: { ...devices['Desktop Safari'], viewport: { width: 1280, height: 820 } } },
    { name: 'webkit-mobile', testIgnore: '**/passkeys.e2e.ts', use: { ...devices['iPhone 14'] } }
  ],
  webServer: {
    command: `../node_modules/.bin/ng serve --configuration development --host 127.0.0.1 --port ${uiPort} --proxy-config proxy.e2e.mjs`,
    url: `http://127.0.0.1:${uiPort}`,
    reuseExistingServer: false,
    timeout: 120_000,
    stdout: 'ignore'
  }
});
