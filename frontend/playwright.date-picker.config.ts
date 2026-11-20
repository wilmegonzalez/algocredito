import { defineConfig } from '@playwright/test';

const browser = (process.env['VISUAL_BROWSER'] ?? 'chromium') as 'chromium' | 'webkit';

/** Calendario compartido: escritorio, tableta y móvil, en es-DO (DD/MM/AAAA en el campo nativo). */
export default defineConfig({
  testDir: './e2e/design-system',
  testMatch: 'date-picker.e2e.ts',
  workers: 1,
  timeout: 240_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  use: { actionTimeout: 10_000, navigationTimeout: 20_000, trace: 'off', video: 'off', screenshot: 'off', locale: 'es-DO', timezoneId: 'America/Santo_Domingo' },
  projects: [
    { name: 'desktop', use: { browserName: browser, viewport: { width: 1440, height: 1000 } } },
    { name: 'tablet', use: { browserName: browser, viewport: { width: 768, height: 1024 } } },
    { name: 'mobile', use: { browserName: browser, viewport: { width: 375, height: 760 }, hasTouch: true } }
  ]
});
