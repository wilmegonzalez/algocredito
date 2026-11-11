import {openSidebarLink} from '../navigation';
import {test,expect,type Page} from '@playwright/test';
import {readFileSync,mkdirSync} from 'node:fs';
import {resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
const work=process.env['ONBOARDING_E2E_WORK'];
if(!work?.startsWith('/tmp/algocredito-onboarding-e2e.'))throw Error('Disposable fixture required.');
const ready=JSON.parse(readFileSync(resolve(work,'ready.json'),'utf8')) as {uiOrigin:string;accounts:{desktop:{username:string;password:string;tenantId:string}}};
const database=new URL(process.env['APP_E2E_DISPOSABLE_DATABASE_URL']??'');
if(database.hostname!=='127.0.0.1'||database.pathname!=='/onboarding_e2e_test')throw Error('Disposable loopback database required.');
const post=(url:string,method:string)=>new URL(url).pathname==='/api/collection-goals'&&method==='POST';
async function count(name:string){const sql=new pg.Client({connectionString:database.toString()});await sql.connect();try{return Number((await sql.query('SELECT count(*) FROM collection_goals WHERE tenant_id=$1 AND name=$2',[ready.accounts.desktop.tenantId,name])).rows[0].count);}finally{await sql.end();}}
async function start(page:Page){await page.goto(ready.uiOrigin+'/acceso');await page.getByLabel(/Correo electrónico o usuario/i).fill(ready.accounts.desktop.username);await page.locator('input[name=password]').fill(ready.accounts.desktop.password);await page.getByRole('button',{name:/Entrar a mi cuenta/}).click();await page.waitForURL(/\/inicio/);await page.waitForLoadState('networkidle');await openSidebarLink(page,/^Metas de cobro$/);await expect(page.locator('main h1')).toHaveText('Metas mensuales');await expect(page.locator('[aria-label="Cargando metas"]')).toHaveCount(0);}
async function form(page:Page,name:string){await page.locator('#new-goal-button').click();const modal=page.getByRole('dialog',{name:'Nueva meta',exact:true});await expect(modal).toBeVisible();await modal.locator('input[name=name]').fill(name);await modal.locator('input[name=targetValue]').fill('500');return modal;}
async function create(page:Page,name:string){const modal=await form(page,name);const response=page.waitForResponse(r=>post(r.url(),r.request().method()));await modal.getByRole('button',{name:'Crear meta',exact:true}).click();expect((await response).status()).toBe(201);await expect(modal).toHaveCount(0);}

// Existing synthetic trial plan with collection-goals enabled, as in e2e/seed.ts.
// This changes only the guarded disposable fixture, never commercial code/providers.
test.beforeAll(async()=>{const sql=new pg.Client({connectionString:database.toString()});await sql.connect();try{const updated=await sql.query("UPDATE subscriptions SET plan_id=(SELECT id FROM plans WHERE code='ADVANCED') WHERE tenant_id=$1 AND status='TRIALING'",[ready.accounts.desktop.tenantId]);expect(updated.rowCount).toBe(1);}finally{await sql.end();}});

test('espera persistencia y respuesta, evita doble clic, actualiza la lista y abre la meta sin recargar',async({page},info)=>{
 await start(page);const name='Meta E2E '+randomUUID();let release!:()=>void;const held=new Promise<void>(r=>release=r);let persisted!:()=>void;const saved=new Promise<void>(r=>persisted=r);let requests=0;
 await page.route('**/api/collection-goals',async route=>{if(route.request().method()!=='POST')return route.continue();requests++;const response=await route.fetch();expect(response.status()).toBe(201);persisted();await held;await route.fulfill({response});});
 const modal=await form(page,name);await page.evaluate(()=>{(window as Window&{goalModalProbe?:string}).goalModalProbe='same-document';});
 await modal.getByRole('button',{name:'Crear meta',exact:true}).dblclick();await saved;
 await expect(modal).toBeVisible();await expect(modal.getByRole('button',{name:'Guardando…',exact:true})).toBeDisabled();await expect(modal.getByRole('button',{name:'Cancelar',exact:true})).toBeDisabled();expect(await count(name)).toBe(1);
 // Even two programmatic submit events cannot bypass the in-flight guard.
 await modal.locator('form').evaluate(el=>{el.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));el.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));});expect(requests).toBe(1);
 release();await expect(modal).toHaveCount(0);await expect(page.locator('#new-goal-button')).toBeFocused();
 const card=page.locator('app-collection-goal-card').filter({hasText:name});await expect(card).toBeVisible();await expect(card).toContainText('500');await expect(page.getByRole('status').filter({hasText:'Meta creada'}).first()).toBeVisible();
 expect(await page.evaluate(()=>(window as Window&{goalModalProbe?:string}).goalModalProbe)).toBe('same-document');expect(requests).toBe(1);expect(await count(name)).toBe(1);
 await page.getByRole('button',{name:'Ver meta creada',exact:true}).click();await expect(page.getByRole('dialog',{name,exact:true})).toBeVisible();await page.keyboard.press('Escape');await expect(page.getByRole('dialog',{name,exact:true})).toHaveCount(0);
 const out=resolve('../artifacts/goal-modal');mkdirSync(out,{recursive:true});await page.screenshot({path:resolve(out,info.project.name+'-created.png'),fullPage:true});
});

