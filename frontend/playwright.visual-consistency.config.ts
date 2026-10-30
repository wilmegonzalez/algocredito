import base from './playwright.onboarding.config';
import { defineConfig } from '@playwright/test';
export default defineConfig({ ...base, projects: process.env['VISUAL_PROJECT'] ? base.projects?.filter(p=>p.name===process.env['VISUAL_PROJECT']) : base.projects, testDir: './e2e/visual-consistency', testMatch: process.env['VISUAL_FOCUS'] === 'system' ? '**/system-spacing.e2e.ts' : process.env['VISUAL_FOCUS'] === 'spacing' ? '**/empty-spacing.e2e.ts' : '**/*.e2e.ts', timeout: 180_000 });
