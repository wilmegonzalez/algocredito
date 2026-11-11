import { defineConfig } from '@playwright/test';
import base from './playwright.loans-local.config';

/**
 * Expediente del préstamo: capturas a 360, 768, 1280 y 1440 px y recorrido de sus pestañas, acciones y traslado de
 * sucursal, sobre el harness desechable de Préstamos. VISUAL_BROWSER elige chromium, webkit o firefox.
 */
const browserName = (process.env['VISUAL_BROWSER'] ?? 'chromium') as 'chromium' | 'webkit' | 'firefox';
export default defineConfig({
  ...base,
  testMatch: /loan-file\/.*\.e2e\.ts$/,
  testIgnore: [],
  timeout: 240_000,
  projects: [{ name: browserName, use: { browserName } }]
});
