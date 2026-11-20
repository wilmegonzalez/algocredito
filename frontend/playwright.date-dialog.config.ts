import {defineConfig} from '@playwright/test';
import base from './playwright.ux-p2.config';
/** «Hoy» del calendario dentro de un diálogo modal, en Chromium, WebKit y Firefox. */
export default defineConfig({...base,testMatch:/roles-design\/date-today-dialog\.e2e\.ts$/,timeout:120000});
