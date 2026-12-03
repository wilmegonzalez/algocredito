import { defineConfig } from '@playwright/test';
import base from './playwright.design-system.config';

export default defineConfig({ ...base, testDir: './e2e/business-structure' });
