import {defineConfig} from '@playwright/test';
const browser=process.env['UI_E2E_BROWSER']??'chromium';
if(!['chromium','webkit','firefox'].includes(browser))throw Error('Unknown browser');
export default defineConfig({testDir:'./e2e/accounts-license',testMatch:'**/*.e2e.ts',workers:1,timeout:240000,expect:{timeout:15000},reporter:[['list']],
 projects:[{name:'desktop',use:{browserName:browser as 'chromium'|'webkit'|'firefox',viewport:{width:1440,height:960},actionTimeout:20000}}]});
