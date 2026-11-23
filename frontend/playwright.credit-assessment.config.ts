import { defineConfig } from '@playwright/test';
import base from './playwright.onboarding.config';

export default defineConfig({
  ...base,
  testDir: './e2e/credit-assessment',
  outputDir: './test-results/credit-assessment-' + (process.env['UI_E2E_BROWSER'] ?? 'chromium')
});
