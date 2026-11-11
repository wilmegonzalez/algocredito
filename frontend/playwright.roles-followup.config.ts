import {defineConfig} from '@playwright/test';
import base from './playwright.ux-p2.config';
export default defineConfig({...base,grep:process.env['ROLES_FUNCTION_VISUAL_ONLY']==='1'?/control de función/:undefined,testMatch:/roles-design\/operational-functions\.e2e\.ts$/,timeout:120000,use:{...base.use,actionTimeout:15000}});
