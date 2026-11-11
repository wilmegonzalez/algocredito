import {defineConfig} from '@playwright/test';
import base from './playwright.loans-local.config';
export default defineConfig({...base,globalSetup:'./e2e/portfolio-ux/setup.ts',globalTeardown:'./e2e/portfolio-ux/teardown.ts',testMatch:/portfolio-ux\/.*\.e2e\.ts$/,testIgnore:[],use:{...base.use,actionTimeout:15000},timeout:120000,projects:[{name:'chromium',use:{browserName:'chromium'}},{name:'webkit',use:{browserName:'webkit'}}]});
