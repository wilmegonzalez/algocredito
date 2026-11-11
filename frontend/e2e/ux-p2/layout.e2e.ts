import {test,expect} from '@playwright/test';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve} from 'node:path';
import pg from 'pg';
import {seedTenant,purgeTenant,type E2ETenant} from '../seed';
const work=process.env['ONBOARDING_E2E_WORK'];if(!work?.startsWith('/tmp/algocredito-onboarding-e2e.'))throw Error('Disposable harness required');
const ready=JSON.parse(readFileSync(resolve(work,'ready.json'),'utf8'));const db=process.env['APP_E2E_DISPOSABLE_DATABASE_URL']!;if(!/^postgresql:\/\/[^@]+@127\.0\.0\.1:\d+\/onboarding_e2e_test$/.test(db))throw Error('Disposable database required');
const branch='Sucursal de Servicios Cooperativos de Santo Domingo y la Región Metropolitana Norte';const company='Institución Cooperativa de Servicios Financieros y Desarrollo Comunitario Regional';
const out=resolve('../artifacts/ux-p2');mkdirSync(out,{recursive:true});let tenant:E2ETenant;
test.beforeAll(async()=>{tenant=await seedTenant();const pool=new pg.Pool({connectionString:db});try{await pool.query('UPDATE branches SET name=$1 WHERE id=$2 AND tenant_id=$3',[branch,tenant.branchId,tenant.tenantId]);await pool.query('UPDATE organizations SET name=$1 WHERE id=$2',[company,tenant.tenantId]);}finally{await pool.end();}});
test.afterAll(async()=>{await purgeTenant(tenant.tenantId);});
test.beforeEach(async({page})=>{await page.emulateMedia({reducedMotion:'reduce'});await page.route('**/*',r=>new URL(r.request().url()).hostname==='127.0.0.1'?r.continue():r.abort());await page.goto(ready.uiOrigin+'/acceso');await page.getByLabel(/Correo electrónico o usuario/).fill(tenant.username);await page.locator('input[name=password]').fill(tenant.password);await page.getByRole('button',{name:/Entrar a mi cuenta/}).click();await page.waitForURL(/\/inicio/);});
test('cabecera: etiquetas, valores largos, temas, ocho anchos y zoom CSS 200%',async({page},info)=>{
 const records:unknown[]=[];
 for(const zoom of [1,2])for(const width of [960,320,375,768,1024,1200,1280,1440])for(const theme of ['light','dark']){
  await page.setViewportSize({width,height:900});await page.evaluate(({zoom,theme})=>{document.documentElement.style.zoom=String(zoom);document.documentElement.setAttribute('data-theme',theme);},{zoom,theme});await page.evaluate(()=>new Promise<void>(d=>requestAnimationFrame(()=>requestAnimationFrame(()=>d()))));
  const parts=await page.locator('.context-chip .context-part').evaluateAll(es=>es.map(e=>{const r=e.getBoundingClientRect(),label=e.querySelector('small')!,s=getComputedStyle(label),range=document.createRange();range.selectNodeContents(label);const text=range.getBoundingClientRect(),box=label.getBoundingClientRect();return {left:r.left,right:r.right,width:r.width,textRight:text.right,labelRight:box.right,clipped:s.overflowX!=='visible',full:e.textContent};}));
  await page.screenshot({path:resolve(out,`${process.env['UX_P2_RED']==='1'?'red':'green'}-${info.project.name}-${width}-${theme}-${zoom}.png`),fullPage:false,timeout:15000});
  for(let i=0;i<parts.length-1;i++)if(parts[i].width>0){const paintedRight=parts[i].clipped?Math.min(parts[i].textRight,parts[i].labelRight):parts[i].textRight;expect(paintedRight).toBeLessThanOrEqual(parts[i+1].left+1);}
  if(await page.locator('.context-chip').isVisible()){const full=await page.locator('.context-chip').getAttribute('title');await expect(page.locator('.context-chip')).toHaveAccessibleName(full!);}
  for(const control of await page.locator('.topbar button:visible,.topbar input:visible,.topbar select:visible').all()){const box=await control.boundingBox();if(box){expect(box.x).toBeGreaterThanOrEqual(-1);expect(box.x+box.width,await control.evaluate(e=>e.tagName+'#'+e.id)+` width=${width} zoom=${zoom}`).toBeLessThanOrEqual(width+1);}}
  records.push({width,zoom,theme,parts});
 }
 // Segundo contexto real: una sucursal elegida por el selector oficial, con nombre extenso.
 const pool=new pg.Pool({connectionString:db});try{await pool.query("INSERT INTO branches(tenant_id,code,name,currency,timezone,is_main,status) SELECT tenant_id,'UXP2','Sucursal de apoyo',currency,timezone,false,'ACTIVE' FROM branches WHERE id=$1",[tenant.branchId]);}finally{await pool.end();}
 await page.evaluate(()=>document.documentElement.style.removeProperty('zoom'));await page.reload();await page.locator('.branch-picker select').selectOption(tenant.branchId);
 await expect(page.locator('.branch-picker select option:checked')).toHaveText(branch+' · Principal');
 await expect(page.locator('.workspace-copy strong')).toHaveAttribute('title',company);
 for(const width of [960,1200,1440]){await page.setViewportSize({width,height:900});const box=await page.locator('.branch-picker').boundingBox();expect(box!.x+box!.width).toBeLessThanOrEqual(width+1);await page.screenshot({path:resolve(out,`${info.project.name}-long-branch-${width}.png`),fullPage:false});}
 writeFileSync(resolve(out,`${info.project.name}-header.json`),JSON.stringify(records,null,2));
});
test('tablas reales: Tab, nombre del encabezado, flechas y salida de foco',async({page},info)=>{
 await page.evaluate(()=>{history.pushState(null,'','/reportes/resumen');dispatchEvent(new PopStateEvent('popstate'));});await expect(page.locator('main h1')).toBeVisible();
 const records:unknown[]=[];
 for(const zoom of [1,2])for(const width of [320,375,768,960,1024,1200,1280,1440])for(const theme of ['light','dark']){
  await page.setViewportSize({width,height:900});await page.evaluate(({zoom,theme})=>{document.documentElement.style.zoom=String(zoom);document.documentElement.setAttribute('data-theme',theme);},{zoom,theme});
  const table=page.locator('.table-wrap').filter({has:page.locator('table')}).first();await expect(table).toBeVisible();
  const overflow=await table.evaluate(e=>e.scrollWidth>e.clientWidth+1);await expect(table).toHaveAttribute('tabindex',overflow?'0':'-1');
  if(overflow){await expect(table).toHaveAttribute('role','region');await expect(table).toHaveAccessibleName('Flujo de caja');
   // Start at a real preceding tab stop, then reach the region using native Tab.
   await table.evaluate(e=>{const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_ELEMENT);let previous:HTMLElement|null=null;while(walker.nextNode()){const n=walker.currentNode as HTMLElement;if(n===e)break;if(n.tabIndex>=0&&n.offsetWidth>0&&n.offsetHeight>0&&!n.closest('[inert]'))previous=n;}previous?.focus();});
   await page.keyboard.press('Tab');await expect(table).toBeFocused();await table.evaluate(e=>e.scrollLeft=0);await page.keyboard.press('ArrowRight');await expect.poll(()=>table.evaluate(e=>e.scrollLeft)).toBeGreaterThan(0);await page.keyboard.press('Tab');await expect(table).not.toBeFocused();
  }
  records.push({width,zoom,theme,overflow});
 }
 // Fixture de presentación sin contratos/datos financieros: comprobar también el estado sin scroll.
 await page.evaluate(()=>{const fixture=document.createElement('section');fixture.id='p2-resize-fixture';fixture.innerHTML='<h2>Tabla de comprobación responsive</h2><button id="p2-before">Antes</button><div class="table-scroll" id="p2-region" style="width:200px;overflow-x:auto;max-width:100%"><table style="width:800px"><tr><td>Dato sintético</td></tr></table></div><input id="p2-after" aria-label="Después de la tabla">';document.querySelector('main')!.appendChild(fixture);});
 const dynamic=page.locator('#p2-region');await expect(dynamic).toHaveAttribute('tabindex','0');await expect(dynamic).toHaveAccessibleName('Tabla de comprobación responsive');
 await page.locator('#p2-before').focus();await page.keyboard.press('Tab');await expect(dynamic).toBeFocused();
 await dynamic.locator('table').evaluate(e=>{e.style.width='40px';e.style.minWidth='0';});await expect(dynamic).toHaveAttribute('tabindex','-1');await expect(dynamic).not.toHaveAttribute('role','region');
 await page.locator('#p2-before').focus();await page.keyboard.press('Tab');await expect(page.locator('#p2-after')).toBeFocused();
 records.push({dynamicResize:true,tabSkippedWithoutOverflow:true});await page.locator('#p2-resize-fixture').evaluate(e=>e.remove());
 writeFileSync(resolve(out,`${info.project.name}-tables.json`),JSON.stringify(records,null,2));
});
