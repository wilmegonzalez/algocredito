import {test,expect} from '@playwright/test';
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {seedTenant,purgeTenant} from '../seed';
const work=process.env['ONBOARDING_E2E_WORK'];if(!work?.startsWith('/tmp/algocredito-onboarding-e2e.'))throw Error('Disposable harness required');
const ready=JSON.parse(readFileSync(resolve(work,'ready.json'),'utf8'));
const out=resolve('../artifacts/ux-transversal-audit');
test('reproducciones enfocadas con datos y estado estable',async({page},info)=>{
 const tenant=await seedTenant();const records:unknown[]=[];
 await page.route('**/*',r=>new URL(r.request().url()).hostname==='127.0.0.1'?r.continue():r.abort());
 const go=async(p:string)=>{await page.evaluate(p=>{history.pushState(null,'',p);dispatchEvent(new PopStateEvent('popstate'));},p);await page.waitForTimeout(350);await expect(page.locator('main .skeleton').first()).not.toBeVisible();};
 const settle=async()=>page.evaluate(()=>new Promise<void>(d=>requestAnimationFrame(()=>requestAnimationFrame(()=>d()))));
 try{
 await page.goto(ready.uiOrigin+'/acceso');await page.getByLabel(/Correo electrónico o usuario/).fill(tenant.username);await page.locator('input[name=password]').fill(tenant.password);await page.getByRole('button',{name:/Entrar a mi cuenta/}).click();await page.waitForURL(/\/inicio/);
 await page.setViewportSize({width:1440,height:900});await settle();
 records.push({kind:'context-labels',parts:await page.locator('.context-part small').evaluateAll(es=>es.map(e=>{const range=document.createRange();range.selectNodeContents(e);const r=range.getBoundingClientRect();return {text:e.textContent,left:r.left,right:r.right};}))});
 for(const width of [960,1024,1200,1280,1440]){await page.setViewportSize({width,height:900});await settle();records.push({kind:'context-width',width,parts:await page.locator('.context-part small').evaluateAll(es=>es.map(e=>{const range=document.createRange();range.selectNodeContents(e);const r=range.getBoundingClientRect();return {text:e.textContent,left:r.left,right:r.right};}))});}
 await page.setViewportSize({width:1440,height:900});await settle();
 await page.locator('.context-chip').screenshot({path:resolve(out,`${info.project.name}-context.png`),timeout:15000});
 await go('/configuracion/notificaciones');records.push({kind:'notifications-accessibility',tree:await page.locator('main').ariaSnapshot(),selectValue:await page.locator('main select').first().inputValue(),selectedIndex:await page.locator('main select').first().evaluate(e=>(e as HTMLSelectElement).selectedIndex)});
 await go('/auditoria');records.push({kind:'audit-accessibility',tree:await page.locator('main').ariaSnapshot()});
 await go('/usuarios');const menuTrigger=page.locator('main .row-menu-trigger').first();await menuTrigger.focus();await page.keyboard.press('Enter');const menu=page.locator('.row-menu-list:visible');await expect(menu).toBeVisible();await page.keyboard.press('Escape');records.push({kind:'row-menu',closed:!(await menu.isVisible()),focusReturned:await menuTrigger.evaluate(e=>e===document.activeElement)});
 const forms:[string,RegExp][]=[['/clientes',/^Nuevo cliente$/],['/usuarios',/^Agregar usuario$/],['/productos-prestamo',/^Nuevo producto$/],['/roles',/^Nuevo rol$/],['/empleados',/^Nuevo empleado$/],['/metas-cobro',/^Nueva meta$/],['/pagos',/^Registrar pago$/]];
 for(const [path,name] of forms){await page.setViewportSize({width:1440,height:900});await go(path);const trigger=page.getByRole('button',{name}).first();if(!(await trigger.isVisible())||!(await trigger.isEnabled())){records.push({kind:'form',path,notExercised:true});continue;}await trigger.focus();await page.keyboard.press('Enter');const dialog=page.getByRole('dialog').first();await expect(dialog).toBeVisible();const frames=[];
 for(const width of [320,768,1440]){await page.setViewportSize({width,height:800});await settle();await page.waitForTimeout(200);const box=await dialog.boundingBox();const fields=await dialog.locator('input:not([type=hidden]),select,textarea').count();const focusedInside=await dialog.evaluate(e=>e.contains(document.activeElement));const candidates=await dialog.locator('button:not([disabled]),input:not([disabled]):not([type=hidden]),select:not([disabled]),textarea:not([disabled]),a[href]').all();for(const c of candidates){if(await c.isVisible()){await c.focus();break;}}await page.keyboard.press('Shift+Tab');const trapped=await dialog.evaluate(e=>e.contains(document.activeElement));frames.push({width,box,fields,focusedInside,shiftTabInside:trapped});await page.screenshot({path:resolve(out,`${info.project.name}-stable-${path.replaceAll('/','_')}-${width}.png`),fullPage:false,timeout:15000});}
 await dialog.focus();await page.keyboard.press('Escape');await page.waitForTimeout(100);records.push({kind:'form',path,frames,escapeClosed:!(await dialog.isVisible()),focusReturned:await trigger.evaluate(e=>e===document.activeElement)});
 }
 for(const path of [`/clientes/${tenant.clientId}`,`/prestamos/${tenant.loanId}`,'/gestion-cartera','/reportes/resumen']){await go(path);await page.setViewportSize({width:320,height:800});await settle();const tables=[];for(const table of await page.locator('main .table-wrap,main .table-scroll').all()){if(await table.evaluate(e=>e.scrollWidth>e.clientWidth+2)){await table.evaluate(e=>(e as HTMLElement).focus());tables.push({class:await table.getAttribute('class'),focusable:await table.evaluate(e=>e===document.activeElement),label:await table.getAttribute('aria-label')});}}records.push({kind:'populated',path,tables,overflow:await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)});}
 }finally{writeFileSync(resolve(out,`${info.project.name}-focused.json`),JSON.stringify(records,null,2));await purgeTenant(tenant.tenantId);}
});
