import { test, expect, type Page } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { openSidebarLink } from '../navigation';

/**
 * Reporte de saldos de Cuentas (2026-11-09) contra la compilación de producción, la API real (DPoP, RLS) y
 * PostgreSQL desechable, sobre la semilla integral 2H (cuentas con depósitos reales). Totales por moneda del
 * resultado filtrado, exportación CSV del mismo conjunto con nombres, el aviso de cierre en una cuenta con saldo y la
 * versión nueva de un producto desde su formulario y el reporte de movimientos del período con su CSV.
 * Capturas con ACCOUNTS_REPORT_DIR.
 */
const work = process.env['ONBOARDING_E2E_WORK'];
if (!work?.startsWith('/tmp/algocredito-onboarding-e2e.')) throw new Error('Use el harness desechable.');
const ready = JSON.parse(readFileSync(resolve(work, 'ready.json'), 'utf8')) as {
  uiOrigin: string;
  accounts: Record<string, { username: string; password: string; accounts160: { approver: { username: string; password: string };
    integration: { accountId: string; accountNumber: string } } }>;
};
const out = process.env['ACCOUNTS_REPORT_DIR'];
const parse = (csv: string) => csv.replace(/^﻿/, '').split('\n').map(line => line.split(';').map(cell => JSON.parse(cell) as string));

async function shot(page: Page, name: string) {
  if (!out) return;
  mkdirSync(out, { recursive: true });
  await page.screenshot({ path: `${out}/${test.info().project.name}-${name}.png`, animations: 'disabled', fullPage: true });
}

