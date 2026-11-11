import {randomUUID} from 'node:crypto';
import {test,expect} from '@playwright/test';
import {readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {poolOptions,type E2ETenant} from '../seed';
import pg from 'pg';
import {openSidebarLink} from '../navigation';
const tenant:E2ETenant=JSON.parse(readFileSync(resolve(process.env['ONBOARDING_E2E_WORK']!,'portfolio-tenant.json'),'utf8'));
const db=process.env['APP_E2E_DISPOSABLE_DATABASE_URL'];if(!db||!new URL(db).pathname.endsWith('/onboarding_e2e_test'))throw Error('Disposable database required');
const env={...process.env,DOTENV_CONFIG_PATH:'/dev/null',NODE_ENV:'test',APP_TEST_DISPOSABLE_DATABASE:'1',APP_TEST_USE_TCP:'1',DATABASE_URL:db,RUN_POSTGRES_TESTS:'1',JWT_SECRET:'portfolio-ui-synthetic-only-secret-000000001'};
const collectorId=randomUUID();
test.beforeAll(async()=>{
 const pool=new pg.Pool({...poolOptions(),max:1});try{await pool.query('BEGIN');await pool.query("SELECT set_config('app.tenant_id',$1,false)",[tenant.tenantId]);const role=randomUUID();await pool.query("INSERT INTO users(id,name,username,email,password_hash) SELECT $1,'Cobrador UX',$2,$3,password_hash FROM users WHERE id=$4",[collectorId,'ux-'+collectorId,'ux-'+collectorId+'@example.test',tenant.ownerId]);await pool.query("INSERT INTO roles(id,tenant_id,code,name,permissions) VALUES($1,$2,$3,$4,ARRAY['portfolio.assigned','portfolio.segments.view'])",[role,tenant.tenantId,'UX_'+collectorId.slice(0,8).toUpperCase(),'Cobrador UX '+collectorId.slice(0,8)]);await pool.query("INSERT INTO memberships(tenant_id,user_id,role,role_id) VALUES($1,$2,'CUSTOM',$3)",[tenant.tenantId,collectorId,role]);await pool.query('COMMIT');}finally{await pool.end();}
 execFileSync(process.execPath,['--import','tsx','--input-type=module','-e',`const d=await import('./src/core/database/database.ts');const a=await import('./src/modules/portfolio-aging/portfolio-aging.repository.ts');await d.withTenant(${JSON.stringify(tenant.tenantId)},c=>a.ensureDefaultBuckets(c,${JSON.stringify(tenant.tenantId)}));const h=await import('./test/helpers/business-officer.ts');await d.withTenant(${JSON.stringify(tenant.tenantId)},c=>h.makeBusinessOfficer(c,{tenantId:${JSON.stringify(tenant.tenantId)},userId:${JSON.stringify(collectorId)},assignedBy:${JSON.stringify(tenant.ownerId)}}));await d.closeDatabase();`],{cwd:resolve('../backend'),env,stdio:'pipe'});
});
test('criterios progresivos, vistas, selección, asignación confirmada e historial real',async({page},info)=>{
 await page.goto('/acceso');await page.getByLabel(/Correo electrónico o usuario/).fill(tenant.username);await page.locator('input[name=password]').fill(tenant.password);await page.getByRole('button',{name:/Entrar a mi cuenta/}).click();await page.waitForURL(/\/inicio/);await openSidebarLink(page,/^Gestión de cartera$/);
 await expect(page.locator('h1')).toHaveText('Segmentar y asignar cartera');await expect(page.locator('.filter-group')).toHaveCount(6);await expect(page.locator('.filter-group[open]')).toHaveCount(0);
 await expect(page.locator('[data-portfolio-section=RESULTS]')).toBeEnabled();
 let queries=0;page.on('request',r=>{if(r.url().endsWith('/portfolio-management/preview'))queries++;});
 await page.locator('[data-filter-group=client] summary').focus();await page.keyboard.press('Enter');await page.getByLabel('Peso dominicano (RD$)').check();await expect(page.locator('.criteria-heading')).toContainText('1 filtro');expect(queries).toBe(0);
 await page.screenshot({path:resolve(`../artifacts/portfolio-ux/${info.project.name}-filters-expanded.png`),fullPage:true});
 await page.getByRole('button',{name:'Ver resultados',exact:true}).click();await expect(page.locator('.results a[href="/prestamos/'+tenant.loanId+'"]')).toBeVisible();await expect(page.locator('.results input[type=checkbox]').first()).toBeVisible();
 await page.screenshot({path:resolve(`../artifacts/portfolio-ux/${info.project.name}-results.png`),fullPage:true});
 await page.getByRole('checkbox',{name:'Seleccionar página',exact:true}).check();await expect(page.locator('.selection-toolbar')).toContainText('1 préstamo seleccionado');
 await page.getByRole('button',{name:'Modificar criterios',exact:true}).click();await page.locator('.save-view summary').click();await page.getByLabel('Nombre del segmento').fill('Vista UX '+info.project.name);await page.getByRole('button',{name:'Guardar segmento',exact:true}).click();await expect(page.getByLabel('Vista guardada')).not.toHaveValue('');
 await page.getByRole('button',{name:'Ver resultados',exact:true}).click();await page.getByRole('button',{name:'Continuar a asignación',exact:true}).click();
 await page.locator('.assignment-grid label').filter({hasText:'Cobrador responsable'}).locator('select').selectOption(collectorId);await page.getByLabel('Motivo *',{exact:true}).fill('Revisión UX de asignación local');await page.screenshot({path:resolve(`../artifacts/portfolio-ux/${info.project.name}-assignment.png`),fullPage:true});await page.getByRole('button',{name:'Confirmar asignación',exact:true}).click();await expect(page.getByRole('alertdialog')).toContainText('Responsable');await page.screenshot({path:resolve(`../artifacts/portfolio-ux/${info.project.name}-confirmation.png`),fullPage:true});await page.getByRole('alertdialog').getByRole('button',{name:'Iniciar asignación',exact:true}).click();
 await expect(page.locator('.job-progress')).toBeVisible();
 execFileSync(process.execPath,['--import','tsx','--input-type=module','-e',`const s=await import('./src/modules/portfolio-management/portfolio-management.service.ts');await s.processTenantQueue(${JSON.stringify(tenant.tenantId)});const d=await import('./src/core/database/database.ts');await d.closeDatabase();`],{cwd:resolve('../backend'),env,stdio:'pipe'});
 await expect(page.locator('.job-progress')).toContainText(/Complet|Finaliz|COMPLET/i,{timeout:15000});await page.locator('[data-portfolio-section=HISTORY]').click();await expect(page.locator('.history')).toContainText('Revisión UX de asignación local');await page.screenshot({path:resolve(`../artifacts/portfolio-ux/${info.project.name}-history.png`),fullPage:true});
 const pool=new pg.Pool(poolOptions());try{const rows=await pool.query('SELECT count(*) FROM loan_portfolio_assignments WHERE tenant_id=$1 AND loan_id=$2',[tenant.tenantId,tenant.loanId]);expect(Number(rows.rows[0].count)).toBeGreaterThan(0);}finally{await pool.end();}
 await page.locator('[data-portfolio-section=SELECTION]').click();mkdirSync(resolve('../artifacts/portfolio-ux'),{recursive:true});
 while(await page.getByRole('button',{name:/^Cerrar mensaje:/}).count())await page.getByRole('button',{name:/^Cerrar mensaje:/}).first().click();
 for(const theme of ['light','dark'])for(const width of [320,375,768,1024,1440]){
  await page.evaluate(theme=>document.documentElement.setAttribute('data-theme',theme),theme);await page.setViewportSize({width,height:1000});
  for(const section of ['SELECTION','RESULTS','ASSIGNMENT','HISTORY']){
   await page.locator(`[data-portfolio-section=${section}]`).click();await page.evaluate(()=>window.scrollTo(0,0));
   if(section==='SELECTION'){
    const assertAlignment=async()=>{
     const positions=await page.locator('.filter-group > summary').evaluateAll(rows=>rows.map(row=>{
      const title=row.querySelector('span')!.getBoundingClientRect();const count=row.querySelector('small')!.getBoundingClientRect();
      return {title:title.left,count:count.right,columns:getComputedStyle(row).gridTemplateColumns.split(' ').length};
     }));
     expect(positions).toHaveLength(6);
     for(const position of positions){expect(position.columns).toBe(3);expect(Math.abs(position.title-positions[0].title)).toBeLessThanOrEqual(1);expect(Math.abs(position.count-positions[0].count)).toBeLessThanOrEqual(1);}
    };
    await assertAlignment();
    for(const summary of await page.locator('.filter-group > summary').all())await summary.click();
    await assertAlignment();
    await page.screenshot({path:resolve(`../artifacts/portfolio-ux/${info.project.name}-${theme}-${width}-expanded.png`),fullPage:true});
    for(const summary of await page.locator('.filter-group > summary').all())await summary.click();
    await page.evaluate(()=>window.scrollTo(0,0));
   }
   expect(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
   for(const control of await page.locator('.portfolio-navigation button, .surface .button:visible').all()){const box=await control.boundingBox();if(box){expect(box.x).toBeGreaterThanOrEqual(0);expect(box.x+box.width).toBeLessThanOrEqual(width+1);}}
   await page.screenshot({path:resolve(`../artifacts/portfolio-ux/${info.project.name}-${theme}-${width}${section==='SELECTION'?'':'-'+section.toLowerCase()}.png`),fullPage:true});
  }
 }
});
test('regresión del servidor: filtros, colisiones, historial y RLS en PostgreSQL desechable',async()=>{
 const runtime=new URL(db!);runtime.username='onboarding_runtime';
 try{const result=execFileSync(process.execPath,['--import','tsx','--test','test/portfolio-management.test.ts','test/postgres-portfolio-management.test.ts'],{cwd:resolve('../backend'),env:{...env,DATABASE_URL:runtime.toString()},stdio:'pipe',timeout:60000});writeFileSync(resolve('../artifacts/portfolio-ux/backend.log'),result);}catch(error){writeFileSync(resolve('../artifacts/portfolio-ux/backend.log'),String((error as {stdout?:Buffer}).stdout));throw error;}
});
