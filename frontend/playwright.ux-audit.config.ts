import {defineConfig} from '@playwright/test';
import base from './playwright.loans-local.config';
export default defineConfig({...base,globalSetup:undefined,globalTeardown:undefined,testMatch:process.env['UX_AUDIT_FOCUSED']==='1'?/ux-audit\/focused\.e2e\.ts$/:/ux-audit\/audit\.e2e\.ts$/,testIgnore:[],timeout:300000,projects:['chromium','webkit','firefox'].map(name=>({name,use:{browserName:name as 'chromium'|'webkit'|'firefox'}}))});
