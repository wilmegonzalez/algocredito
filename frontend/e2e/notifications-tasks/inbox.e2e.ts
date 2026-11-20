import {test,expect,type Page,type Route} from '@playwright/test';
import {readFileSync,mkdirSync} from 'node:fs';
import {resolve} from 'node:path';

/*
 * Notificaciones y «Mis tareas» contra API y PostgreSQL desechables (datos
 * sintéticos). Una respuesta lenta de la bandeja o del filtro anterior no puede
 * pintar la lista vigente, y el icono y la bandeja dicen lo mismo.
 */
const work=process.env['ONBOARDING_E2E_WORK'];
if(!work?.startsWith('/tmp/algocredito-onboarding-e2e.'))throw Error('Solo harness PostgreSQL desechable.');
const ready=JSON.parse(readFileSync(resolve(work,'ready.json'),'utf8')) as {uiOrigin:string;accounts:Record<string,{username:string;password:string}>};
const out=process.env['CAPTURE_DIR']??'/tmp/algocredito-notifications';mkdirSync(out,{recursive:true});

async function login(page:Page){
 await page.route('**/*',r=>new URL(r.request().url()).hostname==='127.0.0.1'?r.continue():r.abort());
 await page.emulateMedia({reducedMotion:'reduce'});
 await page.goto(ready.uiOrigin+'/acceso');
 await page.getByLabel(/Correo electrónico o usuario/i).fill(ready.accounts.desktop.username);
 await page.locator('input[name="password"]').fill(ready.accounts.desktop.password);
 await page.getByRole('button',{name:/Iniciar sesión/i}).click();
 await page.waitForURL(u=>!u.pathname.startsWith('/acceso'));
}
async function nav(page:Page,path:string){
 await page.evaluate(p=>{history.pushState(null,'',p);dispatchEvent(new PopStateEvent('popstate'));},path);
 await page.locator('main').first().waitFor();
}
/**
 * Retiene la primera petición que cumpla `match` hasta llamar a `release`.
 * La respuesta real del servidor se entrega con una fila marcada añadida por
 * `mark`: si la pantalla no canceló la petición, esa fila aparecería.
 */
async function holdFirst(page:Page,match:(url:URL)=>boolean,mark:(body:any)=>void){
 let release!:()=>void;const gate=new Promise<void>(r=>{release=r;});let held=false;
 const handler=async(route:Route)=>{
  const url=new URL(route.request().url());
  if(held||!match(url))return route.fallback();
  held=true;
  const response=await route.fetch();
  const body=await response.json();mark(body);
  await gate;
  // Si la pantalla la canceló, el navegador ya la abortó: no hay nada que entregar.
  await route.fulfill({response,json:body}).catch(()=>undefined);
 };
 await page.route('**/api/**',handler);
 return {release:()=>release(),get held(){return held;}};
}

