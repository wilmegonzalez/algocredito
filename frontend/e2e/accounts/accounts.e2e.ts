import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { openSidebarLink } from '../navigation';

/**
 * Cuentas de Clientes, fases 1 a 2C, contra la app real, autenticación DPoP y
 * RLS en PostgreSQL desechable. Producto → solicitud → declaración de
 * conflictos → aprobación independiente → número AHO → retención → depósito en
 * efectivo en la caja del propietario (Caja, Contabilidad y subledger juntos,
 * comprobante MOV) → retiro en efectivo desde la misma caja (EG, comprobante
 * MOV) → estados y restricción; autorización legal firmada y coincidencia
 * documental pendiente visible. Ninguna transferencia.
 */
const work = process.env['ONBOARDING_E2E_WORK'];
if (!work?.startsWith('/tmp/algocredito-onboarding-e2e.')) throw new Error('Use el harness desechable.');
const ready = JSON.parse(readFileSync(resolve(work, 'ready.json'), 'utf8')) as {
  uiOrigin: string; accounts: Record<string, { username: string; password: string;
    accounts160: { clientId: string; clientName: string; conflictClientName: string; approver: { username: string; password: string } } }>;
};
const MONEY = /depositar|retirar|transferir|ajustar saldo|editar saldo/i;

// El límite de la API es por dirección y los proyectos comparten 127.0.0.1: se
// espera la ventana anunciada cuando queda poco presupuesto, sin elevar límites.
let remainingApiRequests = Number.POSITIVE_INFINITY, apiWindowEndsAt = 0;
function trackBudget(target: Page) {
  target.on('response', response => {
    if (!new URL(response.url()).pathname.startsWith('/api/')) return;
    const headers = response.headers();
    const remaining = Number(headers['ratelimit-remaining']), reset = Number(headers['ratelimit-reset']);
    if (Number.isFinite(remaining) && Number.isFinite(reset)) { remainingApiRequests = remaining; apiWindowEndsAt = Date.now() + reset * 1000; }
  });
}
async function ensureBudget(target: Page, needed: number) {
  if (remainingApiRequests >= needed) return;
  await target.waitForTimeout(Math.max(0, apiWindowEndsAt - Date.now()) + 1000);
  remainingApiRequests = Number.POSITIVE_INFINITY;
}

