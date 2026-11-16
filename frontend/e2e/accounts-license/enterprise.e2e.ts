import {test,expect} from '@playwright/test';
import {readFileSync,mkdirSync} from 'node:fs';
import {resolve} from 'node:path';
import pg from 'pg';
import {openSidebarLink} from '../navigation';
const work=process.env['ONBOARDING_E2E_WORK']!;
if(!work?.startsWith('/tmp/algocredito-onboarding-e2e.'))throw Error('Disposable harness required');
const ready=JSON.parse(readFileSync(resolve(work,'ready.json'),'utf8'));
const url=new URL(process.env['APP_E2E_DISPOSABLE_DATABASE_URL']!);
if(url.hostname!=='127.0.0.1'||url.pathname!=='/onboarding_e2e_test')throw Error('Disposable database required');
const out=resolve('artifacts/enterprise-licensing-2026-11-16');mkdirSync(out,{recursive:true});
test('Enterprise → tres planes inferiores → upgrade → vencimiento: consulta y cierre seguro',async({page,browserName})=>{
 const actor=ready.accounts.desktop,seed=actor.accounts160.integration;
 await page.route('**/*',route=>new URL(route.request().url()).hostname==='127.0.0.1'?route.continue():route.abort());
 await page.goto(`${ready.uiOrigin}/acceso`);
 await page.getByLabel(/Correo electrónico o usuario/i).fill(actor.username);
 await page.locator('input[name="password"][autocomplete="current-password"]').fill(actor.password);
 await page.getByRole('button',{name:/Iniciar sesión/i}).click();await expect(page).not.toHaveURL(/\/acceso/);
 const showAccount=async()=>{
  await openSidebarLink(page,/Cuentas de clientes/i);
  await page.getByRole('link',{name:seed.accountNumber,exact:true}).first().click();
  await expect(page.getByTestId('account-closing')).toBeVisible();
 };
 const change=async(plan:string,status='ACTIVE')=>{
  await openSidebarLink(page,/Suscripción/);
  await page.locator('select[name="devPlan"]').selectOption(plan);
  await page.locator('select[name="devStatus"]').selectOption(status);
  const saved=page.waitForResponse(r=>r.url().endsWith('/subscription/dev-simulation')&&r.request().method()==='POST');
  await page.getByRole('button',{name:'Aplicar simulación',exact:true}).click();expect((await saved).status()).toBe(200);
  await expect(page.getByRole('button',{name:'Aplicar simulación',exact:true})).toBeEnabled();
  await showAccount();
 };
 await showAccount();await expect(page.getByTestId('deposit-new')).toBeVisible();
 for(const plan of ['ESSENTIAL','PROFESSIONAL','ADVANCED']){
  await change(plan);await expect(page.getByText('Modo de salida:',{exact:false})).toBeVisible();
  await expect(page.getByTestId('deposit-new')).toHaveCount(0);
  await expect(page.getByTestId('transfer-new')).toHaveCount(0);
  await expect(page.getByTestId('withdrawal-new')).toBeVisible();await expect(page.getByTestId('closing-start')).toBeVisible();
 }
 await change('ENTERPRISE');await expect(page.getByTestId('deposit-new')).toBeVisible();
 await page.screenshot({path:resolve(out,`${browserName}-enterprise.png`),fullPage:true});
 await change('ENTERPRISE','CANCELLED');await expect(page.getByTestId('deposit-new')).toHaveCount(0);
 await expect(page.locator('.read-only-banner')).toContainText('salidas de fondos');
 await expect(page.getByText('Modo de salida:',{exact:false})).toBeVisible();
 await page.getByRole('button',{name:'Cambiar a modo oscuro',exact:true}).click();
 await page.screenshot({path:resolve(out,`${browserName}-expired-dark.png`),fullPage:true});
 await page.getByRole('button',{name:'Cambiar a modo claro',exact:true}).click();
 await page.setViewportSize({width:375,height:812});
 await page.getByRole('button',{name:'Abrir menú',exact:true}).click();
 await page.locator('.sidebar .close-nav').click();
 await expect.poll(()=>page.locator('.sidebar').evaluate(el=>el.getBoundingClientRect().right)).toBeLessThanOrEqual(1);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBe(true);
 await page.screenshot({path:resolve(out,`${browserName}-expired-mobile.png`),fullPage:true});
 await page.setViewportSize({width:1440,height:960});
 const db=new pg.Client({connectionString:url.toString()});await db.connect();
 try{
  const before=await db.query('SELECT count(*)::int AS n FROM customer_account_movements WHERE tenant_id=$1 AND account_id=$2',[actor.tenantId,seed.accountId]);
  await page.getByTestId('closing-start').click();await expect(page.getByTestId('closing-amount')).toContainText('900');
  await page.getByTestId('closing-out-500.00').fill('1');await page.getByTestId('closing-out-100.00').fill('4');
  await page.getByTestId('closing-reason').fill('Devolución íntegra al titular tras finalizar suscripción');
  const submitted=page.waitForResponse(r=>new URL(r.url()).pathname===`/api/accounts/${seed.accountId}/closings`&&r.request().method()==='POST');
  await page.getByTestId('closing-submit').click();
  await page.getByRole('alertdialog').getByRole('button',{name:'Entregar y cerrar',exact:true}).click();
  expect((await submitted).status()).toBe(201);
  await expect.poll(async()=> (await db.query('SELECT status FROM customer_accounts WHERE tenant_id=$1 AND id=$2',[actor.tenantId,seed.accountId])).rows[0].status).toBe('CLOSED');
  const after=await db.query("SELECT count(*)::int AS n,sum(CASE direction WHEN 'CREDIT' THEN amount ELSE -amount END)::text AS balance FROM customer_account_movements WHERE tenant_id=$1 AND account_id=$2",[actor.tenantId,seed.accountId]);
  expect(after.rows[0].n).toBe(before.rows[0].n+1);expect(Number(after.rows[0].balance)).toBe(0);
  await page.screenshot({path:resolve(out,`${browserName}-closed.png`),fullPage:true});
 }finally{await db.end();}
});
