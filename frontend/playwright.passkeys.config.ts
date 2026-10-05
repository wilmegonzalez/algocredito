import { defineConfig } from '@playwright/test';
const baseURL=process.env.APP_PASSKEY_E2E_URL;
if(!baseURL || new URL(baseURL).hostname!=='localhost')throw new Error('Use the disposable passkeys-browser.test.sh harness.');
export default defineConfig({testDir:'./e2e/passkeys',testMatch:'*.e2e.ts',workers:1,timeout:90000,
  use:{baseURL,trace:'off',screenshot:'off',video:'off'},reporter:'list',projects:[{name:'chromium',use:{browserName:'chromium',channel:'chrome'}}]});
