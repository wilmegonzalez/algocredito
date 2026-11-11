import {test,expect,type Page,type Locator} from '@playwright/test';
import {readFileSync,mkdirSync} from 'node:fs';
import {resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {seedTenant,purgeTenant,type E2ETenant} from '../seed';
const work=process.env['ONBOARDING_E2E_WORK'];
if(!work?.startsWith('/tmp/algocredito-onboarding-e2e.'))throw Error('Disposable harness required');
const ready=JSON.parse(readFileSync(resolve(work,'ready.json'),'utf8'));
const db=process.env['APP_E2E_DISPOSABLE_DATABASE_URL']!;
if(!/^postgresql:\/\/[^@]+@127\.0\.0\.1:\d+\/onboarding_e2e_test$/.test(db))throw Error('Disposable database required');
const out=resolve('../artifacts/roles-followup');mkdirSync(out,{recursive:true});
const stage=process.env['ROLES_FOLLOWUP_STAGE']==='before'?'before':'after';
let tenant:E2ETenant,memberId:string,operationDay:string;
const codes=['GENERAL','CASHIER','CASH_OFFICER','BUSINESS_OFFICER'];
const labels=['General','Cajero','Oficial de caja','Oficial de negocios'];
async function sql(text:string,values:unknown[]=[]){const pool=new pg.Pool({connectionString:db});try{return await pool.query(text,values);}finally{await pool.end();}}
test.beforeAll(async()=>{
 tenant=await seedTenant();operationDay=(await sql("SELECT (current_timestamp AT TIME ZONE 'America/Santo_Domingo')::date::text AS day")).rows[0].day;
 const role=randomUUID();await sql("INSERT INTO roles(id,tenant_id,code,name,permissions) VALUES($1,$2,'FOLLOWUP_BASE','Equipo local',ARRAY['dashboard.view'])",[role,tenant.tenantId]);
 for(const name of ['Operadora Demo','Segunda Persona']){const uid=randomUUID();await sql('INSERT INTO users(id,name,username,email,password_hash) VALUES($1,$2,$3,$4,$5)',[uid,name,`test-${uid}`,`${uid}@example.test`,'synthetic-no-login']);const m=(await sql("INSERT INTO memberships(tenant_id,user_id,role,role_id) VALUES($1,$2,'CUSTOM',$3) RETURNING id",[tenant.tenantId,uid,role])).rows[0].id;if(name==='Operadora Demo')memberId=m;}
 await sql('UPDATE organizations SET cash_module_enabled=false WHERE id=$1',[tenant.tenantId]);
});
test.afterAll(async()=>{await purgeTenant(tenant.tenantId);});
async function login(page:Page){await page.route('**/*',r=>new URL(r.request().url()).hostname==='127.0.0.1'?r.continue():r.abort());await page.emulateMedia({reducedMotion:'reduce'});await page.goto(ready.uiOrigin+'/acceso');await page.getByLabel(/Correo electrónico o usuario/).fill(tenant.username);await page.locator('input[name=password]').fill(tenant.password);await page.getByRole('button',{name:/Entrar a mi cuenta/}).click();await page.waitForURL(/\/inicio/);}
async function shot(page:Page,name:string){await page.screenshot({path:resolve(out,`${stage}-${test.info().project.name}-${name}.png`),fullPage:false});}
async function badgeContrast(badge:Locator){return badge.evaluate(host=>{
 const el=host.querySelector('.status')??host,s=getComputedStyle(el);
 const channels=(text:string)=>(text.match(/[\d.]+/g)??[]).slice(0,3).map(Number).map(v=>{v/=255;return v<=.04045?v/12.92:Math.pow((v+.055)/1.055,2.4);});
 const lum=(v:number[])=>v[0]*.2126+v[1]*.7152+v[2]*.0722;
 const a=lum(channels(s.color)),b=lum(channels(s.backgroundColor));
 return {ratio:(Math.max(a,b)+.05)/(Math.min(a,b)+.05),foreground:s.color,background:s.backgroundColor,interactive:el.closest('button,a,[role=button]')!==null};
 });}
test('cuatro funciones visibles; requisitos de Caja explícitos; nombramientos reales sin cambiar roles ni custodias',async({page})=>{
 await login(page);await page.goto(ready.uiOrigin+'/usuarios');
 await page.getByRole('button',{name:'Agregar usuario',exact:true}).click();
 const create=page.getByRole('dialog');await shot(page,'create-functions');
 await expect(create.locator('select[name=createOperationalType] option')).toHaveCount(4);
 await create.getByRole('button',{name:'Cancelar',exact:true}).click();
 await page.getByRole('button',{name:'Cambiar función operativa de Operadora Demo: General',exact:true}).click();
 let dialog=page.getByRole('dialog',{name:'Cambiar función operativa',exact:true});const select=dialog.locator('select[name=operationalType]');
 await expect(select).toBeEnabled();await expect(select.locator('option')).toHaveCount(4);
 for(const code of ['CASHIER','CASH_OFFICER'])await expect(select.locator(`option[value=${code}]`)).toHaveJSProperty('disabled',true);
 await expect(dialog).toContainText('Empresa y políticas');
 await select.focus();await page.keyboard.press('ArrowDown');const menu=page.getByRole('listbox',{name:'Función operativa',exact:true});await expect(menu).toBeVisible();await expect(menu.getByRole('option')).toHaveCount(4);await expect(menu.getByRole('option',{name:/Cajero/})).toHaveAttribute('aria-disabled','true');await shot(page,'functions-menu');await page.keyboard.press('Escape');await expect(select).toBeFocused();
 await shot(page,'cash-disabled');await dialog.getByRole('button',{name:'Cancelar',exact:true}).click();
 const originalRoles=(await sql('SELECT role_id FROM membership_roles WHERE tenant_id=$1 AND membership_id=$2 ORDER BY role_id',[tenant.tenantId,memberId])).rows;
 await sql('UPDATE organizations SET cash_module_enabled=true WHERE id=$1',[tenant.tenantId]);await page.reload();
 for(const code of ['CASHIER','CASH_OFFICER','BUSINESS_OFFICER','GENERAL']){
  await page.getByRole('button',{name:/Cambiar función operativa de Operadora Demo:/}).click();dialog=page.getByRole('dialog',{name:'Cambiar función operativa',exact:true});
  const options=dialog.locator('select[name=operationalType]');await expect(options).toBeEnabled();
  for(const option of codes)await expect(options.locator(`option[value=${option}]`)).toHaveJSProperty('disabled',false);
  await options.selectOption(code);
  const date=dialog.locator('input[name='+({CASHIER:'cashierEffectiveFrom',CASH_OFFICER:'officerEffectiveFrom',BUSINESS_OFFICER:'businessOfficerEffectiveFrom',GENERAL:'unused'}[code])+']');
  if(code!=='GENERAL')await date.fill(operationDay);
  await dialog.locator('textarea[name=branchAssignmentReason]').fill('Nombramiento sintético de función; no modifica roles ni fondos.');
  await page.setViewportSize({width:375,height:812});await shot(page,`function-${code}`);
  await dialog.getByRole('button',{name:'Guardar función',exact:true}).click();await page.getByRole('alertdialog').getByRole('button',{name:'Guardar función',exact:true}).click();await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('button',{name:`Cambiar función operativa de Operadora Demo: ${labels[codes.indexOf(code)]}`,exact:true})).toBeVisible();
  expect((await sql('SELECT operational_type FROM memberships WHERE id=$1',[memberId])).rows[0].operational_type).toBe(code);
 }
 expect((await sql('SELECT role_id FROM membership_roles WHERE tenant_id=$1 AND membership_id=$2 ORDER BY role_id',[tenant.tenantId,memberId])).rows).toEqual(originalRoles);
 for(const table of ['cash_register_assignments','cash_officer_assignments','cash_sessions'])expect(Number((await sql(`SELECT count(*) AS n FROM ${table} WHERE tenant_id=$1`,[tenant.tenantId])).rows[0].n)).toBe(0);
 expect(Number((await sql("SELECT count(*) AS n FROM audit_logs WHERE tenant_id=$1 AND action='OPERATIONAL_FUNCTION_CHANGED'",[tenant.tenantId])).rows[0].n)).toBe(4);
});
test('Principal es una etiqueta legible y alineada en ambos extremos de la membresía',async({page})=>{
 await login(page);await page.goto(ready.uiOrigin+'/roles');await page.getByRole('button',{name:'Ver 2 usuarios de Equipo local',exact:true}).click();
 for(const width of [320,375,768,1024,1440])for(const theme of ['light','dark']){
  await page.setViewportSize({width,height:900});await page.evaluate(theme=>document.documentElement.dataset['theme']=theme,theme);
  const dialog=page.getByRole('dialog',{name:'Equipo local',exact:true});await expect(dialog.locator('.primary-badge')).toHaveCount(2);await shot(page,`primary-${width}-${theme}`);
  for(const badge of await dialog.locator('.primary-badge').all()){const c=await badgeContrast(badge);expect(c.ratio,JSON.stringify(c)).toBeGreaterThanOrEqual(4.5);expect(c.interactive).toBe(false);}
  for(const row of await dialog.locator('.membership-row').all()){const box=await row.boundingBox();expect(box!.x).toBeGreaterThanOrEqual(0);expect(box!.x+box!.width).toBeLessThanOrEqual(width);const primary=await row.locator('.primary-badge').boundingBox();expect(primary!.x+primary!.width).toBeLessThanOrEqual(width);}
 }
 await page.keyboard.press('Escape');await page.goto(ready.uiOrigin+'/usuarios');await page.getByRole('button',{name:'Ver los usuarios en fichas',exact:true}).click();await page.getByRole('button',{name:'Ver detalles de Operadora Demo',exact:true}).click();
 const profile=page.getByRole('dialog',{name:'Operadora Demo',exact:true});await expect(profile.locator('.primary-badge')).toHaveCount(1);expect((await badgeContrast(profile.locator('.primary-badge'))).ratio).toBeGreaterThanOrEqual(4.5);await shot(page,'user-primary');
});

