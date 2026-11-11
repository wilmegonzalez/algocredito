import { defineConfig } from '@playwright/test';
import base from './playwright.loans-local.config';

/**
 * Editor de roles (todas sus categorías alcanzables) y selectores por fila, sobre el harness desechable de Préstamos.
 * VISUAL_BROWSER elige chromium, webkit o firefox.
 */
const browserName = (process.env['VISUAL_BROWSER'] ?? 'chromium') as 'chromium' | 'webkit' | 'firefox';
export default defineConfig({
  ...base,
  testMatch: /role-editor\/.*\.e2e\.ts$/,
  testIgnore: [],
  timeout: 180_000,
  projects: [{ name: browserName, use: { browserName } }]
});
