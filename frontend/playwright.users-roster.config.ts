import { defineConfig } from '@playwright/test';
import base from './playwright.ux-p2.config';
export default defineConfig({
  ...base, timeout: 180000, testMatch: /users-roster\/.*\.e2e\.ts$/, expect: { timeout: 15000 },
  projects: ['chromium', 'webkit'].map(name => ({ name, use: { browserName: name as 'chromium' | 'webkit' } }))
});
