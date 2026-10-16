import { test, expect } from '@playwright/test';
import { readFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { openSidebarLink } from '../navigation';
const work=process.env['ONBOARDING_E2E_WORK'];
if(!work?.startsWith('/tmp/algocredito-onboarding-e2e.')) throw new Error('Use el harness desechable.');
const ready=JSON.parse(readFileSync(resolve(work,'ready.json'),'utf8')) as {uiOrigin:string;accounts:Record<string,{username:string;password:string}>};
test('numeraciones: navegación, edición, preview sin consumo y persistencia adaptable',async({page,browserName},info)=>{
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',route=>new URL(route.request().url()).hostname==='127.0.0.1'?route.continue():route.abort());
  await page.goto(`${ready.uiOrigin}/acceso`);const account=ready.accounts[info.project.name];
  await page.getByLabel(/Correo electrónico o usuario/i).fill(account.username);
  await page.locator('input[name="password"][autocomplete="current-password"]').fill(account.password);
  await page.getByRole('button',{name:/Entrar a mi cuenta/i}).click();await page.waitForURL(/\/inicio/);
  await expect(page.locator('.page-heading h1')).toBeVisible();
  const menu=page.getByRole('button',{name:'Abrir menú',exact:true});
  if((page.viewportSize()?.width ?? 1440)<1000) {
    await expect(menu).toBeVisible(); await menu.click();
    await expect(page.locator('.sidebar')).toHaveClass(/mobile-open/);
  }
  await openSidebarLink(page,/Numeraciones y secuencias/);
  await expect(page.getByRole('heading',{name:'Numeraciones y secuencias',exact:true})).toBeVisible();
  await page.getByRole('button',{name:/Recibos de pago/}).click();
  if((page.viewportSize()?.width ?? 1440)<720) {
    expect(await page.getByLabel('Formato',{exact:true}).evaluate(el=>parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
  }
  await page.getByLabel('Formato',{exact:true}).fill('REC-{YYYY}{MM}-{SEQ:8}');
  await page.getByLabel('Cuándo reiniciar el consecutivo').selectOption('MONTHLY');
  await page.getByLabel('Próximo consecutivo',{exact:true}).fill('50');
  await expect(page.getByRole('button',{name:'Guardar formato',exact:true})).toBeDisabled();
  await page.getByRole('button',{name:'Comprobar formato',exact:true}).click();
  await expect(page.locator('.preview strong')).toHaveText(/^REC-\d{6}-00000050$/);
  const before=await page.locator('.preview strong').textContent();
  await page.getByRole('button',{name:'Comprobar formato',exact:true}).click();
  await expect(page.locator('.preview strong')).toHaveText(before!);
  await page.getByRole('button',{name:'Guardar formato',exact:true}).click();
  await expect(page.getByRole('status')).toContainText('Formato guardado');
  await page.reload();await page.getByRole('button',{name:/Recibos de pago/}).click();
  await expect(page.getByLabel('Formato',{exact:true})).toHaveValue('REC-{YYYY}{MM}-{SEQ:8}');
  await expect(page.getByLabel('Próximo consecutivo',{exact:true})).toHaveAttribute('placeholder','50');
  await expect(page.locator('.preview strong')).toHaveText(before!);
  await expect(page.getByRole('heading',{name:'Otras numeraciones del sistema'})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  mkdirSync('/tmp/algocredito-numbering',{recursive:true});
  for(const theme of ['light','dark'] as const){await page.emulateMedia({colorScheme:theme});await page.screenshot({path:`/tmp/algocredito-numbering/${browserName}-${info.project.name}-${theme}.png`,fullPage:true});}
  expect(errors).toEqual([]);
});