test('Notificaciones: la bandeja vigente gana a una respuesta tardía y el icono coincide con la lista',async({page})=>{
 const firstCount=page.waitForResponse(r=>r.url().includes('/notifications/unread-count')&&r.ok(),{timeout:60_000});
 await login(page);
 const counts=await firstCount.then(r=>r.json()) as {unreadCount:number;actionCount:number};
 const slow=await holdFirst(page,u=>u.pathname.endsWith('/notifications')&&!u.searchParams.has('category')&&u.searchParams.get('limit')==='20',
  body=>{body.items.unshift({id:'00000000-0000-4000-8000-000000000001',eventType:'PAYMENT_RECEIVED',category:'INFO',title:'Respuesta tardía',body:'x',metadata:{},createdAt:new Date().toISOString()});});
 await nav(page,'/notificaciones');
 await expect.poll(()=>slow.held).toBe(true);
 const main=page.getByRole('main');
 const action=page.waitForResponse(r=>r.url().includes('/notifications?')&&r.url().includes('category=ACTION'));
 await main.getByRole('button',{name:'Requiere tu acción'}).click();
 const actionBody=await (await action).json() as {items:Array<{title:string;category:string}>;actionCount:number;unreadCount:number};
 slow.release();
 await expect(main.getByRole('button',{name:'Requiere tu acción'})).toHaveAttribute('aria-pressed','true');
 await expect(main.locator('.skeleton')).toHaveCount(0);
 // Solo lo de la bandeja de acción: ni un aviso informativo de la respuesta tardía.
 const rows=main.locator('.notification-item');
 await expect(rows).toHaveCount(actionBody.items.length);
 for(const item of actionBody.items)expect(item.category).toBe('ACTION');
 await expect(main.getByText('Respuesta tardía')).toHaveCount(0);
 if(!actionBody.items.length)await expect(main.getByText('Nada pendiente de tu parte')).toBeVisible();
 // El icono y la bandeja cuentan lo mismo que pide acción.
 expect(actionBody.actionCount).toBe(counts.actionCount);
 const badge=page.locator('.notification-count');
 if(actionBody.actionCount>0)await expect(badge).toHaveText(actionBody.actionCount>99?'99+':String(actionBody.actionCount));
 else await expect(badge).toHaveCount(0);
 await page.screenshot({path:resolve(out,'notifications-action.png'),fullPage:true});

 // El menú del icono: abrir y cerrar rápido no deja una lista vieja.
 const bell=page.getByRole('button',{name:'Abrir notificaciones'});
 const slowBell=await holdFirst(page,u=>u.pathname.endsWith('/notifications')&&u.searchParams.get('limit')==='8',
  body=>{body.items.unshift({id:'00000000-0000-4000-8000-000000000002',eventType:'PAYMENT_RECEIVED',category:'INFO',title:'Vista previa tardía',body:'x',metadata:{},createdAt:new Date().toISOString()});});
 await bell.click();
 await expect.poll(()=>slowBell.held).toBe(true);
 await bell.click();
 await expect(bell).toHaveAttribute('aria-expanded','false');
 const second=page.waitForResponse(r=>r.url().includes('/notifications?')&&r.url().includes('limit=8'));
 await bell.click();
 await second;
 slowBell.release();
 await page.waitForTimeout(300);
 await expect(page.locator('.notification-menu .notification-state').or(page.locator('.notification-preview > button').first())).toBeVisible();
 await expect(page.locator('.notification-menu')).not.toContainText('Cargando');
 await expect(page.locator('.notification-menu')).not.toContainText('Vista previa tardía');
 await page.keyboard.press('Escape');
 await expect(page.locator('.notification-menu')).toHaveCount(0);
});

test('Mis tareas: el filtro vigente gana a una respuesta tardía, en escritorio y móvil',async({page})=>{
 await login(page);
 for(const width of [1440,390]){
  await page.setViewportSize({width,height:900});
  const slow=await holdFirst(page,u=>u.pathname.endsWith('/tasks')&&u.searchParams.get('filter')==='ALL',
   body=>{body.items.unshift({id:'LATE:1',code:'LATE',kindLabel:'Tarea tardía',title:'Respuesta tardía',subtitle:null,entityKind:'LOAN',entityId:'1',clientName:null,loanNumber:null,branchName:null,priority:'NORMAL',dueDate:null,daysOverdue:null,status:'PENDING',amount:null,currency:null,action:{label:'Ver',route:'/prestamos'},requiresAction:true});});
  await nav(page,'/mis-tareas');
  await expect.poll(()=>slow.held).toBe(true);
  const main=page.getByRole('main');
  const overdue=page.waitForResponse(r=>r.url().includes('/tasks?')&&r.url().includes('filter=OVERDUE'));
  await main.getByRole('button',{name:/^Vencidas/}).click();
  const body=await (await overdue).json() as {items:Array<{status:string}>;filter:string};
  slow.release();
  expect(body.filter).toBe('OVERDUE');
  await expect(main.getByRole('button',{name:/^Vencidas/})).toHaveAttribute('aria-pressed','true');
  await expect(main.locator('.skeleton')).toHaveCount(0);
  await expect(main.locator('.task-row')).toHaveCount(body.items.length);
  for(const row of await main.locator('.task-row').all())await expect(row).toHaveAttribute('data-status','OVERDUE');
  if(!body.items.length)await expect(main.getByText('Nada vencido')).toBeVisible();
  await expect(main.getByText('Respuesta tardía')).toHaveCount(0);
  const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  await page.screenshot({path:resolve(out,`tasks-overdue-${width}.png`),fullPage:true});
  await page.unrouteAll({behavior:'ignoreErrors'});
  await page.route('**/*',r=>new URL(r.request().url()).hostname==='127.0.0.1'?r.continue():r.abort());
  await nav(page,'/inicio');
 }
});