test('reporte de saldos: totales, exportación CSV y aviso de cierre con saldo', async ({ page }) => {
  test.setTimeout(180_000);
  trackBudget(page);
  await probeBudget(page);
  await ensureBudget(page, 120);
  const account = ready.accounts[test.info().project.name]!;
  const { integration } = account.accounts160;
  await page.goto(`${ready.uiOrigin}/acceso`);
  await page.getByLabel(/Correo electrónico o usuario/i).fill(account.username);
  await page.locator('input[name="password"][autocomplete="current-password"]').fill(account.password);
  await page.getByRole('button', { name: /Entrar a mi cuenta/i }).click();
  await expect(page).not.toHaveURL(/\/acceso(?:\?|$)/);

  const menu = page.getByRole('button', { name: 'Abrir menú', exact: true });
  if (await menu.isVisible()) await menu.click();
  const summary = page.waitForResponse(r => new URL(r.url()).pathname === '/api/accounts/summary');
  await openSidebarLink(page, /^Cuentas de clientes$/);
  await page.locator('#accounts-tab-accounts').click();
  const totalsBody = await (await summary).json() as { totals: Array<{ currency: string; accounts: number; ledgerBalance: string }> };
  expect(totalsBody.totals.length).toBeGreaterThan(0);
  const dop = totalsBody.totals.find(t => t.currency === 'DOP')!;
  const totals = page.getByTestId('accounts-totals');
  await expect(totals).toContainText('Saldo contable · DOP');
  await expect(totals).toContainText(`${dop.accounts} ${dop.accounts === 1 ? 'cuenta' : 'cuentas'}`);
  await expect(page.locator('main')).not.toContainText(/PENDING_APPROVAL|ledgerBalance/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  await shot(page, 'totales');

  // El CSV trae todo el resultado (no la página) y suma lo mismo que los totales mostrados.
  const download = page.waitForEvent('download');
  await page.getByTestId('accounts-export').click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^saldos-cuentas-\d{4}-\d{2}-\d{2}\.csv$/);
  const [header, ...rows] = parse(readFileSync((await file.path())!, 'utf8'));
  expect(header).toEqual(['Número', 'Titular', 'Producto', 'Sucursal', 'Estado', 'Restricción', 'Moneda', 'Saldo contable',
    'Retenido', 'Disponible', 'Activada', 'Cerrada', 'Última actividad del titular', 'Inactividad']);
  expect(rows.length).toBe(dop.accounts);
  const cents = rows.filter(row => row[6] === 'DOP').reduce((sum, row) => sum + BigInt(row[7]!.replace('.', '')), 0n);
  expect(cents).toBe(BigInt(dop.ledgerBalance.replace('.', '')));
  const row = rows.find(r => r[0] === integration.accountNumber)!;
  expect(row[1]).not.toBe('');
  expect(row[4]).toBe('Activa');

  // Filtrar por estado cambia los totales y el archivo a la vez.
  const filtered = page.waitForResponse(r => new URL(r.url()).pathname === '/api/accounts/summary' && r.url().includes('status=CLOSED'));
  await page.locator('#accounts-status').selectOption('CLOSED');
  const closedTotals = await (await filtered).json() as { totals: unknown[] };
  if (!closedTotals.totals.length) {
    await expect(page.getByTestId('accounts-totals')).toHaveCount(0);
    await expect(page.getByTestId('accounts-export')).toBeDisabled();
  }
  await page.locator('#accounts-status').selectOption('');

  // Inactividad: el filtro va al servidor y aplica también a los totales. En la semilla ninguna cuenta tiene días de
  // inactividad configurados, así que «Inactiva» no devuelve cuentas y el archivo queda deshabilitado.
  const dormantList = page.waitForResponse(r => new URL(r.url()).pathname === '/api/accounts' && r.url().includes('activity=DORMANT'));
  const dormantSummary = page.waitForResponse(r => new URL(r.url()).pathname === '/api/accounts/summary' && r.url().includes('activity=DORMANT'));
  await page.locator('#accounts-activity').selectOption('DORMANT');
  expect((await dormantList).status()).toBe(200);
  expect((await (await dormantSummary).json() as { totals: unknown[] }).totals).toEqual([]);
  await expect(page.getByTestId('accounts-export')).toBeDisabled();
  await expect(page.getByTestId('account-activity')).toHaveCount(0);
  await page.locator('#accounts-activity').selectOption('');
  await expect(page.getByTestId('accounts-table')).toBeVisible();

  // Movimientos del período (2026-11-10): el resumen del servidor cuadra (inicial + neto = final), el saldo final es el
  // mismo saldo contable del listado y el CSV trae cada movimiento con el mismo neto.
  const toCents = (value: string) => BigInt(value.replace('-', '').replace('.', '')) * (value.startsWith('-') ? -1n : 1n);
  // Cuerpos leídos al llegar: el navegador descarta el de una respuesta cuando la página sigue adelante.
  const movementsSummary = page.waitForResponse(r => new URL(r.url()).pathname === '/api/accounts/movements/summary').then(r => r.json());
  const movementsDetail = page.waitForResponse(r => new URL(r.url()).pathname === '/api/accounts/movements/detail').then(r => r.json());
  await page.getByTestId('accounts-tab-movements').click();
  const movements = await movementsSummary as { from: string; to: string;
    totals: Array<{ currency: string; movements: number; credits: string; debits: string; net: string; openingBalance: string; closingBalance: string }>;
    groups: Array<{ currency: string; concept: string; count: number }> };
  const period = movements.totals.find(total => total.currency === 'DOP')!;
  expect(period.movements).toBeGreaterThan(0);
  expect(toCents(period.openingBalance) + toCents(period.net)).toBe(toCents(period.closingBalance));
  expect(toCents(period.credits) - toCents(period.debits)).toBe(toCents(period.net));
  expect(period.closingBalance).toBe(dop.ledgerBalance);
  expect(movements.groups.some(group => group.concept === 'Depósito en efectivo')).toBe(true);
  await expect(page.getByTestId('movements-total-DOP')).toContainText('Saldo final');
  await expect(page.getByTestId('movements-group').first()).toBeVisible();
  await expect(page.locator('main')).not.toContainText(/CASH_DEPOSIT|TRANSFER_IN|LOAN_PAYMENT/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  await shot(page, 'movimientos');
  const movementsDownload = page.waitForEvent('download');
  await page.getByTestId('movements-export').click();
  const movementsFile = await movementsDownload;
  expect(movementsFile.suggestedFilename()).toBe(`movimientos-cuentas-${movements.from}-a-${movements.to}.csv`);
  const [movementHeader, ...movementRows] = parse(readFileSync((await movementsFile.path())!, 'utf8'));
  expect(movementHeader.slice(0, 11)).toEqual(['Fecha operativa', 'Registrado', 'Cuenta', 'Titular', 'Producto', 'Sucursal',
    'Movimiento', 'Entrada', 'Salida', 'Moneda', 'Saldo posterior']);
  const dopRows = movementRows.filter(row => row[9] === 'DOP');
  expect(dopRows.length).toBe(period.movements);
  const fileNet = dopRows.reduce((sum, row) => sum + (row[7] ? toCents(row[7]) : 0n) - (row[8] ? toCents(row[8]) : 0n), 0n);
  expect(fileNet).toBe(toCents(period.net));
  expect(movementHeader.slice(17)).toEqual(['Estado', 'Revertido por', 'Revertido el', 'Cierre de cuenta']);

  // Detalle consolidado (2026-11-10): paginado en el servidor con el mismo resultado que el archivo; los filtros de cuenta
  // valen para todo y los de tipo/estado solo para el detalle y el archivo.
  type Detail = { total: number; pageSize: number; items: Array<{ accountNumber: string; state: string; movementType: string }> };
  const detailBody = await movementsDetail as Detail;
  expect(detailBody.total).toBe(movementRows.length);
  await expect(page.getByTestId('movements-detail-row')).toHaveCount(Math.min(detailBody.total, detailBody.pageSize));
  await expect(page.getByTestId('movements-detail-count')).toContainText(`${detailBody.total} movimiento`);
  await expect(page.getByTestId('movements-detail-table')).not.toContainText(/CASH_DEPOSIT|ORIGINAL|CORRECTION/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  const accountRows = movementRows.filter(row => row[2] === integration.accountNumber).length;
  await page.getByTestId('movements-account').fill(integration.accountNumber);
  const byAccount = page.waitForResponse(r => new URL(r.url()).pathname === '/api/accounts/movements/detail');
  const byAccountSummary = page.waitForResponse(r => new URL(r.url()).pathname === '/api/accounts/movements/summary');
  await page.getByTestId('movements-apply').click();
  const accountDetail = await (await byAccount).json() as Detail;
  expect(new URL((await byAccountSummary).url()).searchParams.get('account')).toBe(integration.accountNumber);
  expect(accountDetail.total).toBe(accountRows);
  expect(accountDetail.items.every(item => item.accountNumber === integration.accountNumber)).toBe(true);
  const byType = page.waitForResponse(r => new URL(r.url()).pathname === '/api/accounts/movements/detail');
  await page.getByTestId('movements-type').selectOption('CASH_DEPOSIT');
  const typeDetail = await (await byType).json() as Detail;
  expect(typeDetail.items.every(item => item.movementType === 'CASH_DEPOSIT')).toBe(true);
  // El tipo es el del subledger: incluye sus reversos, que se distinguen por el estado.
  const deposit = /^(Depósito en efectivo|Reverso de depósito|Compensación: )/;
  expect(typeDetail.total).toBe(movementRows.filter(row => row[2] === integration.accountNumber && deposit.test(row[6]!)).length);
  await shot(page, 'movimientos-detalle');
  const filteredDownload = page.waitForEvent('download');
  await page.getByTestId('movements-export').click();
  const filteredRows = parse(readFileSync((await (await filteredDownload).path())!, 'utf8')).slice(1);
  expect(filteredRows.length).toBe(typeDetail.total);
  expect(filteredRows.every(row => row[2] === integration.accountNumber && deposit.test(row[6]!))).toBe(true);
  await page.getByTestId('movements-account').fill('');
  // Un período al revés no consulta y lo explica.
  await page.getByTestId('movements-from').fill(movements.to);
  await page.getByTestId('movements-to').fill('2020-01-01');
  await page.getByTestId('movements-apply').click();
  await expect(page.getByTestId('movements-error')).toContainText('período válido');
  await page.locator('#accounts-tab-accounts').click();

  // 187: una cuenta con saldo no ofrece el cierre ordinario; ofrece cerrarla entregando el saldo. Se prepara y se
  // cancela sin escribir: la entrega y el cierre reales los cubre la suite de PostgreSQL.
  await page.getByTestId('accounts-table').locator(`a[href="/cuentas/${integration.accountId}"]`).click();
  await expect(page.getByTestId('account-number')).toContainText(integration.accountNumber);
  await expect(page.getByTestId('account-close-guidance')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Cerrar cuenta' })).toHaveCount(0);
  const closingContext = page.waitForResponse(r => new URL(r.url()).pathname.endsWith('/closing/context'));
  await page.getByTestId('closing-start').click();
  const preparation = await (await closingContext).json() as { expectedAmount: string; blockers: string[] };
  await expect(page.getByTestId('closing-form')).toBeVisible();
  await expect(page.getByTestId('closing-amount')).toContainText(preparation.expectedAmount.replace(/\B(?=(\d{3})+(?!\d))(?=.*\.)/g, ','));
  if (preparation.blockers.length) {
    await expect(page.getByTestId('closing-blockers')).toContainText(preparation.blockers[0]!);
    await expect(page.getByTestId('closing-submit')).toHaveCount(0);
  } else {
    await expect(page.getByTestId('closing-method-cash')).toBeVisible();
    await expect(page.getByTestId('closing-submit')).toBeDisabled();
    await page.getByTestId('closing-reason').fill('El titular pide cerrar la cuenta');
  }
  await expect(page.locator('main')).not.toContainText(/CASH_WITHDRAWAL|expectedAmount|PROCESSING/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  await shot(page, 'cierre');
  await page.getByTestId('closing-form').getByRole('button', { name: 'Cancelar' }).click();
  await expect(page.getByTestId('closing-form')).toHaveCount(0);

  // Producto con días de inactividad desde el formulario real; el servidor los guarda en la versión y la ficha lo dice.
  await page.goto(`${ready.uiOrigin}/configuracion/cuentas?seccion=productos`);
  await page.getByTestId('product-new').click();
  const product = page.getByRole('dialog', { name: 'Nuevo producto' });
  await product.getByTestId('product-code').fill(`AHO-INA${test.info().project.name.slice(0, 1).toUpperCase()}`);
  await product.getByTestId('product-name').fill('Ahorro con seguimiento');
  await expect(product.getByTestId('product-dormancy')).toHaveAttribute('aria-describedby', 'product-dormancy-help');
  await expect(product.locator('#product-dormancy-help')).toContainText('No bloquea operaciones');
  await product.getByTestId('product-dormancy').fill('365');
  const created = page.waitForResponse(r => r.url().endsWith('/api/accounts/products') && r.request().method() === 'POST');
  await shot(page, 'producto');
  await product.getByTestId('product-save').click();
  const response = await created;
  expect(response.status()).toBe(201);
  expect((await response.json() as { dormancyDays: number }).dormancyDays).toBe(365);
  await expect(page.locator('app-accounts-page')).toContainText('Inactiva tras 365 días sin operaciones del titular');

  // Versión nueva del mismo producto: parte de la vigente, no publica sin cambios y las condiciones nuevas quedan en v2.
  const code = (await response.json() as { code: string }).code;
  const card = page.locator('article.collection-card').filter({ hasText: code });
  await card.getByTestId('product-version').click();
  const version = page.getByRole('dialog', { name: 'Nueva versión' });
  await expect(version.getByTestId('product-version-notice')).toContainText('solicitudes pendientes conservan la versión');
  await expect(version.getByTestId('product-code')).toHaveCount(0);
  await expect(version.getByTestId('product-dormancy')).toHaveValue('365');
  await expect(version.getByTestId('product-unchanged')).toBeVisible();
  await expect(version.getByTestId('product-save')).toBeDisabled();
  await version.getByTestId('product-dormancy').fill('180');
  await version.getByTestId('product-min-balance').fill('250.00');
  await version.getByTestId('product-change-reason').fill('Plazo de inactividad más corto y saldo mínimo');
  await expect(version.getByTestId('product-save')).toHaveText(/Publicar versión 2/);
  await version.getByTestId('product-version-history').locator('summary').click();
  await expect(version.getByTestId('product-version-history')).toContainText('Configuración inicial del producto');
  expect(await version.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await shot(page, 'version');
  const published = page.waitForResponse(r => r.url().endsWith('/versions') && r.request().method() === 'POST');
  await version.getByTestId('product-save').click();
  const publishedResponse = await published;
  expect(publishedResponse.status()).toBe(201);
  const sent = publishedResponse.request().postDataJSON() as { expectedVersion: number; dormancyDays: number; minBalance: string };
  expect(sent).toEqual(expect.objectContaining({ expectedVersion: 1, dormancyDays: 180, minBalance: '250.00' }));
  expect((await publishedResponse.json() as { currentVersion: number }).currentVersion).toBe(2);
  await expect(version).toHaveCount(0);
  await expect(card).toContainText(`${code} · Ahorro a la vista · v2`);
  await expect(card).toContainText('Inactiva tras 180 días sin operaciones del titular');
  await expect(card).toContainText('Saldo mínimo 250.00');

  // Comisión de mantenimiento (188): se solicita desde el producto para un mes futuro, con la exención fiscal y su
  // respaldo; quien la pide no la decide. Ninguna pantalla cobra: lo hace el proceso automático al cerrar el mes.
  const feeView = page.waitForResponse(r => /\/accounts\/products\/[^/]+\/fee-terms$/.test(new URL(r.url()).pathname) && r.request().method() === 'GET').then(r => r.json());
  await card.getByTestId('product-fee').click();
  const fees = page.getByTestId('product-fee-terms');
  const before = await feeView as { firstAllowed: string; current: unknown };
  expect(before.current).toBeNull();
  await expect(fees).toContainText('El producto no cobra comisión de mantenimiento.');
  await fees.getByTestId('fee-terms-new').click();
  const form = fees.getByTestId('fee-terms-form');
  await form.getByTestId('fee-terms-amount').fill('75');
  await form.getByTestId('fee-terms-waiver').fill('10000');
  await form.getByTestId('fee-terms-reason').fill('Comisión de mantenimiento del producto');
  await expect(form.getByTestId('fee-terms-submit')).toBeDisabled();
  await form.getByTestId('fee-terms-tax').check();
  await form.getByTestId('fee-terms-tax-basis').fill('Servicio financiero exento, Ley 253-12');
  await expect(form.getByTestId('fee-terms-from')).toHaveValue(before.firstAllowed);
  expect(before.firstAllowed).toMatch(/^\d{4}-\d{2}-01$/);
  expect(await fees.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await shot(page, 'comision');
  const requested = page.waitForResponse(r => /\/fee-terms$/.test(new URL(r.url()).pathname) && r.request().method() === 'POST');
  await form.getByTestId('fee-terms-submit').click();
  const requestedResponse = await requested;
  expect(requestedResponse.status()).toBe(201);
  expect(requestedResponse.request().postDataJSON()).toEqual(expect.objectContaining({ monthlyFee: '75', waiverBalance: '10000',
    taxTreatment: 'EXEMPT_DOCUMENTED', effectiveFrom: before.firstAllowed }));
  await expect(fees.getByTestId('fee-terms-pending')).toContainText('75.00 al mes');
  await expect(fees.getByTestId('fee-terms-self')).toBeVisible();
  await expect(fees.getByTestId('fee-terms-approve')).toHaveCount(0);
  await expect(fees.getByTestId('fee-terms-new')).toHaveCount(0);
});

// El límite general de la API (por dirección) lo comparten los proyectos: se espera la ventana anunciada cuando queda
// poco presupuesto, como en el E2E integral. No se elevan límites.
let remainingApiRequests = Number.POSITIVE_INFINITY, apiWindowEndsAt = 0;
function trackBudget(target: Page) {
  target.on('response', response => {
    const path = new URL(response.url()).pathname;
    if (!path.startsWith('/api/') || path.startsWith('/api/auth/')) return;
    const remaining = Number(response.headers()['ratelimit-remaining']), reset = Number(response.headers()['ratelimit-reset']);
    if (Number.isFinite(remaining) && Number.isFinite(reset)) { remainingApiRequests = remaining; apiWindowEndsAt = Date.now() + reset * 1000; }
  });
}
async function probeBudget(target: Page) {
  const probe = (await target.request.get(`${ready.uiOrigin}/api/platform/config`)).headers();
  if (Number.isFinite(Number(probe['ratelimit-remaining']))) {
    remainingApiRequests = Number(probe['ratelimit-remaining']); apiWindowEndsAt = Date.now() + Number(probe['ratelimit-reset']) * 1000;
  }
}
async function ensureBudget(target: Page, needed: number) {
  if (remainingApiRequests >= needed) return;
  await target.waitForTimeout(Math.max(0, apiWindowEndsAt - Date.now()) + 1000);
  remainingApiRequests = Number.POSITIVE_INFINITY;
}

test('depósitos bancarios: la transferencia queda en tránsito y la acredita otra persona', async ({ page, browser }) => {
  test.setTimeout(240_000);
  trackBudget(page);
  // El presupuesto real lo dice el servidor: la prueba anterior del archivo ya consumió parte.
  await probeBudget(page);
  const account = ready.accounts[test.info().project.name]!;
  const { integration, approver } = account.accounts160;
  const login = async (target: Page, credentials: { username: string; password: string }) => {
    await target.goto(`${ready.uiOrigin}/acceso`);
    await target.getByLabel(/Correo electrónico o usuario/i).fill(credentials.username);
    await target.locator('input[name="password"][autocomplete="current-password"]').fill(credentials.password);
    await target.getByRole('button', { name: /Entrar a mi cuenta/i }).click();
    await expect(target).not.toHaveURL(/\/acceso(?:\?|$)/);
  };
  // Navegación dentro de la aplicación: cada carga completa renueva la sesión y el límite de autenticación es por dirección.
  const toAccounts = async (target: Page) => {
    const menu = target.getByRole('button', { name: 'Abrir menú', exact: true });
    if (await menu.isVisible()) await menu.click();
    await openSidebarLink(target, /^Cuentas de clientes$/);
  };
  const openAccount = async (target: Page) => {
    await toAccounts(target);
    await target.locator('#accounts-tab-accounts').click();
    await target.getByTestId('accounts-table').locator(`a[href="/cuentas/${integration.accountId}"]`).click();
    await expect(target.getByTestId('account-number')).toContainText(integration.accountNumber);
  };
  await ensureBudget(page, 120);
  await login(page, account);
  const balanceBefore = page.waitForResponse(r => new URL(r.url()).pathname === `/api/accounts/${integration.accountId}` && r.request().method() === 'GET')
    .then(r => r.json());
  await openAccount(page);
  const before = await balanceBefore as { ledgerBalance: string };

  // Registrar no acredita: queda en tránsito, fuera del saldo, y quien lo registró no lo confirma.
  const section = page.getByTestId('account-bank-deposits');
  const context = page.waitForResponse(r => new URL(r.url()).pathname.endsWith('/bank-deposits/context'));
  await section.getByTestId('bank-deposit-new-transfer').click();
  await context;
  const form = section.getByTestId('bank-deposit-form');
  await form.getByTestId('bank-deposit-amount').fill('350.00');
  await form.getByTestId('bank-deposit-reference').fill(`E2E-${test.info().project.name}-${Date.now()}`);
  await form.getByTestId('bank-deposit-payer').fill('Lucía Ahorro');
  expect(await section.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await shot(page, 'deposito-bancario-registro');
  const registered = page.waitForResponse(r => new URL(r.url()).pathname === `/api/accounts/${integration.accountId}/bank-deposits`
    && r.request().method() === 'POST').then(r => r.json());
  await form.getByTestId('bank-deposit-submit').click();
  const registeredBody = await registered as { id: string; status: string };
  expect(registeredBody.status).toBe('RECEIVED');
  await expect(section.getByTestId('bank-deposits-in-transit')).toContainText('350.00');
  const row = section.getByTestId('bank-deposit-row').first();
  await expect(row).toContainText('En tránsito: por confirmar');
  await expect(row).toContainText('Lo registraste: lo confirma otra persona.');
  await expect(row.getByTestId('bank-deposit-confirm')).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText(/RECEIVED|BANK_TRANSFER_IN/);
  await shot(page, 'deposito-bancario-transito');

  // La aprobadora lo confirma desde la bandeja con la evidencia del banco; se acredita y emite el comprobante.
  const { viewport, hasTouch } = test.info().project.use;
  const approverContext = await browser.newContext({ viewport, hasTouch });
  const approverPage = await approverContext.newPage();
  trackBudget(approverPage);
  await ensureBudget(page, 80);
  await login(approverPage, approver);
  const inbox = approverPage.waitForResponse(r => new URL(r.url()).pathname === '/api/accounts/bank-deposits/pending');
  await toAccounts(approverPage);
  expect((await inbox).status()).toBe(200);
  await approverPage.getByRole('tab', { name: /Solicitudes/ }).click();
  const pending = approverPage.getByTestId('pending-bank-deposits-table');
  const pendingRow = pending.getByTestId('pending-bank-deposit-row').filter({ hasText: integration.accountNumber }).first();
  await expect(pendingRow).toContainText('350.00');
  const confirmed = approverPage.waitForResponse(r => /\/api\/accounts\/bank-deposits\/[^/]+\/confirm$/.test(new URL(r.url()).pathname))
    .then(async r => ({ status: r.status(), body: await r.json() as { status: string; voucherNumber: string } }));
  await pendingRow.getByTestId('bank-deposit-confirm-inbox').click();
  const dialog = approverPage.getByRole('alertdialog');
  await dialog.locator('textarea').fill('Extracto del banco, línea 12');
  await dialog.getByRole('button', { name: 'Confirmar y acreditar' }).click();
  const confirmedResponse = await confirmed;
  expect(confirmedResponse.status).toBe(200);
  const credited = confirmedResponse.body;
  expect(credited.status).toBe('CREDITED');
  expect(credited.voucherNumber).toMatch(/MOV-\d{4}-\d{6}/);
  await approverContext.close();

  // De vuelta en la ficha: acreditado, con su comprobante, y el saldo subió exactamente el importe.
  const balanceAfter = page.waitForResponse(r => new URL(r.url()).pathname === `/api/accounts/${integration.accountId}` && r.request().method() === 'GET')
    .then(r => r.json());
  await openAccount(page);
  const after = await balanceAfter as { ledgerBalance: string };
  const cents = (v: string) => BigInt(v.replace('.', ''));
  expect(cents(after.ledgerBalance) - cents(before.ledgerBalance)).toBe(35000n);
  const creditedRow = page.getByTestId('account-bank-deposits').getByTestId('bank-deposit-row').first();
  await expect(creditedRow).toContainText('Acreditado');
  await creditedRow.getByTestId('bank-deposit-voucher-open').click();
  await expect(page.getByTestId('bank-deposit-voucher')).toContainText(credited.voucherNumber);
  await expect(page.getByTestId('bank-deposit-voucher')).toContainText('Extracto del banco, línea 12');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  await shot(page, 'deposito-bancario-acreditado');
});
