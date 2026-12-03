import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';

/**
 * K2 de extremo a extremo, con datos sintéticos: la propietaria registra una empresa, declara su
 * estructura (persona directa y una cadena con entidad intermedia), ve el cálculo exacto de
 * beneficiarios finales, prepara la determinación (sin poder aprobarla ella misma) y comprueba que
 * la representación no habilita operaciones financieras.
 */
const work = process.env['ONBOARDING_E2E_WORK'];
if (!work?.startsWith('/tmp/algocredito-onboarding-e2e.')) throw new Error('Usa la instalación de prueba desechable.');
const fixture = JSON.parse(readFileSync(resolve(work, 'ready.json'), 'utf8')) as {
  uiOrigin: string; accounts: Record<string, { username: string; password: string; tenantId: string }>;
};
const RNC: Record<string, string> = { desktop: '101000015', tablet: '101000023', mobile: '101000031' };

async function addRelationship(page: Page, options: { type?: string; entity?: boolean; country?: string; number: string;
  name: string; percent?: string; holder?: string }) {
  if (options.holder) {
    await page.locator('.node', { hasText: options.holder }).getByRole('button', { name: 'Agregar socio' }).click();
  } else {
    await page.getByRole('button', { name: 'Agregar relación' }).click();
  }
  const form = page.locator('form.add-form');
  if (options.type) await form.getByLabel('Tipo de relación *').selectOption({ label: options.type });
  if (options.entity) await form.getByLabel('Empresa o entidad').check();
  if (options.country) await form.getByLabel('País', { exact: true }).fill(options.country);
  await form.locator('input[name="number"]').fill(options.number);
  await form.getByRole('button', { name: 'Buscar' }).click();
  await expect(form.getByText(/No hay (nadie|ninguna entidad)/)).toBeVisible();
  await form.locator(options.entity ? 'input[name="legalName"]' : 'input[name="fullName"]').fill(options.name);
  if (options.percent) await form.locator('input[name="ownershipPercent"]').fill(options.percent);
  await form.getByRole('button', { name: 'Registrar relación' }).click();
  await expect(form).toHaveCount(0);
}

test('K2: estructura, beneficiarios finales y representación de una empresa', async ({ page }, info) => {
  const actor = fixture.accounts[`k2-${info.project.name}`]!;
  await page.route('**/*', (route) => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  await page.goto(fixture.uiOrigin + '/acceso');
  await page.getByLabel(/Correo electrónico o usuario/i).fill(actor.username);
  await page.locator('input[name="password"][autocomplete="current-password"]').fill(actor.password);
  await page.getByRole('button', { name: /Iniciar sesión/i }).click();
  await expect(page).not.toHaveURL(/\/acceso/);

  // Alta de la empresa por el formulario de K1.
  await page.goto(fixture.uiOrigin + '/clientes');
  await page.getByRole('button', { name: /Nuevo cliente/ }).first().click();
  await page.getByRole('button', { name: 'Empresa', exact: true }).click();
  await page.locator('input[name="legalName"]').fill(`Holding E2E ${info.project.name}, S.A.`);
  await page.locator('input[name="documentNumber"]').fill(RNC[info.project.name]!);
  await page.locator('input[name="phone"]').fill('809-555-0111');
  const address = page.locator('input[name="address"]:visible');
  if (await address.count()) await address.first().fill('Av. Sintética 1, Santo Domingo');
  await page.getByRole('button', { name: 'Guardar cliente' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Crear cliente' }).click();
  await expect(page.getByRole('button', { name: 'Guardar cliente' })).toHaveCount(0);

  const db = new pg.Client({ connectionString: process.env['APP_E2E_DISPOSABLE_DATABASE_URL'] });
  await db.connect();
  const clientId = (await db.query(`SELECT id FROM clients WHERE tenant_id = $1 AND normalized_document_number = $2`,
    [actor.tenantId, RNC[info.project.name]])).rows[0]?.id as string;
  await db.end();
  expect(clientId).toBeTruthy();
  await page.goto(fixture.uiOrigin + '/clientes/' + clientId);

  // Estructura: Ana 60 % directa; Inversiones 40 %, con Bruno 100 % de la entidad.
  await page.getByRole('tab', { name: /^Estructura/ }).click();
  await expect(page.getByText('Todavía no hay accionistas ni socios declarados.')).toBeVisible();
  await addRelationship(page, { number: '40212345671', name: 'Ana Directa', percent: '60' });
  await addRelationship(page, { entity: true, country: 'PA', number: 'PA-778899', name: 'Inversiones Istmo Ltd.', percent: '40' });
  await expect(page.getByText('Sin socios declarados: la cadena queda incompleta.')).toBeVisible();
  await addRelationship(page, { holder: 'Inversiones Istmo Ltd.', number: '40298765432', name: 'Bruno Indirecto', percent: '100' });
  await expect(page.getByText('Sin socios declarados')).toHaveCount(0);
  await addRelationship(page, { type: 'Representante legal', number: '40211122233', name: 'Carla Representante' });
  await expect(page.getByRole('cell', { name: /Carla Representante/ })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(await page.evaluate(() => window.innerWidth + 1));

  // Beneficiarios finales: 60 % directo y 40 % por la cadena; la propietaria no aprueba lo que prepara.
  await page.getByRole('tab', { name: /^Beneficiarios finales/ }).click();
  const owners = page.getByRole('list', { name: 'Beneficiarios finales' });
  await expect(owners.locator('.owner', { hasText: 'Ana Directa' }).getByText('60 %', { exact: true })).toBeVisible();
  await expect(owners.locator('.owner', { hasText: 'Bruno Indirecto' }).getByText('40 %', { exact: true })).toBeVisible();
  await expect(owners.getByText('Inversiones Istmo Ltd. (40 %) → Bruno Indirecto (100 %)')).toBeVisible();
  await page.getByRole('button', { name: 'Preparar determinación' }).click();
  await page.locator('textarea[name="justification"]').fill('Acta de accionistas sintética revisada.');
  await page.getByRole('button', { name: 'Enviar a revisión' }).click();
  await expect(page.getByText('La revisa una persona distinta de quien la preparó.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Aprobar' })).toHaveCount(0);

  // Representación: sin poder aprobado nadie actúa, y las operaciones financieras siguen cerradas.
  await page.getByRole('tab', { name: /^Representación/ }).click();
  await expect(page.getByText('Ningún poder aprobado cubre este acto.')).toBeVisible();
  await expect(page.getByText('Las operaciones financieras para empresas todavía no están disponibles.')).toBeVisible();
  await expect(page.getByText('Primero agrega el documento del poder en el Expediente societario.')).toBeVisible();
});
