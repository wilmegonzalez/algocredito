import { defineConfig, devices } from '@playwright/test';
import base from './playwright.design-system.config';

export default defineConfig({
  ...base,
  testDir: './e2e/collateral-coverage',
  use: { ...base.use, actionTimeout: 12000 },
  projects: [
    { name: 'desktop', use: { browserName: 'chromium', channel: 'chromium', viewport: { width: 1440, height: 960 } } },
    { name: 'mobile', use: { ...devices['iPhone 13'], browserName: 'webkit' } }
  ]
});
