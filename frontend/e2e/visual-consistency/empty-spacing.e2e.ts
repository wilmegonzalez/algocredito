import {test,expect} from '@playwright/test';
import {readFileSync,mkdirSync} from 'node:fs';
import {resolve} from 'node:path';
import {openSidebarLink} from '../navigation';
const work=process.env['ONBOARDING_E2E_WORK'];
if(!work?.startsWith('/tmp/algocredito-onboarding-e2e.')) throw new Error('Usa PostgreSQL desechable.');
const ready=JSON.parse(readFileSync(resolve(work,'ready.json'),'utf8'));
test('estado sin tipos habilitados: acción dentro de la tarjeta con separación y regreso',async({page,browserName},info)=>{
  const writes:string[]=[];
  page.on('request',r=>{const p=new URL(r.url()).pathname;if(r.method()!=='GET'&&!p.startsWith('/api/auth/'))writes.push(p);});
  await page.route('**/*',r=>new URL(r.request().url()).hostname==='127.0.0.1'?r.continue():r.abort());
  // Same read contract, scenario absent in the earlier visual audit. No data is saved.
  await page.route('**/api/accounts/availability',async r=>{
    const response=await r.fetch();const body=await response.json();
    body.types=body.types.map((t:Record<string,unknown>)=>({...t,canConfigure:false,authorized:false}));
    await r.fulfill({response,json:body});
  });
  const actor=ready.accounts[info.project.name];
  await page.goto(`${ready.uiOrigin}/acceso`);
  await page.getByLabel(/Correo electrónico o usuario/i).fill(actor.username);
  await page.locator('[name=password][autocomplete=current-password]').fill(actor.password);
  await page.getByRole('button',{name:/Entrar a mi cuenta/i}).click();
  await page.waitForURL(/\/inicio/);
  const menu=page.getByRole('button',{name:'Abrir menú',exact:true});
  if(await menu.isVisible())await menu.click();
  await openSidebarLink(page,/^Configuración de cuentas$/);
  const panel=page.locator('#accounts-panel-products');
  const cta=panel.getByRole('link',{name:'Configurar y habilitar un tipo de cuenta',exact:true});
  await expect(cta).toBeVisible();
  await expect(panel.locator('.empty-state')).toContainText('Configurar y habilitar un tipo de cuenta');
  const output=`/tmp/algocredito-spacing-2026-10-28/${browserName}/${info.project.name}`;
  mkdirSync(output,{recursive:true});
  for(const theme of ['light','dark'] as const){
    await page.emulateMedia({colorScheme:theme,reducedMotion:'reduce'});
    const gap=await cta.evaluate(el=>{
      const box=el.getBoundingClientRect(), card=el.closest('.surface')!.getBoundingClientRect();
      const description=el.closest('.empty-state')!.querySelector('p')!.getBoundingClientRect();
      return {bottom:card.bottom-box.bottom,left:box.left-card.left,right:card.right-box.right,copy:box.top-description.bottom};
    });
    expect(gap.bottom).toBeGreaterThanOrEqual(18);expect(gap.copy).toBeGreaterThanOrEqual(16);
    expect(gap.left).toBeGreaterThanOrEqual(18);expect(gap.right).toBeGreaterThanOrEqual(18);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
    await page.screenshot({path:`${output}/${theme}.png`,fullPage:true,animations:'disabled'});
  }
  await cta.click();await expect(page).toHaveURL(/seccion=habilitacion/);
  await expect(page.getByTestId('account-enablement')).toBeVisible();
  expect(writes).toEqual([]);
});
