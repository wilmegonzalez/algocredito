import { defineConfig } from '@playwright/test';
import base from './playwright.loans-local.config';

/**
 * Supervisión de funciones (C-07, fase 3), sobre el harness desechable de Préstamos.
 * VISUAL_BROWSER elige chromium, webkit o firefox.
 */
const browserName = (process.env['VISUAL_BROWSER'] ?? 'chromium') as 'chromium' | 'webkit' | 'firefox';
export default defineConfig({
  ...base,
  testMatch: /sod-supervision\/.*\.e2e\.ts$/,
  testIgnore: [],
  timeout: 180_000,
  projects: [{ name: browserName, use: { browserName } }]
});
