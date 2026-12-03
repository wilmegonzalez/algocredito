import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

/**
 * K4-A de extremo a extremo, con datos sintéticos: un producto existente es solo para personas hasta que se admiten
 * empresas con motivo; una empresa registra su análisis financiero en Cliente 360° y ve qué le falta para financiarse.
 * El bloqueo financiero de K1 sigue: ninguna pantalla ofrece solicitar ni desembolsar.
 */
const work = process.env['ONBOARDING_E2E_WORK'];
if (!work?.startsWith('/tmp/algocredito-onboarding-e2e.')) throw new Error('Usa la instalación de prueba desechable.');
const fixture = JSON.parse(readFileSync(resolve(work, 'ready.json'), 'utf8')) as {
  uiOrigin: string; accounts: Record<string, { username: string; password: string; tenantId: string }>;
};
const RNC: Record<string, string> = { desktop: '101000147', tablet: '101000155', mobile: '101000163' };

async function login(page: Page, project: string) {
  const actor = fixture.accounts[`k4-${project}`]!;
  await page.route('**/*', (route) => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  await page.goto(fixture.uiOrigin + '/acceso');
  await page.getByLabel(/Correo electrónico o usuario/i).fill(actor.username);
  await page.locator('input[name="password"][autocomplete="current-password"]').fill(actor.password);
  await page.getByRole('button', { name: /Iniciar sesión/i }).click();
  await expect(page).not.toHaveURL(/\/acceso/);
  return actor;
}

test('K4-A: producto para empresas, análisis financiero y requisitos sin levantar el bloqueo', async ({ page }, info) => {
  const actor = await login(page, info.project.name);
  const db = new pg.Client({ connectionString: process.env['APP_E2E_DISPOSABLE_DATABASE_URL'] });
  await db.connect();
  try {
    const owner = (await db.query(`SELECT user_id FROM memberships WHERE tenant_id = $1 AND role = 'OWNER'`, [actor.tenantId])).rows[0].user_id;
    const productName = `Capital de trabajo ${info.project.name}`;
    await db.query(`INSERT INTO loan_products (id,tenant_id,name,minimum_amount,maximum_amount,annual_interest_rate,calculation_method,
        minimum_installments,maximum_installments,allowed_frequencies,created_by,updated_by)
      VALUES ($1,$2,$3,10000,5000000,24,'FLAT_INTEREST',1,60,ARRAY['MONTHLY']::text[],$4,$4)`, [randomUUID(), actor.tenantId, productName, owner]);

    // Productos: por omisión solo personas; admitir empresas exige motivo y advierte que no está habilitado.
    await page.goto(fixture.uiOrigin + '/productos-prestamo');
    const card = page.locator('article.product-card', { hasText: productName });
    await expect(card.getByText('Personas naturales')).toBeVisible();
    await card.getByRole('button', { name: 'Cambiar' }).click();
    const form = card.getByRole('form', { name: `Tipo de cliente de ${productName}` });
    await form.getByLabel('Empresas').check();
    await form.getByLabel(/Motivo/).fill('Producto dirigido a pymes formales.');
    await form.getByRole('button', { name: 'Guardar' }).click();
    await expect(card.getByText('Personas y empresas')).toBeVisible();
    await expect(card.getByText('Empresas: preparado, aún no habilitado.')).toBeVisible();

    // Empresa nueva.
    const legalName = `Industrias Financiables ${info.project.name}, S.R.L.`;
    await page.goto(fixture.uiOrigin + '/clientes');
    await page.getByRole('button', { name: /Nuevo cliente/ }).first().click();
    await page.getByRole('button', { name: 'Empresa', exact: true }).click();
    await page.locator('input[name="legalName"]').fill(legalName);
    await page.locator('input[name="documentNumber"]').fill(RNC[info.project.name]!);
    await page.locator('input[name="phone"]').fill('809-555-0113');
    const address = page.locator('input[name="address"]:visible');
    if (await address.count()) await address.first().fill('Av. Sintética 3, Santo Domingo');
    await page.getByRole('button', { name: 'Guardar cliente' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Crear cliente' }).click();
    await expect(page.getByRole('button', { name: 'Guardar cliente' })).toHaveCount(0);
    const clientId = (await db.query(`SELECT id FROM clients WHERE tenant_id = $1 AND normalized_document_number = $2`,
      [actor.tenantId, RNC[info.project.name]])).rows[0]?.id as string;
    expect(clientId).toBeTruthy();

    // Cliente 360° · Financiamiento.
    await page.goto(fixture.uiOrigin + '/clientes/' + clientId + '?seccion=financing');
    const panel = page.getByRole('tabpanel', { name: /Financiamiento/ });
    await expect(panel.locator('p.notice[role="status"]', { hasText: 'El financiamiento a empresas está apagado' })).toBeVisible();
    const checks = panel.getByRole('list', { name: 'Requisitos' });
    await expect(checks.locator('strong', { hasText: 'Habilitación por política' })).toBeVisible();
    await expect(checks.locator('strong', { hasText: 'Análisis financiero' })).toBeVisible();
    await expect(panel.getByText('Hay requisitos pendientes.')).toBeVisible();

    await panel.getByRole('button', { name: 'Registrar análisis' }).click();
    const analysis = panel.getByRole('form', { name: 'Análisis financiero' });
    const fill = async (label: string | RegExp, value: string) => analysis.getByLabel(label, { exact: typeof label === 'string' }).first().fill(value);
    await fill('Período *', 'Ejercicio 2025');
    await fill('Fecha de corte *', '2025-12-31');
    await fill('Ingresos *', '1200000.00');
    await fill('Costo de ventas *', '500000.00');
    await fill('Gastos operativos *', '300000.00');
    await fill('Activo corriente *', '600000.00');
    await fill('Pasivo corriente *', '300000.00');
    await fill('Activo total *', '1500000.00');
    await fill('Pasivo total *', '700000.00');
    await fill('Patrimonio *', '800000.00');
    await analysis.getByRole('button', { name: 'Agregar deuda' }).click();
    await fill('Acreedor *', 'Banco Sintético');
    await fill('Saldo *', '200000.00');
    await fill('Cuota mensual *', '10000.00');
    await fill('Justificación *', 'Estados sintéticos del ensayo K4-A.');
    await analysis.getByRole('button', { name: 'Registrar versión' }).click();
    await expect(analysis).toHaveCount(0);

    const indicators = panel.getByRole('definition').first();
    await expect(indicators).toBeVisible();
    await expect(panel.getByText(/^Versión 1 · DOP/)).toBeVisible();
    await expect(panel.getByRole('term').filter({ hasText: 'Cobertura (DSCR)' })).toBeVisible();
    await expect(panel.getByText('2.00 ×').first()).toBeVisible(); // liquidez corriente 600000/300000

    const stored = (await db.query(`SELECT version, loan_id FROM client_business_financial_analyses WHERE tenant_id = $1 AND client_id = $2`,
      [actor.tenantId, clientId])).rows;
    expect(stored).toEqual([{ version: 1, loan_id: null }]);
    expect((await db.query(`SELECT count(*)::int AS n FROM loans WHERE tenant_id = $1 AND client_id = $2`, [actor.tenantId, clientId])).rows[0].n).toBe(0);
    await expect(page.getByRole('button', { name: /Solicitar préstamo|Desembolsar/ })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(await page.evaluate(() => window.innerWidth + 1));

    // K4-B: con la política K4 apagada (por omisión), la empresa no aparece como solicitante.
    await page.goto(fixture.uiOrigin + '/prestamos');
    await page.getByRole('button', { name: /Nuevo préstamo/ }).first().click();
    const search = page.locator('#loan-client-search');
    await search.fill(RNC[info.project.name]!);
    await expect(page.locator('#loan-client-results')).toBeVisible();
    await expect(page.locator('#loan-client-results').getByText(legalName)).toHaveCount(0);
    expect((await db.query(`SELECT business_lending_enabled_209($1) AS on`, [actor.tenantId])).rows[0].on).toBe(false);
  } finally { await db.end(); }
});
