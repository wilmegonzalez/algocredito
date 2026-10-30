import {test,expect} from '@playwright/test';
import {readFileSync,mkdirSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
const work=process.env['ONBOARDING_E2E_WORK'];
if(!work?.startsWith('/tmp/algocredito-onboarding-e2e.'))throw new Error('Usa el arnés local desechable.');
const ready=JSON.parse(readFileSync(resolve(work,'ready.json'),'utf8'));
test('espaciado del sistema: todas las rutas disponibles en el menú del propietario',async({page,browserName},info)=>{
 test.setTimeout(360_000); page.setDefaultTimeout(15000);
 const output=`/tmp/algocredito-system-spacing/${process.env['SPACING_AUDIT']==='1'?'audit':'verified'}/${browserName}/${info.project.name}`;
 mkdirSync(output,{recursive:true});
 // The existing portfolio preview uses POST for a SELECT-only query (service/repository audited).
 const writes:string[]=[],results:unknown[]=[];
 await page.route('**/*',r=>new URL(r.request().url()).hostname==='127.0.0.1'?r.continue():r.abort());
 page.on('request',r=>{const p=new URL(r.url()).pathname;if(r.method()!=='GET'&&!p.startsWith('/api/auth/')&&p!=='/api/portfolio-management/preview')writes.push(p);});
 const actor=ready.accounts[info.project.name];await page.goto(`${ready.uiOrigin}/acceso`);
 await page.getByLabel(/Correo electrónico o usuario/i).fill(actor.username);
 await page.locator('[name=password][autocomplete=current-password]').fill(actor.password);
 await page.getByRole('button',{name:/Entrar a mi cuenta/i}).click();await page.waitForURL(/\/inicio/);
 const paths=await page.locator('.sidebar a[href^="/"]').evaluateAll(nodes=>[...new Set(nodes.map(n=>n.getAttribute('href')!))]);
 for(const [index,path] of paths.entries()){
  writeFileSync(`${output}/progress.json`,JSON.stringify({index,path,results},null,2));
  // Billing is outside authorization; all other available menu entries are read only.
  if(path.startsWith('/suscripcion'))continue;
  if(index%5===0){const h=(await page.request.get(`${ready.uiOrigin}/api/platform/config`)).headers();if(Number(h['ratelimit-remaining'])<35&&Number(h['ratelimit-reset'])>0)await page.waitForTimeout(Number(h['ratelimit-reset'])*1000+1000);}
  const menu=page.getByRole('button',{name:'Abrir menú',exact:true});
  if(await menu.isVisible()&&!/mobile-open/.test(await page.locator('.sidebar').getAttribute('class')??''))await menu.click();
  const link=page.locator(`.sidebar a[href=${JSON.stringify(path)}]`).first();
  const group=link.locator('xpath=ancestor::*[starts-with(@id,"nav-group-")]').first();
  if(await group.count()){const id=await group.getAttribute('id');const toggle=page.locator(`.sidebar button[aria-controls="${id}"]`);if(await toggle.count()&&await toggle.getAttribute('aria-expanded')==='false')await toggle.click();}
  await link.click();await expect(page.locator('main h1').first()).toBeVisible();
  await expect(page.locator('main .skeleton').first()).not.toBeVisible();
  for(const theme of ['light','dark'] as const){
   await page.emulateMedia({colorScheme:theme,reducedMotion:'reduce'});
   await page.evaluate(()=>new Promise<void>(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
   const issues=await page.locator('main .button,main .btn').evaluateAll(nodes=>nodes.flatMap(el=>{
    if(!el.checkVisibility()||el.closest('td,.row-menu-list,.modal,.confirm-dialog'))return [];
    const box=el.getBoundingClientRect(),card=el.closest('.surface,.collection-card');
    if(!card||el.closest('.table-wrap,.pager,.pagination'))return [];
    const b=card.getBoundingClientRect();
    const edges={left:box.left-b.left,right:b.right-box.right,bottom:b.bottom-box.bottom};
    return Math.min(edges.left,edges.right,edges.bottom)<7?[{text:el.textContent?.trim(),edges,classes:el.className,card:card.className}]:[];
   }));
   const overflow=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1);
   results.push({path,actual:new URL(page.url()).pathname,theme,issues,overflow});
   if(issues.length||overflow)await page.screenshot({path:`${output}/${index}-${theme}.png`,fullPage:true,animations:'disabled'});
  }
 }
 // Verify a failed load too: the retry action must keep padding and text separation.
 await page.route('**/api/loan-contract-template',r=>r.fulfill({status:503,json:{code:'LOCAL_VISUAL_TEST',message:'No pudimos cargar las plantillas. Intenta nuevamente o consulta a la persona que administra esta configuración.'}}));
 await page.goto(`${ready.uiOrigin}/configuracion/plantillas`);
 const failure=page.locator('main [role="alert"]').filter({has:page.getByRole('button',{name:'Reintentar',exact:true})});
 await expect(failure).toBeVisible();
 for(const theme of ['light','dark'] as const){
  await page.emulateMedia({colorScheme:theme,reducedMotion:'reduce'});
  const gap=await failure.getByRole('button',{name:'Reintentar',exact:true}).evaluate(el=>{const a=el.getBoundingClientRect(),b=el.closest('.surface')!.getBoundingClientRect();return {left:a.left-b.left,right:b.right-a.right,bottom:b.bottom-a.bottom};});
  expect(Math.min(gap.left,gap.right,gap.bottom)).toBeGreaterThanOrEqual(10);
  await page.screenshot({path:`${output}/plantillas-error-${theme}.png`,fullPage:true,animations:'disabled'});
 }
 writeFileSync(`${output}/routes.json`,JSON.stringify(results,null,2));
 expect(writes).toEqual([]);
 if(process.env['SPACING_AUDIT']!=='1')for(const result of results as Array<{path:string;theme:string;issues:unknown[];overflow:boolean}>){expect(result.issues,`${result.path} ${result.theme}`).toEqual([]);expect(result.overflow,`${result.path} ${result.theme} overflow`).toBe(false);}
});
