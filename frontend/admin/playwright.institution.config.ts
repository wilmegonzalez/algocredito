import {defineConfig,devices} from '@playwright/test';
export default defineConfig({
 testDir:'./institution-e2e',testMatch:'**/*.e2e.ts',workers:1,retries:0,timeout:90_000,reporter:'list',
 use:{baseURL:'http://localhost:4392',trace:'off',screenshot:'off',video:'off',actionTimeout:15000},
 projects:[{name:'chromium-desktop',use:{...devices['Desktop Chrome'],channel:'chromium'}},{name:'chromium-mobile',use:{...devices['Pixel 7'],channel:'chromium'}},{name:'webkit-desktop',use:{...devices['Desktop Safari']}},{name:'webkit-mobile',use:{...devices['iPhone 14']}}],
 webServer:{command:'../node_modules/.bin/ng serve --configuration development --host 127.0.0.1 --port 4392 --proxy-config proxy.e2e.mjs',url:'http://127.0.0.1:4392',reuseExistingServer:false,timeout:120000,stdout:'ignore'}
});
