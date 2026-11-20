import { defineConfig } from '@playwright/test';
import base from './playwright.onboarding.config';

export default defineConfig({
  ...base,
  testDir: './e2e/operations-ui'
});
