import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';

/**
 * K3 de extremo a extremo, con datos sintéticos: una empresa con un socio persona aparece en la bandeja KYB de
 * Cumplimiento; su expediente muestra los avisos pendientes; la empresa y su socio se verifican en listas con el
 * motor C3; registrar al socio como PEP marca la estructura; Cliente 360° muestra el resumen y enlaza al expediente.
 * Nada habilita operaciones financieras.
 */
const work = process.env['ONBOARDING_E2E_WORK'];
if (!work?.startsWith('/tmp/algocredito-onboarding-e2e.')) throw new Error('Usa la instalación de prueba desechable.');
const fixture = JSON.parse(readFileSync(resolve(work, 'ready.json'), 'utf8')) as {
  uiOrigin: string; accounts: Record<string, { username: string; password: string; tenantId: string }>;
};
const RNC: Record<string, string> = { desktop: '101000104', tablet: '101000112', mobile: '101000139' };

async function capture(page: Page, project: string, name: string) {
  const output = process.env.COMPLIANCE_UI_SCREENSHOTS;
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    if (output) await page.screenshot({ path: resolve(output, `${project}-${name}-${colorScheme}.png`), animations: 'disabled' });
  }
}

async function login(page: Page, project: string) {
  const actor = fixture.accounts[`k3-${project}`]!;
  await page.route('**/*', (route) => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  await page.goto(fixture.uiOrigin + '/acceso');
  await page.getByLabel(/Correo electrónico o usuario/i).fill(actor.username);
  await page.locator('input[name="password"][autocomplete="current-password"]').fill(actor.password);
  await page.getByRole('button', { name: /Iniciar sesión/i }).click();
  await expect(page).not.toHaveURL(/\/acceso/);
  return actor;
}

test('K3: expediente KYB, screening de la estructura y PEP de un socio', async ({ page }, info) => {
  const actor = await login(page, info.project.name);
  const legalName = `Comercial KYB ${info.project.name}, S.R.L.`;

  await page.goto(fixture.uiOrigin + '/clientes');
  await page.getByRole('button', { name: /Nuevo cliente/ }).first().click();
  await page.getByRole('button', { name: 'Empresa', exact: true }).click();
  await page.locator('input[name="legalName"]').fill(legalName);
  await page.locator('input[name="documentNumber"]').fill(RNC[info.project.name]!);
  await page.locator('input[name="phone"]').fill('809-555-0112');
  const address = page.locator('input[name="address"]:visible');
  if (await address.count()) await address.first().fill('Av. Sintética 2, Santiago');
  await page.getByRole('button', { name: 'Guardar cliente' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Crear cliente' }).click();
  await expect(page.getByRole('button', { name: 'Guardar cliente' })).toHaveCount(0);

  const db = new pg.Client({ connectionString: process.env['APP_E2E_DISPOSABLE_DATABASE_URL'] });
  await db.connect();
  const clientId = (await db.query(`SELECT id FROM clients WHERE tenant_id = $1 AND normalized_document_number = $2`,
    [actor.tenantId, RNC[info.project.name]])).rows[0]?.id as string;
  expect(clientId).toBeTruthy();

  // Un socio persona al 100 %.
  await page.goto(fixture.uiOrigin + '/clientes/' + clientId);
  await page.getByRole('tab', { name: /^Estructura/ }).click();
  await page.getByRole('button', { name: 'Agregar relación' }).click();
  const form = page.locator('form.add-form');
  await form.locator('input[name="number"]').fill({ desktop: '40233344455', tablet: '40233344463', mobile: '40233344471' }[info.project.name]!);
  await form.getByRole('button', { name: 'Buscar' }).click();
  await expect(form.getByText(/No hay nadie/)).toBeVisible();
  await form.locator('input[name="fullName"]').fill('Diego Socio Único');
  await form.locator('input[name="ownershipPercent"]').fill('100');
  await form.getByRole('button', { name: 'Registrar relación' }).click();
  await expect(form).toHaveCount(0);

  // Bandeja y expediente KYB en Cumplimiento.
  await page.goto(fixture.uiOrigin + '/cumplimiento/kyb');
  await page.getByLabel('Buscar por razón social o RNC').fill(RNC[info.project.name]!);
  await page.getByRole('button', { name: legalName }).click();
  await expect(page.getByRole('heading', { name: legalName })).toBeVisible();
  await capture(page, info.project.name, 'kyb-detail');
  const followUp = page.getByRole('list', { name: 'Seguimiento pendiente' });
  await expect(followUp.getByText('Sin perfil de debida diligencia')).toBeVisible();
  await expect(followUp.getByText('Personas o la empresa sin verificar en listas')).toBeVisible();
  await expect(page.getByText('Las operaciones financieras requieren habilitación institucional.')).toBeVisible();

  // Screening de la empresa y del socio con el motor C3.
  await page.getByRole('button', { name: 'Seleccionar sin verificar' }).click();
  await page.getByRole('button', { name: /^Verificar 2 sujeto/ }).click();
  await expect(page.getByText('Verificación registrada para 2 sujeto(s).')).toBeVisible();
  await expect(followUp.getByText('Personas o la empresa sin verificar en listas')).toHaveCount(0);
  const checks = (await db.query(`SELECT count(*)::int AS n, count(related_person_id)::int AS related FROM compliance_screening_checks
    WHERE tenant_id = $1 AND client_id = $2`, [actor.tenantId, clientId])).rows[0];
  expect(checks).toEqual({ n: 2, related: 1 });

  // PEP del socio: la estructura queda marcada.
  const partner = page.getByRole('list', { name: 'Sujetos verificables' }).locator('li', { hasText: 'Diego Socio Único' });
  await partner.getByRole('button', { name: 'Registrar PEP' }).click();
  const pep = page.getByRole('form', { name: 'Verificación PEP' });
  await capture(page, info.project.name, 'kyb-pep-form');
  await pep.getByLabel('Resultado').selectOption('PEP');
  await pep.getByLabel('Fuente consultada').fill('Declaración jurada sintética');
  await pep.getByLabel('Motivo').fill('El socio declara un cargo público sintético.');
  await pep.getByRole('button', { name: 'Registrar' }).click();
  await expect(page.getByText('Verificación PEP registrada.')).toBeVisible();
  await expect(followUp.getByText('Persona expuesta políticamente en la estructura')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(await page.evaluate(() => window.innerWidth + 1));

  // Cliente 360°: resumen y enlace al expediente.
  await page.goto(fixture.uiOrigin + '/clientes/' + clientId);
  await page.getByRole('tab', { name: /^Expediente societario/ }).click();
  const summary = page.getByRole('region', { name: 'KYB y cumplimiento' });
  await expect(summary.getByText('Persona expuesta políticamente en la estructura')).toBeVisible();
  await summary.getByRole('link', { name: 'Abrir expediente KYB' }).click();
  await expect(page).toHaveURL(new RegExp(`/cumplimiento/kyb\\?cliente=${clientId}`));
  await db.end();
});

test('C8: crea y consulta una matriz KYB visual conservando la revisión independiente', async ({ page }, info) => {
  await login(page, info.project.name);
  await page.goto(fixture.uiOrigin + '/cumplimiento?seccion=politicas');
  await page.getByRole('button', { name: 'Configurar matriz KYB' }).click();
  await page.getByLabel('Título', { exact: true }).fill('Matriz visual de prueba');
  await page.getByRole('textbox', { name: 'Resumen', exact: true }).fill('Criterios sintéticos del ensayo KYB.');
  await page.getByRole('button', { name: 'Agregar factor' }).click();
  const factor = page.getByRole('group', { name: 'Factor 1', exact: true });
  await factor.getByLabel('Clave del factor').fill('tipo_empresa');
  await factor.getByLabel('Nombre visible').fill('Tipo de empresa');
  await factor.getByRole('button', { name: 'Agregar opción a factor 1' }).click();
  await factor.getByLabel('Clave', { exact: true }).fill('local');
  await factor.getByLabel('Opción', { exact: true }).fill('Operación local');
  await factor.getByLabel('Puntos').fill('2');
  await page.getByRole('button', { name: 'Agregar banda' }).click();
  const band = page.getByRole('group', { name: 'Banda 1', exact: true });
  await capture(page, info.project.name, 'kyb-matrix');
  await band.getByLabel('Hasta puntos').fill('2');
  await band.getByLabel('Riesgo', { exact: true }).selectOption('LOW');
  await band.getByLabel('Debida diligencia').selectOption('STANDARD');
  await band.getByLabel('Días hasta la revisión').fill('30');
  await band.getByLabel('Mínimo de documentos de identidad').fill('0');
  await band.getByLabel('Requisitos del procedimiento').fill('Solo requisitos sintéticos.');
  await page.getByRole('button', { name: 'Guardar borrador' }).click();
  await expect(page.getByText(/Borrador guardado/)).toBeVisible();
  const card = page.getByRole('article').filter({ hasText: 'K3-KYB-RISK-MATRIX' });
  await card.getByText('Ver contenido').click();
  await expect(card.getByText('Operación local · 2 puntos')).toBeVisible();
  await expect(card.getByRole('button', { name: 'Aprobar', exact: true })).toHaveCount(0);
});
