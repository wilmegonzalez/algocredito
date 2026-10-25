import base from './playwright.design-system.config';
import { defineConfig } from '@playwright/test';
export default defineConfig({ ...base, testDir: './e2e/accounts-configuration' });
