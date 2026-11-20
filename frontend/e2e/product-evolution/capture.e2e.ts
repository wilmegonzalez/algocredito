import {test,type Page} from '@playwright/test';
import {readFileSync,mkdirSync} from 'node:fs';
import {resolve} from 'node:path';
const work=process.env['ONBOARDING_E2E_WORK'];
if(!work?.startsWith('/tmp/algocredito-onboarding-e2e.'))throw Error('Solo harness PostgreSQL desechable.');
const ready=JSON.parse(readFileSync(resolve(work,'ready.json'),'utf8')) as {uiOrigin:string;accounts:Record<string,{username:string;password:string;accounts160?:{clientId:string;loan?:{loanId:string}}}>};
const out=process.env['CAPTURE_DIR']??'/tmp/algocredito-evolution';mkdirSync(out,{recursive:true});
const paths=(process.env['CAPTURE_PATHS']??'/inicio,/clientes,/prestamos,/pagos,/cobranza,/cuentas,/caja,/contabilidad,/reportes,/usuarios,/roles,/notificaciones,/tareas,/configuracion/empresa,/sucursales,/empleados').split(',');
async function settle(page:Page){await page.locator('main').first().waitFor();await page.waitForTimeout(1200);}
test('capturas',async({page})=>{
 await page.route('**/*',r=>new URL(r.request().url()).hostname==='127.0.0.1'?r.continue():r.abort());
 await page.emulateMedia({reducedMotion:'reduce'});
 await page.goto(ready.uiOrigin+'/acceso');await page.getByLabel(/Correo electrónico o usuario/i).fill(ready.accounts.desktop.username);await page.locator('input[name="password"]').fill(ready.accounts.desktop.password);await page.getByRole('button',{name:/Iniciar sesión/i}).click();await page.waitForURL(u=>!u.pathname.startsWith('/acceso'));
 const seed=ready.accounts.desktop.accounts160;const extra=seed?[`/clientes/${seed.clientId}`,...(seed.loan?[`/prestamos/${seed.loan.loanId}`]:[])]:[];
 for(const path of [...paths,...extra]){
  for(const width of (process.env['CAPTURE_WIDTHS']??'1440,390').split(',').map(Number)){
   await page.setViewportSize({width,height:width<500?844:1000});
   await page.evaluate(p=>{history.pushState(null,'',p);dispatchEvent(new PopStateEvent('popstate'));},path);
   await settle(page);
   await page.screenshot({path:resolve(out,`${width}${path.replaceAll('/','_')}.png`),fullPage:true});
  }
  await page.waitForTimeout(400);
 }
});

test('volver de una ficha conserva búsqueda y filtro del listado',async({page})=>{
 await page.route('**/*',r=>new URL(r.request().url()).hostname==='127.0.0.1'?r.continue():r.abort());
 await page.goto(ready.uiOrigin+'/acceso');await page.getByLabel(/Correo electrónico o usuario/i).fill(ready.accounts.desktop.username);await page.locator('input[name="password"]').fill(ready.accounts.desktop.password);await page.getByRole('button',{name:/Iniciar sesión/i}).click();await page.waitForURL(u=>!u.pathname.startsWith('/acceso'));
 const nav=async(p:string)=>{await page.evaluate(path=>{history.pushState(null,'',path);dispatchEvent(new PopStateEvent('popstate'));},p);await page.locator('main').first().waitFor();};
 // Clientes: búsqueda y filtro de aprobación.
 await nav('/clientes');
 const search=page.getByPlaceholder(/Buscar por nombre, documento o teléfono/);
 await search.fill('Lucía');
 await page.getByRole('button',{name:'Aprobados',exact:true}).click();
 await page.waitForResponse(r=>r.url().includes('/clients')&&r.url().includes('Luc'));
 const row=page.locator('main a[href^="/clientes/"]').first();await row.waitFor();
 await row.click();await page.waitForURL(/\/clientes\/[0-9a-f-]+/);
 await page.goBack();await page.waitForURL(/\/clientes$/);
 await test.expect(search).toHaveValue('Lucía');
 await test.expect(page.getByRole('button',{name:'Aprobados',exact:true})).toHaveAttribute('aria-pressed','true');
 // Préstamos: filtro de estado.
 await nav('/prestamos');
 await page.getByRole('button',{name:'Desembolsados',exact:true}).click();
 await nav('/clientes');await nav('/prestamos');
 await test.expect(page.getByRole('button',{name:'Desembolsados',exact:true})).toHaveAttribute('aria-pressed','true');
});
