import {test,expect} from '@playwright/test';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve} from 'node:path';
const work=process.env['ONBOARDING_E2E_WORK'];
if(!work?.startsWith('/tmp/algocredito-onboarding-e2e.'))throw Error('Disposable harness required');
const ready=JSON.parse(readFileSync(resolve(work,'ready.json'),'utf8'));
const out=resolve('../artifacts/ux-transversal-audit');mkdirSync(out,{recursive:true});
const paths=[...readFileSync('src/app/app.routes.ts','utf8').matchAll(/path:\s*'([^']+)'/g)].map(m=>'/'+m[1]).filter(p=>!p.includes(':')&&!['/**','/acceso','/recuperar-contrasena','/cambiar-clave'].includes(p));
test('auditoría observacional de rutas, temas, controles y diálogos',async({page},info)=>{
 const records:unknown[]=[],dialogs:unknown[]=[],errors:string[]=[],http:unknown[]=[];let remaining=300,reset=30;
 page.on('pageerror',e=>errors.push(e.message));page.on('response',r=>{if(!r.url().includes('/api/'))return;const h=r.headers();if(h['ratelimit-remaining']){remaining=Number(h['ratelimit-remaining']);reset=Number(h['ratelimit-reset']||30);}if(r.status()>=400)http.push({path:new URL(r.url()).pathname,status:r.status()});});
 await page.route('**/*',r=>new URL(r.request().url()).hostname==='127.0.0.1'?r.continue():r.abort());
 await page.emulateMedia({reducedMotion:'reduce'});await page.goto(ready.uiOrigin+'/acceso');await page.getByLabel(/Correo electrónico o usuario/i).fill(ready.accounts.desktop.username);await page.locator('input[name=password]').fill(ready.accounts.desktop.password);await page.getByRole('button',{name:/Entrar a mi cuenta/}).click();await page.waitForURL(/\/inicio/);
 const capture=async(name:string)=>page.screenshot({path:resolve(out,`${info.project.name}-${name}.png`),fullPage:true,animations:'disabled'});
 const measure=async()=>page.locator('main').first().evaluate(root=>{
  const visible=(e:Element)=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>0&&r.height>0&&s.visibility!=='hidden'&&s.display!=='none'&&!e.closest('[aria-hidden=true],[inert]');};
  const named=(e:Element)=>e.getAttribute('aria-label')||e.getAttribute('title')||(e.getAttribute('aria-labelledby')||'').split(' ').map(id=>document.getElementById(id)?.textContent||'').join('').trim()||('labels' in e?Array.from((e as HTMLInputElement).labels||[]).map(l=>l.textContent).join('').trim():'');
  const controls=[...root.querySelectorAll<HTMLElement>('input:not([type=hidden]),select,textarea,button')].filter(visible);
  const describe=(e:HTMLElement)=>({tag:e.tagName,name:e.getAttribute('name'),text:e.textContent?.trim().slice(0,100),placeholder:e.getAttribute('placeholder'),id:e.id});
  const scrollAncestor=(e:Element)=>{for(let p=e.parentElement;p&&p!==root;p=p.parentElement){const s=getComputedStyle(p);if(['auto','scroll'].includes(s.overflowX)&&p.scrollWidth>p.clientWidth+1)return true;}return false;};
  return {overflow:document.documentElement.scrollWidth-innerWidth,fields:controls.filter(e=>e.tagName!=='BUTTON').length,
   unlabelled:controls.filter(e=>e.tagName!=='BUTTON'&&!named(e)).map(describe),
   unnamedButtons:controls.filter(e=>e.tagName==='BUTTON'&&!named(e)&&!e.textContent?.trim()).map(describe),
   offscreen:controls.filter(e=>{const r=e.getBoundingClientRect();return (r.left< -2||r.right>innerWidth+2)&&!scrollAncestor(e);}).map(describe),
   clippedButtons:controls.filter(e=>e.tagName==='BUTTON'&&e.scrollWidth>e.clientWidth+2).map(describe),
   scrollTables:[...root.querySelectorAll<HTMLElement>('.table-wrap,.table-wrapper,.table-scroll')].filter(e=>e.scrollWidth>e.clientWidth+2).map(e=>({class:e.className,tabindex:e.getAttribute('tabindex'),role:e.getAttribute('role'),label:named(e)})),
   headings:[...root.querySelectorAll('h1,h2,h3')].filter(visible).map(e=>e.textContent?.trim()),
   alert:[...root.querySelectorAll('[role=alert]')].filter(visible).map(e=>e.textContent?.trim().slice(0,200))};
 });
 try{
 for(const path of paths){
  if(remaining<50){await page.waitForTimeout(Math.min(55,reset+1)*1000);remaining=300;}
  console.log('AUDIT',info.project.name,path);await page.setViewportSize({width:1440,height:900});
  await page.evaluate(p=>{history.pushState(null,'',p);dispatchEvent(new PopStateEvent('popstate'));},path);await page.waitForTimeout(300);
  await expect(page.locator('main').first()).toBeVisible();await expect(page.locator('main .skeleton').first()).not.toBeVisible();
  for(const width of [320,375,768,1024,1440])for(const theme of ['light','dark']){
   await page.setViewportSize({width,height:900});await page.evaluate(t=>document.documentElement.setAttribute('data-theme',t),theme);await page.evaluate(()=>new Promise<void>(d=>requestAnimationFrame(()=>requestAnimationFrame(()=>d()))));
   const result=await measure();records.push({requested:path,actual:new URL(page.url()).pathname,width,theme,...result});
   if((width===320||width===1440)&&theme==='light')await capture(`${path.replaceAll('/','_')}-${width}`);
  }
  const openers:Record<string,RegExp>={'/usuarios':/^Agregar usuario$/,'/clientes':/^Nuevo cliente$/,'/productos-prestamo':/^Nuevo producto$/,'/roles':/^Crear rol$/,'/configuracion/sucursales':/^Nueva sucursal$/,'/metas-cobro':/^Nueva meta$/,'/pagos':/^Registrar pago$/,'/empleados':/^Nuevo empleado$/};
  const pattern=openers[path];if(pattern){const trigger=page.getByRole('button',{name:pattern}).first();if(await trigger.isVisible()&&await trigger.isEnabled()){
   await trigger.focus();await trigger.click();const dialog=page.getByRole('dialog').first();await dialog.waitFor({timeout:5000});
   const label=await dialog.getAttribute('aria-labelledby');const dialogInfo={path,label,labelText:label?await page.locator('#'+label).textContent():null,ariaLabel:await dialog.getAttribute('aria-label'),focusedInside:await dialog.evaluate(e=>e.contains(document.activeElement)),frames:[] as unknown[],escapeClosed:false,focusReturned:false};
   for(const width of [320,768,1440]){await page.setViewportSize({width,height:800});dialogInfo.frames.push({width,box:await dialog.boundingBox(),...await measure()});await capture(`${path.replaceAll('/','_')}-dialog-${width}`);}
   await dialog.focus();await page.keyboard.press('Escape');await page.waitForTimeout(100);dialogInfo.escapeClosed=!(await dialog.isVisible());dialogInfo.focusReturned=await trigger.evaluate(e=>e===document.activeElement);dialogs.push(dialogInfo);
   if(await dialog.isVisible()){const close=dialog.getByRole('button',{name:/^(Cerrar|Cancelar)$/}).first();if(await close.isVisible())await close.click();}
  }else dialogs.push({path,notExercised:'No opener visible/enabled with exact expected name'});}
 }
 }finally{writeFileSync(resolve(out,`${info.project.name}-audit.json`),JSON.stringify({records,dialogs,errors,http},null,2));}
 expect(records.length).toBe(paths.length*10);
});