test('un rechazo real conserva los datos, informa el error y permite corregir y reintentar',async({page})=>{
 await start(page);const name='Meta duplicada E2E '+randomUUID();await create(page,name);
 const modal=await form(page,name);const response=page.waitForResponse(r=>post(r.url(),r.request().method()));await modal.getByRole('button',{name:'Crear meta',exact:true}).click();expect((await response).status()).toBe(409);
 await expect(modal).toBeVisible();await expect(modal.getByRole('alert')).toBeVisible();await expect(modal.locator('input[name=name]')).toHaveValue(name);await expect(modal.locator('input[name=targetValue]')).toHaveValue('500');await expect(modal.getByRole('button',{name:'Crear meta',exact:true})).toBeEnabled();expect(await count(name)).toBe(1);
 await modal.locator('input[name=name]').fill(name+' corregida');const retry=page.waitForResponse(r=>post(r.url(),r.request().method()));await modal.getByRole('button',{name:'Crear meta',exact:true}).click();expect((await retry).status()).toBe(201);await expect(modal).toHaveCount(0);expect(await count(name+' corregida')).toBe(1);
});

test('cancelación por teclado mantiene confirmación y devuelve el foco sin crear una meta',async({page})=>{
 await start(page);const name='Meta cancelada E2E '+randomUUID();const modal=await form(page,name);await page.keyboard.press('Escape');const confirmation=page.getByRole('alertdialog');await expect(confirmation).toBeVisible();await confirmation.getByRole('button',{name:'Cancelar',exact:true}).click();await expect(modal).toBeVisible();await expect(modal.locator('input[name=name]')).toHaveValue(name);
 await modal.getByRole('button',{name:'Cancelar',exact:true}).click();await page.getByRole('alertdialog').getByRole('button',{name:'Cerrar sin guardar',exact:true}).click();await expect(modal).toHaveCount(0);await expect(page.locator('#new-goal-button')).toBeFocused();expect(await count(name)).toBe(0);
});

test('formatea el objetivo sin cambiar el número y mantiene las acciones dentro de la tarjeta',async({page},info)=>{
 await start(page);const name='Meta visual E2E '+randomUUID()+' recuperación de cartera institucional y seguimiento mensual';
 const modal=await form(page,name);const objective=modal.locator('input[name=targetValue]');
 await objective.fill('100000');await expect(objective).toHaveValue('100,000');
 await modal.locator('select[name=status]').selectOption('ACTIVE');
 const response=page.waitForResponse(r=>post(r.url(),r.request().method()));await modal.getByRole('button',{name:'Crear meta',exact:true}).click();
 const saved=await response;expect(saved.status()).toBe(201);expect(saved.request().postDataJSON().targetValue).toBe(100000);expect((await saved.json()).targetValue).toBe('100000.00');await expect(modal).toHaveCount(0);
 const card=page.locator('app-collection-goal-card').filter({hasText:name});await expect(card).toBeVisible();await expect(card.locator('.actions > button')).toHaveCount(3);
 const out=resolve('../artifacts/goal-modal');mkdirSync(out,{recursive:true});
 for(const theme of ['light','dark'])for(const width of [320,375,768,1024,1440]){
  await page.setViewportSize({width,height:1000});await page.evaluate(theme=>document.documentElement.setAttribute('data-theme',theme),theme);
  const issues=await card.evaluate(host=>{const box=host.getBoundingClientRect();return [...host.querySelectorAll<HTMLElement>('footer,footer > span,.actions,.actions > button,h2')].flatMap(el=>{const r=el.getBoundingClientRect();return r.left<box.left-1||r.right>box.right+1||el.scrollWidth>el.clientWidth+1?[`${el.tagName}.${el.className} fuera de tarjeta`]:[];});});
  expect(issues,`${theme} ${width}px`).toEqual([]);
  if(width===375||width===1440)await card.screenshot({path:resolve(out,`${info.project.name}-active-${theme}-${width}.png`)});
 }
});
