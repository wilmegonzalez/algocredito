import {defineConfig} from '@playwright/test';
const browser=(process.env['VISUAL_BROWSER']??'chromium') as 'chromium'|'webkit'|'firefox';
export default defineConfig({testDir:'./e2e/reports-modernization',testMatch:/.*\.e2e\.ts$/,workers:1,timeout:600_000,expect:{timeout:10_000},reporter:[['list']],use:{actionTimeout:10_000,navigationTimeout:20_000,trace:'off',video:'off',screenshot:'off',acceptDownloads:true},projects:[{name:browser,use:{browserName:browser,viewport:{width:1440,height:1000}}}]});
