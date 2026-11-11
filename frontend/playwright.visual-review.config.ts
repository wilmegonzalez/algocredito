import { defineConfig } from '@playwright/test';
import base from './playwright.loans-local.config';

/**
 * Revisión visual de tarjetas, formulario de cobro, expediente y lista de clientes a 360, 768, 1280 y 1440 px,
 * sobre el harness desechable de Préstamos. VISUAL_BROWSER elige chromium, webkit o firefox.
 */
const browserName = (process.env['VISUAL_BROWSER'] ?? 'chromium') as 'chromium' | 'webkit' | 'firefox';
export default defineConfig({
  ...base,
  testMatch: /visual-review\/.*\.e2e\.ts$/,
  testIgnore: [],
  timeout: 240_000,
  projects: [{ name: browserName, use: { browserName } }]
});
