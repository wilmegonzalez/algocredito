import { defineConfig } from '@playwright/test';
import base from './playwright.ux-p2.config';

export default defineConfig({
  ...base,
  testMatch: /dashboard-evolution\/.*\.e2e\.ts$/,
  projects: base.projects?.filter(project => ['chromium', 'webkit'].includes(project.name ?? ''))
});