test('160–168: producto, declaración, aprobación, número, firma, conflictos, subledger, depósito, retiro y estado de cuenta', async ({ page, browser }, info) => {
  const account = ready.accounts[info.project.name]!;
  const seed = account.accounts160;
  const errors: string[] = [], monetary: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  // 164: depósitos y retiros son las operaciones monetarias; las transferencias no existen.
  page.on('request', request => { if (/transfer/i.test(new URL(request.url()).pathname)) monetary.push(request.url()); });
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  trackBudget(page);
  test.setTimeout(240_000);

  async function login(target: Page, credentials: { username: string; password: string }) {
    await target.goto(`${ready.uiOrigin}/acceso`);
    await target.getByLabel(/Correo electrónico o usuario/i).fill(credentials.username);
    await target.locator('input[name="password"][autocomplete="current-password"]').fill(credentials.password);
    const response = target.waitForResponse(r => r.url().endsWith('/api/auth/login'));
    await target.getByRole('button', { name: /Entrar a mi cuenta/i }).click();
    expect((await response).status()).toBe(200);
    await expect(target).not.toHaveURL(/\/acceso(?:\?|$)/);
  }
  async function navigate(target: Page, label: RegExp) {
    const menu = target.getByRole('button', { name: 'Abrir menú', exact: true });
    if (await menu.isVisible() && !/mobile-open/.test(await target.locator('.sidebar').getAttribute('class') ?? '')) await menu.click();
    await openSidebarLink(target, label);
  }
  async function confirmWithReason(target: Page, confirm: string, reason: string) {
    const dialog = target.getByRole('alertdialog');
    await dialog.locator('textarea').first().fill(reason);
    await dialog.getByRole('button', { name: confirm, exact: true }).click();
    await expect(dialog).toHaveCount(0);
  }
  // 161: quien aprueba o gestiona necesita una declaración vigente, registrada por sí mismo.
  // Navegación SPA desde el aviso del detalle y regreso: respeta el límite de la API.
  async function declare(target: Page) {
    await target.getByTestId('declaration-required').getByRole('link', { name: 'Mi perfil' }).click();
    await expect(target).toHaveURL(/\/perfil$/);
    await target.getByTestId('profile-integrity-tab').click();
    await expect(target.getByTestId('declaration-required')).toBeVisible();
    await target.getByTestId('declaration-start').click();
    const saved = target.waitForResponse(r => r.url().endsWith('/api/me/conflict-declaration') && r.request().method() === 'POST');
    await target.getByTestId('declaration-submit').click();
    expect((await saved).status()).toBe(201);
    await expect(target.getByTestId('declaration-state')).toContainText('Vigente');
    await expect(target.getByTestId('my-accounts')).toContainText('No tienes cuentas vinculadas');
    expect(await target.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1),
      'integridad sin desbordamiento horizontal').toBe(true);
    await target.goBack();
    await expect(target.getByTestId('account-number')).toBeVisible();
  }

  await ensureBudget(page, 150);
  await login(page, account);
  await navigate(page, /^Cuentas de clientes$/);
  await expect(page.getByTestId('accounts-no-money')).toContainText('Depósitos y retiros en efectivo disponibles');
  // Filtros: Buscar queda en la misma fila que el selector y el selector usa los
  // colores del tema (también en oscuro), no el estilo nativo.
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    const search = page.locator('.accounts-filters input'), status = page.locator('.accounts-filters select');
    const button = page.locator('.accounts-filters').getByRole('button', { name: 'Buscar', exact: true });
    await expect(button).toBeVisible();
    const [s1, b1] = [await status.boundingBox(), await button.boundingBox()];
    expect(Math.abs((s1!.y + s1!.height / 2) - (b1!.y + b1!.height / 2)), `Buscar alineado con el estado (${scheme})`).toBeLessThan(6);
    const colors = await page.evaluate(() => {
      const of = (selector: string) => getComputedStyle(document.querySelector(selector)!);
      return { input: of('.accounts-filters input').backgroundColor, select: of('.accounts-filters select').backgroundColor,
        text: of('.accounts-filters select').color, inputText: of('.accounts-filters input').color };
    });
    expect(colors.select, `selector con el fondo del tema (${scheme})`).toBe(colors.input);
    expect(colors.text).toBe(colors.inputText);
    if (process.env['ACCOUNTS_E2E_SCREENSHOTS']) {
      await page.locator('.surface').filter({ has: search }).screenshot({
        path: resolve(process.env['ACCOUNTS_E2E_SCREENSHOTS'], `filters-${info.project.name}-${scheme}.png`), animations: 'disabled' });
    }
  }
  await page.emulateMedia({ colorScheme: 'light' });

  // Configuración autorizada: solo ahorro a la vista está habilitado.
  await page.getByRole('tab', { name: /Configuración autorizada/ }).click();
  await expect(page.getByTestId('account-types')).toContainText('Habilitado');
  await expect(page.getByTestId('account-types')).toContainText('Reservado');
  await expect(page.getByTestId('class-signature').first()).toContainText('Firma verificada · clave e2e-harness');

  // Producto.
  await page.getByRole('tab', { name: /Productos/ }).click();
  await page.getByTestId('product-new').click();
  const product = page.getByRole('dialog', { name: 'Nuevo producto' });
  await product.getByTestId('product-code').fill(`AHO-${info.project.name.slice(0, 3).toUpperCase()}`);
  await product.getByTestId('product-name').fill('Ahorro E2E');
  await product.getByLabel('Exigir documento de identidad vigente').uncheck();
  const created = page.waitForResponse(r => r.url().endsWith('/api/accounts/products') && r.request().method() === 'POST');
  await product.getByTestId('product-save').click();
  expect((await created).status()).toBe(201);
  await expect(page.locator('app-accounts-page, main')).toContainText('Ahorro E2E');

  // Solicitud de apertura por el propietario.
  await page.getByTestId('accounts-open').click();
  const opening = page.getByRole('dialog', { name: 'Solicitar apertura' });
  await opening.getByTestId('opening-client-search').fill('Lucía');
  await opening.getByRole('button', { name: 'Buscar', exact: true }).click();
  await opening.getByLabel(/Lucía Ahorro/).check();
  const requested = page.waitForResponse(r => r.url().endsWith('/api/accounts') && r.request().method() === 'POST');
  await opening.getByTestId('opening-submit').click();
  expect((await requested).status()).toBe(201);
  await expect(page.getByTestId('account-number')).toContainText('Número pendiente');
  await expect(page.getByTestId('self-approval-blocked')).toBeVisible();
  await expect(page.getByTestId('account-approve')).toHaveCount(0);
  await expect(page.getByTestId('account-balance')).toContainText('0.00 DOP');
  const accountUrl = page.url();
  const noOverflow = (target: Page) => target.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);
  expect(await noOverflow(page), 'detalle sin desbordamiento horizontal').toBe(true);

  // Aprobación independiente por otra persona.
  const { viewport, isMobile, hasTouch } = info.project.use;
  const context = await browser.newContext({ viewport, isMobile, hasTouch });
  const approverPage = await context.newPage();
  await approverPage.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  trackBudget(approverPage);
  await ensureBudget(page, 80);
  await login(approverPage, seed.approver);
  await approverPage.goto(accountUrl);
  await expect(approverPage.getByTestId('declaration-required')).toBeVisible();
  await expect(approverPage.getByTestId('account-approve')).toHaveCount(0);
  await declare(approverPage);
  expect(await noOverflow(approverPage), 'acciones del aprobador dentro del viewport').toBe(true);
  await expect(approverPage.getByTestId('account-approve')).toBeInViewport();
  await approverPage.getByTestId('account-approve').click();
  await confirmWithReason(approverPage, 'Aprobar y activar', 'Verificación sintética del harness');
  await expect(approverPage.getByTestId('account-number')).toContainText(/AHO-\d{4}-\d{6}/);
  await expect(approverPage.getByTestId('account-status')).toContainText('Activa');
  // El aprobador no tiene accounts.manage: no ve suspender ni cerrar.
  await expect(approverPage.getByRole('button', { name: 'Suspender' })).toHaveCount(0);

  // El propietario (sin excepción) también declara antes de gestionar.
  await ensureBudget(page, 80);
  await page.reload();
  await declare(page);
  const number = (await page.getByTestId('account-number').textContent())!.trim();
  expect(number).toMatch(/^AHO-\d{4}-\d{6}$/);
  // 162: saldos del subledger calculados por el servidor; cuenta nueva en cero.
  await expect(page.getByTestId('account-balance')).toContainText('0.00 DOP');
  await expect(page.getByTestId('account-available')).toContainText('0.00');
  await expect(page.getByTestId('movements-empty')).toBeVisible();
  // Retención administrativa: no cambia el contable; el disponible queda negativo, sin recorte.
  await page.getByTestId('hold-new').click();
  await page.getByTestId('hold-amount').fill('10');
  await page.getByTestId('hold-reason').fill('Retención sintética del harness');
  const held = page.waitForResponse(r => /\/api\/accounts\/[^/]+\/holds$/.test(r.url()) && r.request().method() === 'POST');
  await page.getByTestId('hold-submit').click();
  expect((await held).status()).toBe(201);
  await expect(page.getByTestId('account-held')).toContainText('10.00');
  await expect(page.getByTestId('account-available')).toContainText('-10.00');
  await expect(page.getByTestId('available-negative')).toBeVisible();
  await expect(page.getByTestId('account-balance')).toContainText('0.00 DOP');
  // Quien la colocó no la libera.
  await expect(page.getByTestId('hold-release')).toHaveCount(0);
  expect(await noOverflow(page), 'subledger sin desbordamiento horizontal').toBe(true);
  // 163: depósito en efectivo del titular en la jornada del propietario: recibe 2000, entrega 500 de cambio.
  await ensureBudget(page, 40);
  await page.getByTestId('deposit-new').click();
  await expect(page.getByTestId('deposit-form')).toBeVisible();
  await page.getByTestId('deposit-amount').fill('1500');
  await page.getByTestId('deposit-in-2000.00').fill('1');
  await page.getByTestId('deposit-out-500.00').fill('1');
  await expect(page.getByTestId('deposit-difference')).toContainText('coincide');
  await page.getByTestId('deposit-review').click();
  await expect(page.getByTestId('deposit-summary')).toContainText('1,500.00');
  const deposited = page.waitForResponse(r => /\/api\/accounts\/[^/]+\/deposits$/.test(r.url()) && r.request().method() === 'POST');
  await page.getByTestId('deposit-submit').click();
  expect((await deposited).status()).toBe(201);
  await expect(page.getByTestId('deposit-voucher')).toContainText(/MOV-\d{4}-\d{6}/);
  await expect(page.getByTestId('voucher-amount')).toContainText('1,500.00');
  await expect(page.getByTestId('account-balance')).toContainText('1,500.00 DOP');
  await expect(page.getByTestId('account-available')).toContainText('1,490.00');
  await expect(page.getByTestId('movements-table')).toContainText('Depósito en efectivo');
  await expect(page.getByTestId('deposits-table')).toContainText(/CJ-\d{6}/);
  expect(await noOverflow(page), 'depósito sin desbordamiento horizontal').toBe(true);
  // 164: retiro en efectivo del titular desde la misma caja: entrega 3 billetes de 100.
  await ensureBudget(page, 40);
  await page.getByTestId('withdrawal-new').click();
  await expect(page.getByTestId('withdrawal-form')).toBeVisible();
  await expect(page.getByTestId('withdrawal-available')).toContainText('1,490.00');
  await page.getByTestId('withdrawal-amount').fill('300');
  await page.getByTestId('withdrawal-out-100.00').fill('3');
  await expect(page.getByTestId('withdrawal-difference')).toContainText('coinciden');
  if (process.env['ACCOUNTS_E2E_SCREENSHOTS']) {
    await page.getByTestId('account-withdrawals').screenshot({
      path: resolve(process.env['ACCOUNTS_E2E_SCREENSHOTS'], `withdrawal-form-${info.project.name}.png`), animations: 'disabled' });
  }
  await page.getByTestId('withdrawal-review').click();
  await expect(page.getByTestId('withdrawal-summary')).toContainText('300.00');
  const withdrawn = page.waitForResponse(r => /\/api\/accounts\/[^/]+\/withdrawals$/.test(r.url()) && r.request().method() === 'POST');
  await page.getByTestId('withdrawal-submit').click();
  expect((await withdrawn).status()).toBe(201);
  await expect(page.getByTestId('withdrawal-voucher')).toContainText(/MOV-\d{4}-\d{6}/);
  await expect(page.getByTestId('withdrawal-voucher')).toContainText(/EG-\d{6}/);
  await expect(page.getByTestId('withdrawal-voucher-amount')).toContainText('300.00');
  if (process.env['ACCOUNTS_E2E_SCREENSHOTS']) {
    await page.getByTestId('withdrawal-voucher').screenshot({
      path: resolve(process.env['ACCOUNTS_E2E_SCREENSHOTS'], `withdrawal-voucher-${info.project.name}.png`), animations: 'disabled' });
  }
  await expect(page.getByTestId('account-balance')).toContainText('1,200.00 DOP');
  await expect(page.getByTestId('account-available')).toContainText('1,190.00');
  await expect(page.getByTestId('movements-table')).toContainText('Retiro en efectivo');
  await expect(page.getByTestId('withdrawals-table')).toContainText(/EG-\d{6}/);
  expect(await noOverflow(page), 'retiro sin desbordamiento horizontal').toBe(true);
  // 165/166: request, independent decision and real cash return with a new CJ/MOV.
  await ensureBudget(page, 60);
  const operations = page.getByTestId('account-operations');
  await operations.getByRole('button', { name: 'Nueva solicitud', exact: true }).click();
  await operations.locator('select[name="kind"]').selectOption('WITHDRAWAL_REVERSAL');
  const original = await operations.locator('select[name="original"] option').last().getAttribute('value');
  expect(original).toBeTruthy();
  await operations.locator('select[name="original"]').selectOption(original!);
  await operations.locator('textarea[name="reason"]').fill('Devolución real de retiro sintético');
  await operations.locator('textarea[name="evidence"]').fill('Acta sintética del cliente y autorización para recibir efectivo');
  const requestedReturn = page.waitForResponse(r => /\/api\/accounts\/[^/]+\/operations$/.test(r.url()) && r.request().method()==='POST');
  await operations.getByRole('button',{name:'Enviar a revisión',exact:true}).click();
  expect((await requestedReturn).status()).toBe(200);
  await expect(operations).toContainText('Por decidir');
  await approverPage.reload();
  const reviewerOperations = approverPage.getByTestId('account-operations');
  await reviewerOperations.locator('.operation-row').filter({hasText:'Recibir devolución de un retiro'}).getByRole('button',{name:'Ver detalle'}).click();
  await reviewerOperations.locator('textarea').fill('Evidencia revisada por persona independiente');
  await reviewerOperations.getByRole('button',{name:'Aprobar',exact:true}).click();
  await expect(reviewerOperations.getByTestId('operation-detail')).toContainText('Aprobada');
  await page.reload();
  const approvedOperations = page.getByTestId('account-operations');
  await approvedOperations.getByRole('button',{name:'Preparar en caja',exact:true}).click();
  await approvedOperations.getByLabel('Unidades de 100.00',{exact:true}).fill('3');
  await approvedOperations.locator('textarea[name="executionEvidence"]').fill('Efectivo sintético devuelto, contado y firmado');
  await approvedOperations.getByRole('checkbox',{name:'Confirmo la recepción o entrega física del efectivo indicado.'}).check();
  const compensated = page.waitForResponse(r=>/\/api\/accounts\/operations\/[^/]+\/execute$/.test(r.url())&&r.request().method()==='POST');
  await approvedOperations.getByRole('button',{name:'Registrar operación',exact:true}).click();
  expect((await compensated).status()).toBe(200);
  await expect(approvedOperations.locator('.voucher')).toContainText(/MOV-\d{4}-\d{6}/);
  await expect(approvedOperations.locator('.voucher')).toContainText(/CJ-\d{6}/);
  await expect(page.getByTestId('account-balance')).toContainText('1,500.00 DOP');
  expect(await noOverflow(page), 'devolución sin desbordamiento horizontal').toBe(true);
  // 168: estado de cuenta del mes en curso (fecha de la empresa): consulta, emisión y PDF verificado.
  await ensureBudget(page, 40);
  const consulted = page.waitForResponse(r => /\/api\/accounts\/[^/]+\/statement\?/.test(r.url()) && r.request().method() === 'GET');
  await page.getByTestId('statement-consult').click();
  expect((await consulted).status()).toBe(200);
  await expect(page.getByTestId('statement-opening')).toContainText('0.00 DOP');
  await expect(page.getByTestId('statement-closing')).toContainText('1,500.00 DOP');
  await expect(page.getByTestId('statement-table')).toContainText('Reverso de retiro');
  await expect(page.getByTestId('statement-table')).toContainText(/MOV-\d{4}-\d{6}/);
  const issuedStatement = page.waitForResponse(r => /\/api\/accounts\/[^/]+\/statements$/.test(r.url()) && r.request().method() === 'POST');
  await page.getByTestId('statement-generate').click();
  expect((await issuedStatement).status()).toBe(201);
  await expect(page.getByTestId('statement-generated')).toContainText(/EDC-\d{4}-\d{6}/);
  await expect(page.getByTestId('statement-documents')).toContainText(/EDC-\d{4}-\d{6}/);
  const downloading = page.waitForEvent('download');
  await page.getByTestId('statement-download-new').click();
  const statementFile = await downloading;
  expect(statementFile.suggestedFilename()).toMatch(/^EDC-\d{4}-\d{6}\.pdf$/);
  expect(readFileSync(await statementFile.path()).subarray(0, 8).toString('latin1')).toBe('%PDF-1.4');
  if (process.env['ACCOUNTS_E2E_SCREENSHOTS']) {
    await page.getByTestId('account-statements').screenshot({
      path: resolve(process.env['ACCOUNTS_E2E_SCREENSHOTS'], `statements-${info.project.name}.png`), animations: 'disabled' });
  }
  expect(await noOverflow(page), 'estado de cuenta sin desbordamiento horizontal').toBe(true);
  await context.close();
  await page.getByRole('button', { name: 'Suspender', exact: true }).click();
  await confirmWithReason(page, 'Suspender', 'Suspensión sintética');
  await expect(page.getByTestId('account-status')).toContainText('Suspendida');
  await page.locator('#restriction').selectOption('NO_DEBITS');
  await page.getByRole('button', { name: 'Aplicar', exact: true }).click();
  await confirmWithReason(page, 'Aplicar', 'Restricción sintética');
  await expect(page.getByTestId('account-restriction')).toContainText('Sin débitos');
  await expect(page.getByTestId('account-events')).toContainText('Apertura aprobada');
  await expect(page.getByTestId('account-events')).toContainText('Cuenta suspendida');
  const labels = await page.getByRole('button').allTextContents();
  expect(labels.some(label => MONEY.test(label))).toBe(false);

  // Ficha del cliente: la cuenta aparece en «Cuentas y cumplimiento».
  await ensureBudget(page, 60);
  await page.goto(`${ready.uiOrigin}/clientes/${seed.clientId}`);
  await page.getByRole('tab', { name: /Cuentas y cumplimiento/ }).click();
  await expect(page.getByTestId('client-accounts')).toContainText(number);
  await expect(page.getByTestId('client-affiliations')).toBeVisible();
  await expect(page.getByTestId('client-compliance')).toBeVisible();

  // Coincidencia documental pendiente: visible con documento enmascarado.
  await ensureBudget(page, 40);
  await page.goto(`${ready.uiOrigin}/cuentas?pestana=conflicts`);
  const links = page.getByTestId('identity-links');
  await expect(links).toContainText(seed.conflictClientName);
  await expect(links).toContainText('Coincidencia documental');
  await expect(links).toContainText('•••5673');
  await expect(links).not.toContainText('00112345673');
  expect(await noOverflow(page), 'conflictos sin desbordamiento horizontal').toBe(true);

  expect(monetary).toEqual([]);
  expect(errors).toEqual([]);
});
