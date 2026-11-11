import {defineConfig} from '@playwright/test';
import base from './playwright.loans-local.config';
export default defineConfig({...base,globalSetup:undefined,globalTeardown:undefined,testMatch:/ux-p2\/.*\.e2e\.ts$/,testIgnore:[],timeout:120000,expect:{timeout:process.env['UX_P2_RED']==='1'?1500:10000},projects:['chromium','webkit','firefox'].map(name=>({name,use:{browserName:name as 'chromium'|'webkit'|'firefox'}}))});
