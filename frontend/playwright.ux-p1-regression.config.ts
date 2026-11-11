import {defineConfig} from '@playwright/test';
import base from './playwright.loans-local.config';
const family=process.env['UX_P1_REGRESSION']??'receipt';
const browserName=(process.env['UX_P1_BROWSER']??'chromium') as 'chromium'|'webkit';
const patterns:Record<string,RegExp>={receipt:/receipt\.e2e\.ts$/,loan:/loan-file\/loan-file\.e2e\.ts$/,portfolio:/portfolio-ux\/workflow\.e2e\.ts$/};
if(!patterns[family])throw Error('Unsupported regression suite');
// Cada familia/motor usa un PostgreSQL nuevo: las semillas existentes no se comparten entre suites.
export default defineConfig({...base,globalSetup:family==='portfolio'?'./e2e/portfolio-ux/setup.ts':base.globalSetup,globalTeardown:family==='portfolio'?'./e2e/portfolio-ux/teardown.ts':base.globalTeardown,testMatch:patterns[family],testIgnore:[],timeout:120000,projects:[{name:browserName,use:{browserName}}]});
