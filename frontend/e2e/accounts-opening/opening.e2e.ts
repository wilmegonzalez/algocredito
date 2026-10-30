import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { openSidebarLink } from '../navigation';

const work = process.env['ONBOARDING_E2E_WORK'];
if (!work?.startsWith('/tmp/algocredito-onboarding-e2e.')) throw new Error('Use el harness desechable.');
const ready = JSON.parse(readFileSync(resolve(work, 'ready.json'), 'utf8')) as {
  uiOrigin: string; accounts: Record<string, {username:string;password:string}>;
};
async function navigate(page: Page) {
  await expect(page.locator('.sidebar')).toBeAttached();
  const menu=page.getByRole('button',{name:'Abrir menú',exact:true});
  if (await menu.isVisible() && !/mobile-open/.test(await page.locator('.sidebar').getAttribute('class') ?? '')) await menu.click();
  await openSidebarLink(page,/^Cuentas de clientes$/);
}

test('3B: identificación, requisitos y registro sin navegación ni efectos monetarios, responsive', async ({page},info) => {
  const credentials=ready.accounts[info.project.name]!;
  const errors:string[]=[];const writes:string[]=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{if (r.method()==='POST') writes.push(new URL(r.url()).pathname);});
  await page.route('**/*',route=>new URL(route.request().url()).hostname==='127.0.0.1'?route.continue():route.abort());
  await page.goto(`${ready.uiOrigin}/acceso`);
  await page.getByLabel(/Correo electrónico o usuario/i).fill(credentials.username);
  await page.locator('input[name="password"][autocomplete="current-password"]').fill(credentials.password);
  await page.getByRole('button',{name:/Entrar a mi cuenta/i}).click();
  await expect(page).not.toHaveURL(/\/acceso(?:\?|$)/);
  await navigate(page);
  await page.getByRole('main').getByRole('link',{name:'Configuración de cuentas',exact:true}).click();
  await page.getByRole('tab',{name:/^Productos de cuentas/}).click();
  await page.getByTestId('product-new').click();
  const product=page.getByRole('dialog',{name:'Nuevo producto'});
  await product.getByTestId('product-code').fill('APERTURA');
  await product.getByTestId('product-name').fill('Ahorro presencial');
  await product.getByLabel('Exigir documento de identidad vigente').uncheck();
  const created=page.waitForResponse(r=>r.url().endsWith('/api/accounts/products')&&r.request().method()==='POST');
  await product.getByTestId('product-save').click();expect((await created).status()).toBe(201);
  await page.getByRole('link',{name:'Ir a Cuentas de clientes'}).click();
  await page.getByTestId('accounts-open').click();
  const opening=page.getByRole('dialog',{name:'Solicitar apertura'});
  await expect(opening.getByTestId('opening-submit')).toBeDisabled();
  await opening.getByTestId('opening-client-search').fill('Lucía');
  await opening.getByRole('button',{name:'Buscar',exact:true}).click();
  await opening.getByLabel(/Lucía Ahorro/).check();
  await expect(opening.getByTestId('opening-conditions')).toContainText('Sucursal principal');
  await expect(opening.getByTestId('opening-conditions')).toContainText('Sin condiciones de remuneración vigentes');
  await expect(opening.getByTestId('opening-submit')).toBeEnabled();
  await opening.getByRole('button',{name:'Revisar requisitos'}).click();
  await expect(opening.getByTestId('opening-submit')).toBeEnabled();
  const input=opening.getByTestId('opening-client-search');
  expect(await input.evaluate(e=>getComputedStyle(e).borderRadius)).not.toBe('0px');
  expect(await opening.evaluate(e=>{const r=e.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&e.scrollWidth<=e.clientWidth+1;})).toBe(true);
  await opening.screenshot({path:info.outputPath('apertura-presencial.png')});
  await opening.getByTestId('opening-new-client').click();
  const client=page.getByRole('dialog',{name:'Nuevo cliente'});
  await client.locator('[name="firstName"]').fill('María');await client.locator('[name="lastName"]').fill('Visita');
  await client.locator('[name="documentType"]').selectOption('PASSPORT');
  await client.locator('[name="documentNumber"]').fill('V'+Date.now());
  await client.locator('[name="issuingCountry"]').fill('DO');await client.locator('[name="phone"]').fill('8095550133');
  await client.locator('[name="email"]').fill('visita@example.test');
  const saved=page.waitForResponse(r=>r.url().endsWith('/api/clients')&&r.request().method()==='POST');
  await client.getByRole('button',{name:'Guardar cliente',exact:true}).click();
  const result=await saved; expect(result.status()).toBe(201);
  const customer=await result.json() as {approvalStatus:string};
  // Preserve the existing customer policy: OWNER may register an already approved customer.
  if (customer.approvalStatus === 'APPROVED') {
    await expect(opening.getByTestId('opening-conditions')).toContainText('Requisitos comprobados');
    await expect(opening.getByTestId('opening-submit')).toBeEnabled();
  } else {
    expect(customer.approvalStatus).toBe('PENDING_APPROVAL');
    await expect(opening.getByTestId('opening-client-pending')).toContainText('No se ha reservado cupo');
    await expect(opening.getByTestId('opening-submit')).toBeDisabled();
  }
  expect(writes.some(p=>p.endsWith('/review'))).toBe(false);
  expect(writes.filter(p=>p==='/api/clients').length).toBe(1);
  expect(writes.some(p=>p==='/api/accounts'||/\/deposits|\/withdrawals|\/payments|\/transfers/.test(p))).toBe(false);
  expect(errors).toEqual([]);
});
