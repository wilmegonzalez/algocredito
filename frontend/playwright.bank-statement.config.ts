import {defineConfig} from '@playwright/test';
import base from './playwright.accounts-report.config';
export default defineConfig({...base,testMatch:'bank-statement.e2e.ts',testIgnore:[],maxFailures:1});