test('control de función: tres vistas, tamaños, temas, teclado y apertura conservada',async({page})=>{
 await login(page);await page.goto(ready.uiOrigin+'/usuarios');
 for(const width of [320,375,768,1024,1440])for(const theme of ['light','dark']){
  await page.setViewportSize({width,height:900});await page.evaluate(theme=>document.documentElement.dataset['theme']=theme,theme);
  for(const label of ['fichas','tabla comparable','lista compacta']){
   await page.getByRole('button',{name:`Ver los usuarios en ${label}`,exact:true}).click();
   const control=page.getByRole('button',{name:'Cambiar función operativa de Operadora Demo: General',exact:true});await control.scrollIntoViewIfNeeded();await expect(control).toBeVisible();
   const box=await control.boundingBox();expect(box!.height).toBeGreaterThanOrEqual(36);expect(box!.x).toBeGreaterThanOrEqual(0);expect(box!.x+box!.width).toBeLessThanOrEqual(width+1);
   const fit=await control.evaluate(e=>({scroll:e.scrollWidth,client:e.clientWidth,box:e.getBoundingClientRect().toJSON(),children:[...e.children].map(c=>c.getBoundingClientRect().toJSON())}));
   expect(fit.scroll,JSON.stringify(fit)).toBeLessThanOrEqual(fit.client+1);
   const lines=await control.evaluate(button=>{
    const text=button.querySelector('.function-action-label')!,parent=button.parentElement!;
    const original=text.textContent,style=parent.getAttribute('style');
    parent.style.inlineSize='72px';parent.style.maxInlineSize='72px';
    const results=['General','Cajero','Oficial de caja','Oficial de negocios'].map(label=>{
     text.textContent=label;const range=document.createRange();range.selectNodeContents(text);
     return {label,lines:range.getClientRects().length};
    });
    text.textContent=original;if(style===null)parent.removeAttribute('style');else parent.setAttribute('style',style);
    return results;
   });
   for(const result of lines)expect(result.lines,`${label}: ${result.label} debe ocupar una línea`).toBe(1);

   if([375,1440].includes(width))await shot(page,`inline-${label.split(' ')[0]}-${width}-${theme}`);
  }
 }
 await page.setViewportSize({width:1440,height:900});await page.evaluate(()=>new Promise<void>(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))));const control=page.getByRole('button',{name:'Cambiar función operativa de Operadora Demo: General',exact:true});await control.focus();await page.keyboard.press('Shift+Tab');await page.keyboard.press('Tab');await expect(control).toBeFocused();
 expect(await control.evaluate(e=>getComputedStyle(e).outlineStyle)).not.toBe('none');await shot(page,'inline-focus');await page.keyboard.press('Enter');
 const dialog=page.getByRole('dialog',{name:'Cambiar función operativa',exact:true});await expect(dialog).toBeVisible();await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);await expect(control).toBeFocused();
});
