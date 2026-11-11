import {defineConfig} from '@playwright/test';
import base from './playwright.ux-p2.config';
export default defineConfig({...base,use:{...base.use,actionTimeout:15000},projects:process.env['ROLES_DESIGN_BROWSER']?base.projects?.filter(p=>p.name===process.env['ROLES_DESIGN_BROWSER']):base.projects,testMatch:/roles-design\/design\.e2e\.ts$/,timeout:process.env['ROLES_DESIGN_STAGE']==='before'?20000:240000,expect:{timeout:process.env['ROLES_DESIGN_STAGE']==='before'?1500:10000}});
