import {test,expect,type Page,type Route} from '@playwright/test';
import {readFileSync,mkdirSync} from 'node:fs';
import {resolve} from 'node:path';
const work=process.env['ONBOARDING_E2E_WORK'];
if(!work?.startsWith('/tmp/algocredito-onboarding-e2e.'))throw Error('Solo harness PostgreSQL desechable.');
const ready=JSON.parse(readFileSync(resolve(work,'ready.json'),'utf8')) as {uiOrigin:string;accounts:Record<string,{username:string;password:string}>};
const out=process.env['CAPTURE_DIR']??'/tmp/algocredito-evolution/consolidation';mkdirSync(out,{recursive:true});

async function login(page:Page){
 await page.route('**/*',r=>new URL(r.request().url()).hostname==='127.0.0.1'?r.continue():r.abort());
 await page.emulateMedia({reducedMotion:'reduce'});
 await page.goto(ready.uiOrigin+'/acceso');await page.getByLabel(/Correo electrónico o usuario/i).fill(ready.accounts.desktop.username);await page.locator('input[name="password"]').fill(ready.accounts.desktop.password);await page.getByRole('button',{name:/Iniciar sesión/i}).click();await page.waitForURL(u=>!u.pathname.startsWith('/acceso'));
}
async function nav(page:Page,path:string){await page.evaluate(p=>{history.pushState(null,'',p);dispatchEvent(new PopStateEvent('popstate'));},path);await page.locator('main').first().waitFor();await page.waitForTimeout(600);}

test('Cobranza respeta Tabla y permite llegar a las acciones sin desbordar la página',async({page,browserName})=>{
 await login(page);
 for(const width of [390,768,1280,1440]){
  await page.setViewportSize({width,height:900});await nav(page,'/cobranza');
  const tableView=page.getByRole('button',{name:'Ver la cartera en tabla comparable',exact:true});
  const cardsView=page.getByRole('button',{name:'Ver la cartera en fichas',exact:true});
  await cardsView.click();
  await expect(page.locator('.collections-grid article').first()).toBeVisible();
  await tableView.click();
  await expect(tableView).toHaveAttribute('aria-pressed','true');
  const table=page.locator('.collections-table');
  await expect(table.getByRole('columnheader',{name:'TOTAL VENCIDO'})).toBeVisible();

  const scrolls=await table.evaluate(section=>section.scrollWidth>section.clientWidth+1);
  if(width<1440){
   expect(scrolls).toBe(true);
   await expect(page.getByText(/Desplaza la tabla horizontalmente/)).toBeVisible();
   await expect(table).toHaveAttribute('tabindex','0');
   await table.focus();
   await page.keyboard.press('ArrowRight');
   await expect.poll(()=>table.evaluate(section=>section.scrollLeft)).toBeGreaterThan(0);
  }
  const history=table.getByRole('button',{name:'Historial y compromisos',exact:true}).first();
  await history.scrollIntoViewIfNeeded();
  await expect(history).toBeInViewport();
  const issues=await table.evaluate(section=>{
   const problems:string[]=[];
   if(document.documentElement.scrollWidth>innerWidth+1)problems.push('desborde de página');
   const container=section.getBoundingClientRect();
   for(const cell of section.querySelectorAll('th,td')){
    if(getComputedStyle(cell).position==='sticky')problems.push('celda fija');
    const rect=cell.getBoundingClientRect();
    const x=rect.left+rect.width/2,y=rect.top+rect.height/2;
    if(cell.tagName==='TH' && x>container.left && x<container.right){
     const hit=document.elementFromPoint(x,y);
     if(hit&&!cell.contains(hit))problems.push('encabezado tapado');
    }
   }
   for(const button of section.querySelectorAll('.button')){
    if(button.scrollWidth>button.clientWidth+1)problems.push('botón recortado');
   }
   return problems;
  });
  expect(issues,`${browserName} ${width}px`).toEqual([]);
  await page.screenshot({path:resolve(out,`${browserName}-cobranza-${width}.png`),fullPage:true});
 }
});

