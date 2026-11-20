import { defineConfig } from '@playwright/test';
import base from './playwright.onboarding.config';

const browserName = process.env['UI_E2E_BROWSER'] === 'webkit' ? 'webkit' : 'chromium';
export default defineConfig({
  ...base,
  testDir: './e2e/guarantees',
  projects: [{ name: browserName, use: { browserName, viewport: { width: 1280, height: 900 } } }]
});
