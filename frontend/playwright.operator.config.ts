import base from './playwright.onboarding.config';
import {defineConfig} from '@playwright/test';
export default defineConfig({...base,testDir:'./e2e/accounts-configuration',testMatch:'operator.e2e.ts',timeout:180_000});