test('Cobranza retira las acciones de la consulta anterior y reintenta el filtro aplicado', async ({ page }) => {
  await login(page);
  await nav(page, '/cobranza');
  const rows = page.locator('.collections-table tbody tr');
  await expect(rows.first()).toBeVisible();

  const delinquency = '**/api/collections/delinquency?**';
  const failure = (route: Route) =>
    route.fulfill({ status: 503, json: { message: 'Consulta simulada no disponible.' } });
  await page.route(delinquency, failure);
  await page.getByRole('button', { name: 'Vencen hoy', exact: true }).click();
  await expect(page.getByText('No pudimos cargar la cartera', { exact: true })).toBeVisible();
  await expect(rows).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Gestionar', exact: true })).toHaveCount(0);

  await page.unroute(delinquency, failure);
  const response = page.waitForResponse((item) => {
    const url = new URL(item.url());
    return url.pathname === '/api/collections/delinquency'
      && url.searchParams.get('status') === 'TODAY' && item.ok();
  });
  await page.getByRole('button', { name: 'Reintentar', exact: true }).click();
  await response;
  await expect(page.getByText('No pudimos cargar la cartera', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Vencen hoy', exact: true })).toHaveAttribute('aria-pressed', 'true');
});

test('Cuentas: filtros alineados en escritorio y apilados en móvil',async({page,browserName})=>{
 await login(page);
 for(const width of [1440,768,390]){
  await page.setViewportSize({width,height:900});await nav(page,'/cuentas');
  const form=page.locator('form.accounts-filters');await form.waitFor();
  await page.screenshot({path:resolve(out,`${browserName}-cuentas-${width}.png`)});
  const boxes=await form.evaluate(f=>[...f.querySelectorAll<HTMLElement>('.search-box, select, button')].map(el=>{const r=el.getBoundingClientRect();return {el:el.tagName+'.'+el.className,top:Math.round(r.top),h:Math.round(r.height),right:r.right,left:r.left};}));
  const formBox=await form.boundingBox();
  for(const b of boxes){expect(b.right).toBeLessThanOrEqual(formBox!.x+formBox!.width+1);expect(b.left).toBeGreaterThanOrEqual(formBox!.x-1);expect(b.h).toBeGreaterThanOrEqual(width<=900?44:42);}
  if(width===1440)expect(new Set(boxes.map(b=>Math.round(b.top/2))).size,'una sola fila '+JSON.stringify(boxes)).toBe(1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);

 }
 // En tableta y móvil Buscar comparte fila con el último selector.
 const align=await page.evaluate(()=>{const b=document.querySelector('.accounts-filters .button')!.getBoundingClientRect(),a=document.querySelector('#accounts-activity')!.getBoundingClientRect();return Math.abs(b.top-a.top);});
 expect(align).toBeLessThan(3);
 // Persistencia: estado elegido se conserva al volver.
 await page.setViewportSize({width:1440,height:900});
 await page.locator('#accounts-status').selectOption('ACTIVE');
 await page.locator('#accounts-search').fill('AHO');await page.getByRole('button',{name:'Buscar',exact:true}).click();
 await nav(page,'/clientes');await nav(page,'/cuentas');
 await expect(page.locator('#accounts-status')).toHaveValue('ACTIVE');
 await expect(page.locator('#accounts-search')).toHaveValue('AHO');
});

test('Plan de cuentas: abre plegado, expande, busca y conserva la expansión',async({page,browserName})=>{
 await login(page);await page.setViewportSize({width:1440,height:900});
 await nav(page,'/contabilidad');
 const rows=page.locator('table.chart-table tbody tr');await rows.first().waitFor();
 const initial=await rows.count();expect(initial,'pocas filas al abrir').toBeLessThan(40);
 const firstGroup=page.locator('table.chart-table button.chart-toggle[aria-expanded="false"]').first();
 const label=(await firstGroup.getAttribute('aria-label'))!;const code=label.replace('Expandir ','');
 const hidden=Number(await firstGroup.locator('xpath=ancestor::tr').locator('.chart-hidden-count').innerText());expect(hidden).toBeGreaterThan(0);
 await firstGroup.focus();await page.keyboard.press('Enter');
 await expect(page.getByRole('button',{name:'Contraer '+code,exact:true})).toHaveAttribute('aria-expanded','true');
 expect(await rows.count()).toBeGreaterThan(initial);
 const expanded=await rows.count();
 await page.locator('input.chart-search').fill('Caja');
 await expect(rows.filter({hasText:'Caja'}).first()).toBeVisible();
 await page.locator('input.chart-search').fill('');
 await nav(page,'/clientes');await nav(page,'/contabilidad');await rows.first().waitFor();
 expect(await rows.count(),'expansión conservada').toBe(expanded);
 await page.getByRole('button',{name:'Contraer todo',exact:true}).click();
 expect(await rows.count()).toBeLessThan(10);
 await page.getByRole('button',{name:'Expandir todo',exact:true}).click();
 expect(await rows.count()).toBeGreaterThan(expanded);
 await page.getByRole('button',{name:'Contraer todo',exact:true}).click();
 for(const width of [1440,768,390]){
  await page.setViewportSize({width,height:900});
  const clipped=await page.locator('.chart-actions').evaluate(bar=>{const box=bar.closest('.surface')!.getBoundingClientRect();return [...bar.querySelectorAll<HTMLElement>('input,button')].filter(el=>{const r=el.getBoundingClientRect();return r.right>box.right+1||el.scrollWidth>el.clientWidth+1;}).map(el=>el.textContent?.trim()||el.tagName);});
  expect(clipped,`${width}px`).toEqual([]);
  await page.locator('.chart-actions').screenshot({path:resolve(out,`${browserName}-plan-acciones-${width}.png`)});
 }
 await page.screenshot({path:resolve(out,`${browserName}-plan-cuentas.png`)});
});

test('Usuarios y Auditoría conservan su consulta al volver',async({page})=>{
 await login(page);await page.setViewportSize({width:1440,height:900});
 await nav(page,'/usuarios');
 await page.getByPlaceholder(/Buscar por nombre, correo, usuario, rol o sucursal/).fill('Cajera');
 await page.getByRole('button',{name:'Activos',exact:true}).click();
 await nav(page,'/clientes');await nav(page,'/usuarios');
 await expect(page.getByPlaceholder(/Buscar por nombre, correo, usuario, rol o sucursal/)).toHaveValue('Cajera');
 await expect(page.getByRole('button',{name:'Activos',exact:true})).toHaveAttribute('aria-pressed','true');
 await nav(page,'/auditoria');
 const search=page.locator('#audit-search-query');await search.fill('LOGIN');await search.press('Enter');
 await nav(page,'/clientes');await nav(page,'/auditoria');
 await expect(page.locator('#audit-search-query')).toHaveValue('LOGIN');
 // Un enlace con búsqueda explícita prevalece sobre lo recordado.
 await nav(page,'/clientes');await nav(page,'/auditoria?search=PAYMENT');
 await expect(page.locator('#audit-search-query')).toHaveValue('PAYMENT');
});


test('Pagos, Cobranza y Empleados restauran la búsqueda al volver', async ({page}) => {
 await login(page);
 for (const list of [
   {route:'/pagos', label:'Buscar recibo, cliente o préstamo', value:'REC-sintético', endpoint:'/api/payments'},
   {route:'/cobranza', label:'Buscar por cliente, número de préstamo o teléfono', value:'Cartera sintética', endpoint:'/api/collections/delinquency'},
   {route:'/empleados', label:'Buscar empleados', value:'Empleado sintético', endpoint:'/api/employees'},
 ]) {
   await nav(page,list.route);
   const input = page.getByLabel(list.label,{exact:true});
   const searched = page.waitForResponse(response => {
     const url = new URL(response.url());
     return url.pathname === list.endpoint && [...url.searchParams.values()].includes(list.value);
   }, {timeout:10000});
   await input.fill(list.value);
   await searched;
   await nav(page,'/clientes');
   await nav(page,list.route);
   await expect(page.getByLabel(list.label,{exact:true})).toHaveValue(list.value);
 }
 await nav(page,'/clientes');
 await nav(page,'/cobranza?buscar=Enlace&filtro=vencidas');
 await expect(page.getByLabel('Buscar por cliente, número de préstamo o teléfono',{exact:true})).toHaveValue('Enlace');
 await expect(page.getByRole('button',{name:'Vencidos',exact:true})).toHaveAttribute('aria-pressed','true');
});
