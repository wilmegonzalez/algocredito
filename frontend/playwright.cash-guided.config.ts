import { defineConfig } from '@playwright/test';
import base from './playwright.design-system.config';

export default defineConfig({
  ...base,
  testDir: './e2e/cash158',
  testMatch: '**/guided-closure.e2e.ts',
  timeout: 180_000,
  use: { ...base.use, actionTimeout: 10_000 }
});
