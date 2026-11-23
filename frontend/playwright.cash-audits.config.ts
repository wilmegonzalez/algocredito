import base from './playwright.design-system.config';
import { defineConfig } from '@playwright/test';
export default defineConfig({ ...base, testDir: './e2e/cash158', testMatch: ['**/audit-history.e2e.ts', '**/audit-closure.e2e.ts'] });
