import { defineConfig } from '@playwright/test';

/**
 * Reporte de saldos de Cuentas (2026-11-09) sobre la semilla integral 2H del harness desechable: hay cuentas con
 * depósitos reales. VISUAL_BROWSER elige chromium, webkit o firefox; corre en escritorio, tableta y teléfono con las
 * empresas «desktop», «tablet» y «mobile» que siembra el harness (cada proyecto usa la suya).
 */
const browserName = (process.env['VISUAL_BROWSER'] ?? 'chromium') as 'chromium' | 'webkit' | 'firefox';
export default defineConfig({
  // bank-statement.e2e.ts necesita BANK_STATEMENT_E2E=1 (accounting.view para el revisor) y corre con playwright.bank-statement.config.ts.
  testDir: './e2e/accounts-report', testMatch: '**/*.e2e.ts', testIgnore: '**/bank-statement.e2e.ts', workers: 1,
  fullyParallel: false, timeout: 180_000, expect: { timeout: 12_000 }, reporter: [['list']],
  use: { trace: 'off', screenshot: 'off', video: 'off' },
  projects: [
    { name: 'desktop', use: { browserName, viewport: { width: 1440, height: 960 } } },
    { name: 'tablet', use: { browserName, viewport: { width: 768, height: 1024 }, hasTouch: true } },
    { name: 'mobile', use: { browserName, viewport: { width: 390, height: 844 }, hasTouch: true } }
  ]
});
