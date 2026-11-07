import {test,expect,type Page} from '@playwright/test';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve} from 'node:path';
const work=process.env['ONBOARDING_E2E_WORK'];
if(!work?.startsWith('/tmp/algocredito-onboarding-e2e.'))throw Error('Solo harness PostgreSQL desechable.');
const ready=JSON.parse(readFileSync(resolve(work,'ready.json'),'utf8')) as {uiOrigin:string;accounts:Record<string,{username:string;password:string;accounts160?:{clientId:string;loan?:{loanId:string};integration?:{accountId:string}}}>};
const phase=process.env['VISUAL_PHASE']??'after';
const output=resolve('../artifacts/visual-modernization',phase);mkdirSync(output,{recursive:true});
const source=readFileSync(resolve('src/app/app.routes.ts'),'utf8');
const routes=[...source.matchAll(/path:\s*'([^']+)'/g)].map(m=>'/'+m[1]).filter(p=>!p.includes(':')&&!['/**','/acceso','/recuperar-contrasena','/cambiar-clave','/configuracion/notificaciones'].includes(p));
async function settle(page:Page){await page.locator('main').first().waitFor();await expect(page.locator('main .skeleton').first()).not.toBeVisible();await page.evaluate(async()=>{await document.fonts.ready;await new Promise<void>(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done())));});}
async function navigate(page:Page,path:string){
 const link=page.locator(`.sidebar a[href="${path}"]`).first();
 if(await link.count()){
  const open=page.getByRole('button',{name:'Abrir menú',exact:true});if(await open.isVisible()&&!/mobile-open/.test(await page.locator('.sidebar').getAttribute('class')??''))await open.click();
  const group=link.locator('xpath=ancestor::*[starts-with(@id,"nav-group-")]').first();
  if(await group.count()){const id=await group.getAttribute('id');const toggle=page.locator(`.sidebar button[aria-controls="${id}"]`);if(await toggle.count()&&await toggle.getAttribute('aria-expanded')==='false')await toggle.click();}
  await link.click();
 }else {await page.evaluate(path=>{history.pushState(null,'',path);dispatchEvent(new PopStateEvent('popstate'));},path);}
 await settle(page);
}
async function inspect(page:Page){return page.locator('main').first().evaluate(root=>{
 const issues:string[]=[];if(document.querySelectorAll('main').length!==1)issues.push('main-landmark-count');const visible=(el:Element)=>{const r=el.getBoundingClientRect(),s=getComputedStyle(el);return r.width>0&&r.height>0&&s.visibility!=='hidden'&&s.display!=='none';};
 const scrollParent=(el:Element)=>{for(let p=el.parentElement;p&&p!==root;p=p.parentElement)if(['auto','scroll'].includes(getComputedStyle(p).overflowX)&&p.scrollWidth>p.clientWidth+1)return true;return false;};
 if(document.documentElement.scrollWidth>innerWidth+1)issues.push('document-overflow');
 for(const el of root.querySelectorAll<HTMLElement>('button,.button,input:not([type="hidden"]),select,textarea')){
  if(!visible(el)||el.closest('[inert]'))continue;const r=el.getBoundingClientRect(),s=getComputedStyle(el),label=(el.getAttribute('aria-label')||el.textContent||el.getAttribute('name')||el.tagName).trim().slice(0,70);
  if((r.right>innerWidth+2||r.left< -2)&&!scrollParent(el))issues.push('offscreen:'+label);
  if(el.matches('button,.button')&&el.textContent?.trim()){
   if(r.width<32&&el.textContent.trim().length>3&&!el.querySelector('svg'))issues.push('compressed:'+label);
   if(s.writingMode!=='horizontal-tb')issues.push('vertical:'+label);
   const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);for(let node=walker.nextNode();node;node=walker.nextNode()){const match=node.textContent?.match(/[A-Za-zÁÉÍÓÚáéíóúÑñ]{4,}/);if(!match||match.index===undefined)continue;const tops=new Set<number>();for(let i=0;i<4;i++){const range=document.createRange();range.setStart(node,match.index+i);range.setEnd(node,match.index+i+1);tops.add(Math.round(range.getBoundingClientRect().top));}if(tops.size>1)issues.push('word-stacked:'+label);break;}
   if(el.scrollWidth>el.clientWidth+2)issues.push('button-clipped:'+label);
  }
 }
 return [...new Set(issues)];
});}
test('inventario de rutas reales, controles, temas y resoluciones',async({page,browserName})=>{
 const records:unknown[]=[];const problems:string[]=[];const errors:string[]=[];const rateErrors:string[]=[];let remaining=300,reset=60;page.on('response',r=>{const h=r.headers();if(h['ratelimit-remaining']!==undefined){remaining=Number(h['ratelimit-remaining']);reset=Number(h['ratelimit-reset']??60);}if(r.status()===429)rateErrors.push(new URL(r.url()).pathname);});page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/*',r=>new URL(r.request().url()).hostname==='127.0.0.1'?r.continue():r.abort());
 await page.emulateMedia({reducedMotion:'reduce'});
 await page.goto(ready.uiOrigin+'/acceso');await page.getByLabel(/Correo electrónico o usuario/i).fill(ready.accounts.desktop.username);await page.locator('input[name="password"]').fill(ready.accounts.desktop.password);await page.getByRole('button',{name:/Entrar a mi cuenta/i}).click();await page.waitForURL(/\/inicio/);
 const seed=ready.accounts.desktop.accounts160;const detailRoutes=seed?[`/clientes/${seed.clientId}`,...(seed.loan?[`/prestamos/${seed.loan.loanId}`,`/prestamos/${seed.loan.loanId}/operaciones`]:[]),...(seed.integration?[`/cuentas/${seed.integration.accountId}`]:[])]:[];
 for(const path of [...routes,...detailRoutes].filter(p=>!process.env['VISUAL_PATH_FILTER']||p===process.env['VISUAL_PATH_FILTER'])){
  await page.setViewportSize({width:1440,height:1000});
  if(remaining<40){await page.waitForTimeout(Math.min(60,reset+1)*1000);remaining=300;}console.log('VISIT',path);await navigate(page,path);
  for(const width of phase==='before'?[320,1440]:[320,375,768,1024,1440]){
   await page.setViewportSize({width,height:1000});
   for(const theme of ['light','dark'] as const){await page.emulateMedia({colorScheme:theme});await page.evaluate(async()=>{await new Promise<void>(d=>requestAnimationFrame(()=>d()));const running=document.getAnimations().filter(a=>a.playState==='running'&&a.playbackRate!==0&&Number.isFinite(a.effect?.getComputedTiming().endTime));await Promise.race([Promise.allSettled(running.map(a=>a.finished)),new Promise<void>(d=>setTimeout(d,500))]);getComputedStyle(document.documentElement).color;});
    const issues=await inspect(page);const unlabelled=await page.locator('main').first().evaluate(el=>[...el.querySelectorAll<HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement>('input:not([type=hidden]),select,textarea')].filter(c=>c.getBoundingClientRect().width>0&&!c.disabled&&!c.labels?.length&&!c.getAttribute('aria-label')&&!c.getAttribute('aria-labelledby')&&!c.getAttribute('title')).map(c=>({tag:c.tagName,name:c.name,placeholder:c.getAttribute('placeholder')})));const headings=await page.locator('main').first().evaluate(el=>({theme:document.documentElement.dataset['theme'],accent:getComputedStyle(el).getPropertyValue('--text-accent-deep'),headings:[...el.querySelectorAll('h1,h2,h3')].slice(0,5).map(e=>({text:e.textContent?.slice(0,40),color:getComputedStyle(e).color,bg:getComputedStyle(e.parentElement!).backgroundColor}))}));records.push({path,headings,unlabelled,actual:new URL(page.url()).pathname,width,theme,issues});problems.push(...issues.map(i=>`${width}/${theme}/${path}:${i}`),...unlabelled.map(c=>`${width}/${theme}/${path}:unlabelled:${c.name||c.tag}`));
    if(['/configuracion/cuentas','/clientes','/usuarios','/configuracion/empresa','/configuracion/comunicaciones','/productos-prestamo'].includes(path)&&[320,1440].includes(width))await page.screenshot({path:resolve(output,`${browserName}-${width}-${path.replaceAll('/','_')}-${theme}.png`),fullPage:true});
   }
  }
 }
 writeFileSync(resolve(output,`${browserName}-coverage.json`),JSON.stringify({records,problems,errors,rateErrors},null,2));
 if(phase==='before'){console.log(JSON.stringify({browser:browserName,phase,visits:records.length,issues:problems.length,examples:problems.slice(0,15)}));return;}
 await navigate(page,'/usuarios');
 const action=page.locator('main .row-menu-trigger').first();if(await action.count()){await action.focus();await page.keyboard.press('Enter');const menu=page.locator('.row-menu-list:visible');await expect(menu).toBeVisible();const box=await menu.boundingBox();expect(box!.x).toBeGreaterThanOrEqual(0);expect(box!.x+box!.width).toBeLessThanOrEqual(page.viewportSize()!.width);await expect(menu.locator('button:not(:disabled)').first()).toBeFocused();await page.keyboard.press('ArrowDown');await page.keyboard.press('Home');await expect(menu.locator('button:not(:disabled)').first()).toBeFocused();await page.keyboard.press('Escape');await expect(menu).toHaveCount(0);await expect(action).toBeFocused();}
 await page.getByRole('button',{name:'Agregar usuario',exact:true}).click();const dialog=page.getByRole('dialog').first();await expect(dialog).toBeVisible();const select=dialog.locator('select').first();await expect(select).toBeVisible();const initialSelection=await select.inputValue();await select.focus();await page.keyboard.press('Home');await page.keyboard.press('ArrowDown');await page.keyboard.press('Tab');await expect(select).not.toBeFocused();await select.selectOption(initialSelection);
 for(const width of [320,375,768,1024,1440]){await page.setViewportSize({width,height:800});const box=await dialog.boundingBox();expect(box!.x).toBeGreaterThanOrEqual(0);expect(box!.width).toBeLessThanOrEqual(width);await page.screenshot({path:resolve(output,`${browserName}-${width}-dialog.png`),fullPage:true});}
 // Explicitly dirty the synthetic, unsaved form: Escape must ask before discarding.
 await dialog.locator('input[name="firstName"]').fill('Prueba visual');
 await dialog.focus();await page.keyboard.press('Escape');
 const discard=page.getByRole('alertdialog');await expect(discard).toBeVisible();await expect(discard).toContainText('Tienes cambios sin guardar');
 await discard.getByRole('button',{name:'Continuar editando',exact:true}).click();await expect(dialog).toBeVisible();
 await dialog.focus();await page.keyboard.press('Escape');await expect(discard).toBeVisible();
 await discard.getByRole('button',{name:'Salir sin guardar',exact:true}).click();await expect(dialog).not.toBeVisible();
 await page.setViewportSize({width:1440,height:900});await page.evaluate(()=>{document.documentElement.style.fontSize='200%';});await settle(page);problems.push(...(await inspect(page)).map(p=>'text-zoom200:'+p));await page.evaluate(()=>{document.documentElement.style.removeProperty('font-size');});
 writeFileSync(resolve(output,`${browserName}-coverage.json`),JSON.stringify({records,problems,errors,rateErrors},null,2));
 console.log(JSON.stringify({browser:browserName,phase,visits:records.length,issues:problems.length,examples:problems.slice(0,15)}));
 if(phase!=='before'){expect(rateErrors).toEqual([]);expect(errors).toEqual([]);expect(problems).toEqual([]);}
});
