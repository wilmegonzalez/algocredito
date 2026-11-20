import { expect, test, type Route } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const work = process.env['ONBOARDING_E2E_WORK'];
if (!work?.startsWith('/tmp/algocredito-onboarding-e2e.')) throw new Error('Solo el arnés desechable.');
const ready = JSON.parse(readFileSync(resolve(work, 'ready.json'), 'utf8')) as {
  uiOrigin: string;
  accounts: { desktop: { username: string; password: string; accounts160: { loan: { loanId: string } } } };
};

test('Expediente recupera altas, reutiliza bienes y conserva documentos y vínculos archivados', async ({ page }) => {
  const account = ready.accounts.desktop;
  const loanId = account.accounts160.loan.loanId;
  let registrations = 0;
  page.on('request', request => {
    const { pathname } = new URL(request.url());
    if (request.method() === 'POST' && /^\/api\/clients\/[^/]+\/guarantors$/.test(pathname)) registrations++;
  });
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1'
    ? route.continue() : route.abort());
  await page.goto(ready.uiOrigin + '/acceso');
  await page.getByLabel(/Correo electrónico o usuario/i).fill(account.username);
  await page.locator('input[name="password"]').fill(account.password);
  await page.getByRole('button', { name: /Iniciar sesión/i }).click();
  await page.waitForURL(/\/inicio/);
  await page.goto(ready.uiOrigin + '/prestamos/' + loanId);
  await page.getByRole('link', { name: 'Operaciones y garantías' }).click();
  const main = page.getByRole('main');
  const guarantors = main.locator('section.guarantee-section').filter({ has: page.getByRole('heading', { name: 'Garantes personales' }) });
  await guarantors.getByLabel('Tipo de identificación').selectOption('PASSPORT');
  await guarantors.getByLabel(/^Nombre del garante \*$/).fill('Garante');
  await guarantors.getByLabel('Apellido del garante').fill('Sintético');
  await guarantors.getByLabel('Número de identificación').fill('PASSPORT-DEMO');
  await guarantors.getByLabel('Teléfono', { exact: false }).fill('8095550181');
  await guarantors.getByLabel('Relación con el prestatario').fill('Familiar');
  const create = guarantors.getByRole('button', { name: 'Crear y vincular garante' });
  await expect(create).toBeDisabled();
  await guarantors.getByLabel('País emisor').fill('do');
  const failLink = (route: Route) => route.fulfill({ status: 503, json: { message: 'Fallo sintético de red.' } });
  const personLink = `**/api/loans/${loanId}/guarantors/*`;
  await page.route(personLink, failLink);
  await create.click();
  await expect(guarantors.getByText(/El garante ya fue registrado/)).toBeVisible();
  await page.unroute(personLink, failLink);
  await guarantors.getByRole('button', { name: 'Reintentar vínculo', exact: true }).click();
  await expect(guarantors.locator('article')).toContainText('Garante Sintético');
  expect(registrations).toBe(1);

  const person = guarantors.locator('article');
  await person.getByRole('button', { name: 'Editar contacto' }).click();
  await person.getByLabel('Teléfono de contacto').fill('8095550182');
  await person.getByRole('button', { name: 'Guardar contacto' }).click();
  await expect(person).toContainText('8095550182');
  await person.getByText('Préstamos respaldados', { exact: true }).click();
  await expect(person.getByRole('link', { name: /^PRE-/ })).toBeVisible();
  await person.getByRole('button', { name: 'Validar', exact: true }).click();
  const validation = page.getByRole('alertdialog', { name: 'Validar registro' });
  await validation.getByLabel('Nota de validación').fill('Identificación sintética revisada.');
  await validation.getByRole('button', { name: 'Validar', exact: true }).click();
  await expect(person).toContainText('Identificación sintética revisada.');

  const assets = main.locator('section.guarantee-section').filter({ has: page.getByRole('heading', { name: 'Bienes en garantía' }) });
  await assets.getByLabel(/^Tipo de bien \*$/).fill('Vehículo sintético');
  await assets.getByLabel(/^Propietario \*$/).fill('Propietario del vehículo');
  await assets.getByLabel('Valor estimado').fill('1290.25');
  await assets.getByLabel('Descripción').fill('Evidencia sintética del bien.');
  await assets.getByLabel('Garante asociado').selectOption({ label: 'Garante Sintético' });
  const assetLink = `**/api/loans/${loanId}/collateral/*`;
  await page.route(assetLink, failLink);
  await assets.getByRole('button', { name: 'Crear y vincular bien' }).click();
  await expect(assets.getByText(/El bien ya fue registrado/)).toBeVisible();
  await page.unroute(assetLink, failLink);
  await page.reload();
  await assets.getByText('Buscar bien registrado', { exact: true }).click();
  await assets.getByRole('button', { name: 'Seleccionar Vehículo sintético' }).click();
  await assets.getByRole('button', { name: 'Vincular bien existente' }).click();
  await expect(assets.locator('article')).toContainText('Garante asociado Garante Sintético');
  await expect(assets.locator('article')).toContainText('moneda sin especificar');

  const documents = main.locator('section.guarantee-section').filter({ has: page.getByRole('heading', { name: 'Documentos de garantía' }) });
  await documents.getByLabel('Destino').selectOption({ label: 'Garante: Garante Sintético' });
  await documents.getByLabel('Título').fill('Identidad sintética');
  await documents.getByLabel('Archivo').setInputFiles({
    name: 'identidad-sintetica.pdf', mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.4\n% synthetic fixture\n%%EOF')
  });
  await documents.getByRole('button', { name: 'Cargar', exact: true }).click();
  await expect(documents.locator('article')).toContainText('versión 1');
  const transfer = page.waitForEvent('download');
  await documents.getByRole('button', { name: 'Descargar', exact: true }).click();
  expect((await transfer).suggestedFilename()).toBe('identidad-sintetica.pdf');

  await page.setViewportSize({ width: 375, height: 812 });
  await expect(person.getByRole('button', { name: 'Desvincular garante' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await person.getByRole('button', { name: 'Desvincular garante' }).click();
  const confirmation = page.getByRole('alertdialog');
  await confirmation.getByLabel('Motivo', { exact: true }).fill('Cambio de respaldo sintético.');
  await confirmation.getByRole('button', { name: 'Desvincular', exact: true }).click();
  await expect(person.getByText('Vínculo archivado', { exact: true })).toBeVisible();
  await expect(person.getByRole('button', { name: 'Desvincular garante' })).toHaveCount(0);
  await expect(documents.locator('article')).toContainText('Identidad sintética');
});
