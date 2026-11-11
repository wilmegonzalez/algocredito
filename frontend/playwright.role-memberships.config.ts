import {defineConfig} from '@playwright/test';
import base from './playwright.ux-p2.config';
export default defineConfig({...base,timeout:process.env['MEMBERSHIP_RED']==='1'?7000:120000,testMatch:/role-memberships\/.*\.e2e\.ts$/,expect:{timeout:process.env['MEMBERSHIP_RED']==='1'?1500:10000}});
