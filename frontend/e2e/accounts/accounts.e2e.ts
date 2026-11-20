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
 * MOV) → estado de cuenta → transferencia interna a una segunda cuenta (169,
 * sin Caja, comprobante MOV), otra desde el umbral aprobada por otra persona y
 * reverso aprobado por otra persona (comprobantes reimpresos) → pago de una
 * cuota del préstamo de la titular con su cuenta desde Pagos (170, fuente
 * «Cuenta del cliente», recibo REC con la cuenta debitada y comprobante MOV) → estados y
 * restricción; autorización legal firmada y coincidencia documental pendiente visible.
 */
const work = process.env['ONBOARDING_E2E_WORK'];
if (!work?.startsWith('/tmp/algocredito-onboarding-e2e.')) throw new Error('Use el harness desechable.');
const ready = JSON.parse(readFileSync(resolve(work, 'ready.json'), 'utf8')) as {
  uiOrigin: string; accounts: Record<string, { username: string; password: string;
    accounts160: { clientId: string; clientName: string; conflictClientName: string; approver: { username: string; password: string };
      loan: { loanId: string; loanNumber: string } } }>;
};
const MONEY = /depositar|retirar|transferir|ajustar saldo|editar saldo/i;
const TRANSFER_API = /\/api\/accounts\/(?:[^/]+\/transfers|transfers\/|transfer-reversals\/)/;

// El límite de la API es por dirección y los proyectos comparten 127.0.0.1: se
// espera la ventana anunciada cuando queda poco presupuesto, sin elevar límites.
let remainingApiRequests = Number.POSITIVE_INFINITY, apiWindowEndsAt = 0;
function recordBudget(headers: Record<string, string>) {
  const remaining = Number(headers['ratelimit-remaining']), reset = Number(headers['ratelimit-reset']);
  if (Number.isFinite(remaining) && Number.isFinite(reset)) { remainingApiRequests = remaining; apiWindowEndsAt = Date.now() + reset * 1000; }
}
function trackBudget(target: Page) {
  target.on('response', response => {
    // /api/auth/* responde con las cabeceras de su propio límite (20 por 15 min), no del general.
    const path = new URL(response.url()).pathname;
    if (path.startsWith('/api/') && !path.startsWith('/api/auth/')) recordBudget(response.headers());
  });
}
// Cada proyecto corre en otro proceso de Playwright: el presupuesto observado no pasa
// de uno a otro. Se consulta al servidor antes de empezar (una solicitud pública).
async function probeBudget(target: Page) {
  recordBudget((await target.request.get(`${ready.uiOrigin}/api/platform/config`)).headers());
}
// Cada carga completa (goto/reload) restaura la sesión con POST /auth/refresh. Ese
// límite de autenticación (20 por ventana de 15 min) también es por dirección y los
// tres proyectos lo comparten; esperar su ventana excede el tiempo de la prueba. Cada
// recorrido admite como máximo REFRESH_BUDGET cargas completas; el resto navega por la SPA.
const REFRESH_BUDGET = 6;
let refreshes = 0;
function countRefreshes(target: Page) {
  target.on('request', request => { if (new URL(request.url()).pathname === '/api/auth/refresh') refreshes += 1; });
}
/**
 * 2H-08: la barra superior cabe entera en el viewport. `.app-frame` recorta lo que
 * sobresale (overflow-x: clip), así que el ancho del documento no lo delata: se mide
 * cada elemento visible de la barra, que no se monten entre sí la búsqueda y las
 * acciones, y el menú de cuenta abierto.
 */
async function topbarReport(target: Page) {
  return target.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const visible = (element: Element) => { const r = element.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const outside = [...document.querySelectorAll('.topbar *')].filter(visible).filter(element => {
      const r = element.getBoundingClientRect();
      return r.right > width + 1 || r.left < -1;
    }).slice(0, 6).map(element => `${element.tagName.toLowerCase()}.${[...element.classList].join('.')}[${Math.round(element.getBoundingClientRect().left)}-${Math.round(element.getBoundingClientRect().right)}/${width}]`);
    const search = document.querySelector('.topbar app-global-search')?.getBoundingClientRect();
    const actions = document.querySelector('.topbar .top-actions')?.getBoundingClientRect();
    if (search && actions && search.width > 0 && search.right > actions.left + 1) outside.push(`búsqueda sobre acciones [${Math.round(search.right)}>${Math.round(actions.left)}]`);
    return outside;
  });
}
async function accountMenuFits(target: Page) {
  const toggle = target.locator('app-account-menu .account-switch');
  await toggle.click();
  const menu = target.locator('app-account-menu .account-menu');
  await expect(menu).toBeVisible();
  const box = await menu.evaluate(element => { const r = element.getBoundingClientRect(); return { left: r.left, right: r.right, width: document.documentElement.clientWidth }; });
  await toggle.click();
  await expect(menu).toBeHidden();
  return box.left >= -1 && box.right <= box.width + 1;
}

async function ensureBudget(target: Page, needed: number) {
  if (remainingApiRequests >= needed) return;
  await target.waitForTimeout(Math.max(0, apiWindowEndsAt - Date.now()) + 1000);
  remainingApiRequests = Number.POSITIVE_INFINITY;
}

test('160–171: producto, declaración, aprobación, número, firma, conflictos, subledger, depósito, retiro, estado de cuenta, transferencia, pago de préstamo y débito automático', async ({ page, browser }, info) => {
  const account = ready.accounts[info.project.name]!;
  const seed = account.accounts160;
  const errors: string[] = [], monetary: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  // 169: las transferencias solo viajan por sus rutas propias; ninguna otra ruta mueve fondos entre cuentas.
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (/transfer/i.test(path) && !TRANSFER_API.test(path)) monetary.push(request.url());
  });
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  trackBudget(page);
  refreshes = 0; countRefreshes(page);
  test.setTimeout(330_000);

  async function login(target: Page, credentials: { username: string; password: string }) {
    await target.goto(`${ready.uiOrigin}/acceso`);
    await target.getByLabel(/Correo electrónico o usuario/i).fill(credentials.username);
    await target.locator('input[name="password"][autocomplete="current-password"]').fill(credentials.password);
    const response = target.waitForResponse(r => r.url().endsWith('/api/auth/login'));
    await target.getByRole('button', { name: /Iniciar sesión/i }).click();
    expect((await response).status()).toBe(200);
    await expect(target).not.toHaveURL(/\/acceso(?:\?|$)/);
  }
  async function navigate(target: Page, label: RegExp) {
    // The route can change before the application shell has finished mounting.
    await expect(target.locator('.sidebar')).toBeAttached();
    const menu = target.getByRole('button', { name: 'Abrir menú', exact: true });
    if (await menu.isVisible() && !/mobile-open/.test(await target.locator('.sidebar').getAttribute('class') ?? '')) await menu.click();
    await openSidebarLink(target, label);
  }
  // Reabre una cuenta por la SPA (volver a la lista y elegirla): recarga sus datos sin
  // cargar la página completa, así no consume el límite de /auth/refresh.
  async function reopenAccount(target: Page, url: string) {
    const id = new URL(url).pathname.split('/').pop()!;
    const back = target.locator('a.back-link');
    if (await back.count()) await back.click();
    await expect(target).toHaveURL(/\/cuentas(?:\?|$)/);
    await target.locator('#accounts-tab-accounts').click();
    await target.getByTestId('accounts-table').locator(`a[href="/cuentas/${id}"]`).click();
    await expect(target).toHaveURL(new RegExp(`/cuentas/${id}$`));
    await expect(target.getByTestId('account-number')).toBeVisible();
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

  await probeBudget(page);
  await ensureBudget(page, 150);
  await login(page, account);
  await navigate(page, /^Cuentas de clientes$/);
  // La vista principal ya no ocupa espacio con el aviso técnico extenso; con el módulo habilitado no hay aviso de licencia.
  await expect(page.getByTestId('accounts-tab-accounts').or(page.locator('#accounts-tab-accounts'))).toBeVisible();
  await expect(page.getByTestId('accounts-no-money')).toHaveCount(0);
  await expect(page.getByTestId('accounts-commercial-unavailable')).toHaveCount(0);
  // Filtros: Buscar queda en la misma fila que el selector y el selector usa los
  // colores del tema (también en oscuro), no el estilo nativo.
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    // Buscar comparte fila con el último selector en todos los anchos.
    const search = page.locator('.accounts-filters input'), status = page.locator('#accounts-activity');
    const button = page.locator('.accounts-filters').getByRole('button', { name: 'Buscar', exact: true });
    await expect(button).toBeVisible();
    const [s1, b1] = [await status.boundingBox(), await button.boundingBox()];
    expect(Math.abs((s1!.y + s1!.height / 2) - (b1!.y + b1!.height / 2)), `Buscar alineado con los filtros (${scheme})`).toBeLessThan(6);
    const colors = await page.evaluate(() => {
      const of = (selector: string) => getComputedStyle(document.querySelector(selector)!);
      // El campo de búsqueda pinta su fondo en el contenedor con icono (.search-box).
      return { input: of('.accounts-filters .search-box').backgroundColor, select: of('#accounts-status').backgroundColor,
        text: of('#accounts-status').color, inputText: of('.accounts-filters input').color };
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
  await page.getByRole('main').getByRole('link',{name:'Configuración de cuentas',exact:true}).click();
  await page.getByRole('tab',{name:/Habilitación de tipos de cuenta/}).click();
  await expect(page.getByTestId('account-types')).toContainText('Solicitud aprobada');
  await expect(page.getByTestId('account-types')).toContainText('Todavía no disponible');
  await expect(page.getByTestId('account-types')).not.toContainText(/DEPOSIT_TAKING|CUSTOMER_BALANCE|INTERNAL_ONLY/);
  await expect(page.getByTestId('class-signature').first()).toContainText('Documento firmado verificado');

  // Producto.
  await page.getByRole('tab', { name: /^Productos de cuentas/ }).click();
  await page.getByTestId('product-new').click();
  const product = page.getByRole('dialog', { name: 'Nuevo producto' });
  await product.getByTestId('product-code').fill(`AHO-${info.project.name.slice(0, 3).toUpperCase()}`);
  await product.getByTestId('product-name').fill('Ahorro E2E');
  await product.getByLabel('Exigir documento de identidad vigente').uncheck();
  await product.getByTestId('product-transfers').check();
  // 169: doble control de transferencias desde 500.00.
  await product.locator('input[name="transferApprovalThreshold"]').fill('500');
  // 170: la titular puede pagar sus préstamos con la cuenta, sin umbral de aprobación.
  await product.getByTestId('product-loan-payments').check();
  // 171: y autorizar débitos automáticos de sus cuotas.
  await product.getByTestId('product-loan-autodebit').check();
  const created = page.waitForResponse(r => r.url().endsWith('/api/accounts/products') && r.request().method() === 'POST');
  await product.getByTestId('product-save').click();
  expect((await created).status()).toBe(201);
  await expect(page.locator('app-accounts-page')).toContainText('Ahorro E2E');

  // Solicitud de apertura por el propietario.
  await page.getByRole('link',{name:'Ir a Cuentas de clientes'}).click();
  await page.getByTestId('accounts-open').click();
  const opening = page.getByRole('dialog', { name: 'Solicitar apertura' });
  await opening.getByTestId('opening-client-search').fill('Lucía');
  await opening.getByRole('button', { name: 'Buscar', exact: true }).click();
  await opening.getByLabel(/Lucía Ahorro/).click();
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
  trackBudget(approverPage); countRefreshes(approverPage);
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
  // 165/166: request, independent decision and real cash return with a new CJ/MOV. Two full reloads
  // (one on /cuentas, which also reads the autodebit alert counter since 172) need a larger reserve.
  await ensureBudget(page, 90);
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

  // 169: segunda cuenta del mismo titular y transferencia interna, sin Caja.
  await ensureBudget(page, 80);
  await navigate(page, /^Cuentas de clientes$/);
  await page.getByTestId('accounts-open').click();
  const second = page.getByRole('dialog', { name: 'Solicitar apertura' });
  await second.getByTestId('opening-client-search').fill('Lucía');
  await second.getByRole('button', { name: 'Buscar', exact: true }).click();
  await second.getByLabel(/Lucía Ahorro/).click();
  const requestedSecond = page.waitForResponse(r => r.url().endsWith('/api/accounts') && r.request().method() === 'POST');
  await second.getByTestId('opening-submit').click();
  expect((await requestedSecond).status()).toBe(201);
  await expect(page.getByTestId('account-number')).toContainText('Número pendiente');
  const secondUrl = page.url();
  await ensureBudget(approverPage, 40);
  await reopenAccount(approverPage, secondUrl);
  await approverPage.getByTestId('account-approve').click();
  await confirmWithReason(approverPage, 'Aprobar y activar', 'Segunda cuenta sintética');
  await expect(approverPage.getByTestId('account-number')).toContainText(/AHO-\d{4}-\d{6}/);
  const secondNumber = (await approverPage.getByTestId('account-number').textContent())!.trim();
  await ensureBudget(page, 60);
  await reopenAccount(page, accountUrl);
  await page.getByTestId('transfer-new').click();
  await expect(page.getByTestId('transfer-form')).toBeVisible();
  await expect(page.getByTestId('transfer-available')).toContainText('1,490.00');
  await page.getByTestId('transfer-destination').fill(secondNumber);
  const looked = page.waitForResponse(r => /\/transfers\/destination\?/.test(r.url()));
  await page.getByTestId('transfer-lookup').click();
  expect((await looked).status()).toBe(200);
  await expect(page.getByTestId('transfer-destination-card')).toContainText(secondNumber);
  await expect(page.getByTestId('transfer-destination-holder')).toContainText('mismo titular');
  await page.getByTestId('transfer-amount').fill('200');
  await page.getByTestId('transfer-concept').fill('Ahorro programado');
  if (process.env['ACCOUNTS_E2E_SCREENSHOTS']) {
    await page.getByTestId('account-transfers').screenshot({
      path: resolve(process.env['ACCOUNTS_E2E_SCREENSHOTS'], `transfer-form-${info.project.name}.png`), animations: 'disabled' });
  }
  await page.getByTestId('transfer-review').click();
  await expect(page.getByTestId('transfer-summary')).toContainText('200.00');
  const transferred = page.waitForResponse(r => /\/api\/accounts\/[^/]+\/transfers$/.test(r.url()) && r.request().method() === 'POST');
  await page.getByTestId('transfer-submit').click();
  expect((await transferred).status()).toBe(201);
  await expect(page.getByTestId('transfer-voucher')).toContainText(/MOV-\d{4}-\d{6}/);
  await expect(page.getByTestId('transfer-voucher-amount')).toContainText('200.00');
  if (process.env['ACCOUNTS_E2E_SCREENSHOTS']) {
    await page.getByTestId('transfer-voucher').screenshot({
      path: resolve(process.env['ACCOUNTS_E2E_SCREENSHOTS'], `transfer-voucher-${info.project.name}.png`), animations: 'disabled' });
  }
  await expect(page.getByTestId('transfers-table')).toContainText('Enviada');
  await expect(page.getByTestId('transfers-table')).toContainText(secondNumber);
  await expect(page.getByTestId('account-balance')).toContainText('1,300.00 DOP');
  expect(await noOverflow(page), 'transferencias sin desbordamiento horizontal').toBe(true);
  // 169: desde el umbral es una solicitud con reserva en el origen; quien la pidió no la aprueba.
  await ensureBudget(page, 60);
  await page.getByTestId('transfer-new').click();
  await page.getByTestId('transfer-destination').fill(secondNumber);
  const lookedAgain = page.waitForResponse(r => /\/transfers\/destination\?/.test(r.url()));
  await page.getByTestId('transfer-lookup').click();
  expect((await lookedAgain).status()).toBe(200);
  await page.getByTestId('transfer-amount').fill('600');
  await page.getByTestId('transfer-concept').fill('Fondo de emergencia');
  await expect(page.getByTestId('transfer-approval-notice')).toBeVisible();
  await page.getByTestId('transfer-review').click();
  await expect(page.getByTestId('transfer-summary')).toContainText('Solicitud sujeta a aprobación');
  const requestedTransfer = page.waitForResponse(r => /\/api\/accounts\/[^/]+\/transfers$/.test(r.url()) && r.request().method() === 'POST');
  await page.getByTestId('transfer-submit').click();
  expect((await requestedTransfer).status()).toBe(201);
  await expect(page.getByTestId('transfer-requests')).toContainText('600.00');
  await expect(page.getByTestId('transfer-requests')).toContainText('Pendiente de aprobación');
  await expect(page.getByTestId('transfer-requests')).toContainText('La aprueba otra persona.');
  await expect(page.getByTestId('transfer-approve')).toHaveCount(0);
  await expect(page.getByTestId('account-balance')).toContainText('1,300.00 DOP');
  await expect(page.getByTestId('account-available')).toContainText('690.00');
  // 169: reverso de la primera transferencia: lo solicita el propietario y lo aprueba otra persona.
  await page.getByTestId('transfers-table').getByTestId('transfer-reverse').click();
  await page.getByTestId('transfer-reversal-reason').fill('Transferencia duplicada por el titular');
  await page.getByTestId('transfer-reversal-evidence').fill('Solicitud firmada del titular, sintética');
  const reversalRequested = page.waitForResponse(r => /\/api\/accounts\/transfers\/[^/]+\/reversals$/.test(r.url()) && r.request().method() === 'POST');
  await page.getByTestId('transfer-reversal-submit').click();
  expect((await reversalRequested).status()).toBe(201);
  await expect(page.getByTestId('transfers-table')).toContainText('Reverso: Pendiente de aprobación');
  // Otra persona aprueba la transferencia desde su bandeja (la aprobación la ejecuta).
  await ensureBudget(approverPage, 60);
  await approverPage.locator('a.back-link').click();
  await approverPage.getByRole('tab', { name: /Solicitudes/ }).click();
  await approverPage.getByTestId('pending-transfers-table').getByRole('link', { name: number }).click();
  const approvedTransfer = approverPage.waitForResponse(r => /\/api\/accounts\/transfers\/[^/]+\/approve$/.test(r.url()));
  await approverPage.getByTestId('transfer-requests').getByTestId('transfer-approve').click();
  expect((await approvedTransfer).status()).toBe(200);
  await expect(approverPage.getByTestId('transfer-requests')).toHaveCount(0);
  await expect(approverPage.getByTestId('transfers-table')).toContainText('Fondo de emergencia');
  // …y el reverso pendiente, con el asiento inverso.
  await approverPage.locator('a.back-link').click();
  await approverPage.getByRole('tab', { name: /Solicitudes/ }).click();
  await expect(approverPage.getByTestId('pending-reversals-table')).toContainText('200.00');
  const approvedReversal = approverPage.waitForResponse(r => /\/api\/accounts\/transfer-reversals\/[^/]+\/approve$/.test(r.url()));
  await approverPage.getByTestId('pending-reversals-table').getByTestId('reversal-approve').click();
  await confirmWithReason(approverPage, 'Aprobar y revertir', 'Reverso revisado por persona independiente');
  expect((await approvedReversal).status()).toBe(200);
  await expect(approverPage.getByTestId('pending-transfer-reversals')).toContainText('Sin reversos por decidir');
  // Origen: 1,500 − 200 − 600 + 200 = 900; destino: 200 + 600 − 200 = 600. Comprobantes reimprimibles.
  await ensureBudget(page, 60);
  await reopenAccount(page, accountUrl);
  await expect(page.getByTestId('account-balance')).toContainText('900.00 DOP');
  await expect(page.getByTestId('account-available')).toContainText('890.00');
  await expect(page.getByTestId('transfers-table')).toContainText('Reverso: Ejecutada');
  await page.getByTestId('transfers-table').getByRole('button', { name: 'Reverso', exact: true }).click();
  await expect(page.getByTestId('transfer-voucher')).toContainText('Comprobante de reverso');
  await expect(page.getByTestId('transfer-voucher')).toContainText(/MOV-\d{4}-\d{6}/);
  await expect(page.getByTestId('transfer-voucher-amount')).toContainText('200.00');
  await page.evaluate(() => { (window as unknown as { printed: number }).printed = 0;
    window.print = () => { (window as unknown as { printed: number }).printed += 1; }; });
  await page.getByTestId('transfer-voucher').getByRole('button', { name: 'Imprimir' }).click();
  expect(await page.evaluate(() => (window as unknown as { printed: number }).printed)).toBe(1);
  await page.getByTestId('transfer-voucher').getByRole('button', { name: 'Cerrar' }).click();
  await page.getByTestId('transfers-table').getByTestId('transfer-reprint').first().click();
  await expect(page.getByTestId('transfer-voucher')).toContainText('Comprobante de transferencia');
  await page.getByTestId('transfer-voucher').getByRole('button', { name: 'Cerrar' }).click();
  expect(await noOverflow(page), 'doble control y reverso sin desbordamiento horizontal').toBe(true);
  await reopenAccount(approverPage, secondUrl);
  await expect(approverPage.getByTestId('account-balance')).toContainText('600.00 DOP');
  await expect(approverPage.getByTestId('transfers-table')).toContainText('Recibida');

  // 170: pago de una cuota del préstamo de la titular con su cuenta, desde Pagos.
  // Mismo cobro canónico (reparto, recibo REC, contabilidad), débito MOV en la cuenta, sin Caja.
  await ensureBudget(page, 80);
  await navigate(page, /^Pagos$/);
  await page.getByRole('button', { name: /Registrar pago/ }).first().click();
  const payment = page.getByRole('dialog', { name: 'Registrar pago' });
  await payment.getByRole('button', { name: 'Formulario completo' }).click();
  await payment.locator('input[name="loanSearch"]').fill(seed.loan.loanNumber);
  const context170 = page.waitForResponse(r => /\/api\/accounts\/loan-payments\/context\?/.test(r.url()));
  await payment.locator('.loan-results').getByRole('option').filter({ hasText: seed.loan.loanNumber }).click();
  expect((await context170).status()).toBe(200);
  await payment.locator('[data-funding="ACCOUNT"]').click();
  await expect(payment.locator('select[name="method"]')).toHaveCount(0);
  await expect(payment.locator('select[name="cashSessionId"]')).toHaveCount(0);
  await payment.locator(`[data-account="${number}"]`).click();
  await expect(payment.locator(`[data-account="${number}"]`)).toContainText('890.00');
  // Cierre 2H: se confirma sobre el resumen del servidor de este importe (lleva la huella de la intención).
  const previewed500 = page.waitForResponse(r => r.url().endsWith('/api/payments/preview')
    && Number(r.request().postDataJSON()?.amount) === 500);
  await payment.locator('app-money-input input').fill('500');
  await previewed500;
  await payment.locator('input[name="identityVerified"]').check();
  await payment.locator('input[name="authorizationReference"]').fill(`FORM-E2E-${info.project.name}`);
  if (process.env['ACCOUNTS_E2E_SCREENSHOTS']) {
    await payment.screenshot({ path: resolve(process.env['ACCOUNTS_E2E_SCREENSHOTS'], `loan-payment-form-${info.project.name}.png`),
      animations: 'disabled' });
  }
  await payment.getByRole('button', { name: 'Confirmar pago' }).click();
  const confirmPay = page.getByRole('alertdialog');
  await expect(confirmPay).toContainText(number);
  const paid = page.waitForResponse(r => /\/api\/accounts\/[^/]+\/loan-payments$/.test(r.url()) && r.request().method() === 'POST');
  // El recibo que se muestra, imprime y descarga es el HTML del backend; el contenido se comprueba en
  // esa respuesta, la misma que el visor pone en su marco aislado.
  // Se lee en cuanto llega: Chromium puede descartar el cuerpo si se pide más tarde.
  // El recibo puede pedirse más de una vez (vista y marco): se guardan todos los cuerpos
  // legibles y se usa el primero que llegue; uno descartado por el navegador no cuenta.
  const receiptBodies: string[] = [];
  const onReceipt = (response: import('@playwright/test').Response) => {
    if (/\/api\/payments\/[^/]+\/receipt\.html$/.test(response.url())) {
      response.text().then(body => { if (body) receiptBodies.push(body); }, () => undefined);
    }
  };
  page.on('response', onReceipt);
  const receiptHtml = expect.poll(() => receiptBodies.length, { timeout: 15_000 }).toBeGreaterThan(0)
    .then(() => { page.off('response', onReceipt); return receiptBodies[0]!; });
  await confirmPay.getByRole('button', { name: /^Pagar / }).click();
  const paidResponse = await paid;
  expect(paidResponse.status()).toBe(201);
  const paidBody = await paidResponse.json() as { status: string; receiptNumber: string; voucherNumber: string };
  expect(paidBody.status).toBe('EXECUTED');
  expect(paidBody.receiptNumber).toMatch(/^REC-\d{4}-\d{6}$/);
  expect(paidBody.voucherNumber).toMatch(/^MOV-\d{4}-\d{6}$/);
  const receiptDialog = page.getByRole('dialog').filter({ hasText: 'PAGO REGISTRADO CORRECTAMENTE' });
  await expect(receiptDialog).toContainText(paidBody.receiptNumber);
  const receiptDocument = await receiptHtml;
  expect(receiptDocument).toContain(paidBody.receiptNumber);
  expect(receiptDocument).toContain('Cuenta debitada');
  expect(receiptDocument).toContain(paidBody.voucherNumber);
  expect(receiptDocument).toContain('Débito a cuenta del cliente');
  await expect(receiptDialog.locator('.receipt-frame')).toBeVisible();
  expect(await noOverflow(page), 'recibo del pago con cuenta sin desbordamiento horizontal').toBe(true);
  await receiptDialog.getByRole('button', { name: 'Cerrar' }).click();
  // La cuenta: 900 − 500 = 400; el pago con su comprobante MOV en el historial y en el estado de cuenta.
  await ensureBudget(page, 60);
  await navigate(page, /^Cuentas de clientes$/);
  await reopenAccount(page, accountUrl);
  await expect(page.getByTestId('account-balance')).toContainText('400.00 DOP');
  const loanPaymentsTable = page.getByTestId('loan-payments-table');
  await expect(loanPaymentsTable).toContainText(seed.loan.loanNumber);
  await expect(loanPaymentsTable).toContainText(paidBody.receiptNumber);
  await loanPaymentsTable.getByTestId('loan-payment-reprint').first().click();
  await expect(page.getByTestId('loan-payment-voucher')).toContainText(paidBody.voucherNumber);
  await expect(page.getByTestId('loan-payment-voucher-amount')).toContainText('500.00');
  await page.getByTestId('loan-payment-voucher').getByRole('button', { name: 'Imprimir' }).click();
  expect(await page.evaluate(() => (window as unknown as { printed: number }).printed)).toBe(2);
  await page.getByTestId('loan-payment-voucher').getByRole('button', { name: 'Cerrar' }).click();
  expect(await noOverflow(page), 'pagos de préstamos de la cuenta sin desbordamiento horizontal').toBe(true);

  // 171: débito automático. La empresa lo habilita en su configuración; la titular
  // autoriza en persona (formulario archivado) desde el préstamo y otra persona aprueba.
  await ensureBudget(page, 60);
  await page.locator('a.back-link').click();
  await page.getByRole('main').getByRole('link',{name:'Configuración de cuentas',exact:true}).click();
  await page.getByRole('tab',{name:/Débitos automáticos/}).click();
  const settingsForm = page.getByTestId('autodebit-settings');
  await settingsForm.getByLabel('Permitir cobros automáticos de cuotas').check();
  await settingsForm.locator('input[name="windowStart"]').fill('00:00');
  await settingsForm.locator('input[name="windowEnd"]').fill('23:59');
  await settingsForm.locator('input[name="reason"]').fill('Política sintética del harness');
  const settingsSaved = page.waitForResponse(r => r.url().endsWith('/api/accounts/autodebit/settings') && r.request().method() === 'PUT');
  await settingsForm.getByRole('button', { name: 'Guardar configuración' }).click();
  expect((await settingsSaved).status()).toBe(200);
  await navigate(page, /^Préstamos$/);
  await expect(page).toHaveURL(/\/prestamos$/);
  await expect(page.getByRole('main').getByRole('heading', {name:'Préstamos',exact:true})).toBeVisible();
  await page.getByRole('main').locator(`a[href="/prestamos/${seed.loan.loanId}"]:visible`).first().click();
  await expect(page).toHaveURL(new RegExp(`/prestamos/${seed.loan.loanId}$`));
  // Los débitos automáticos viven en la pestaña Pagos del expediente.
  await page.getByRole('tab', { name: /^Pagos/ }).click();
  const autodebit = page.getByTestId('autodebit-mandates');
  await expect(autodebit).toBeVisible();
  await autodebit.getByTestId('autodebit-register').click();
  const mandateForm = autodebit.getByTestId('autodebit-form');
  await mandateForm.locator('select[name="accountId"]').selectOption(new URL(accountUrl).pathname.split('/').pop()!);
  await mandateForm.locator('input[name="maxAmount"]').fill('600');
  await mandateForm.getByLabel('Formulario firmado archivado en físico').check();
  await mandateForm.getByTestId('autodebit-reference').fill(`FORM-E2E-${info.project.name}`);
  await mandateForm.locator('input[name="archive"]').fill('Archivo de la sucursal principal');
  await mandateForm.getByTestId('autodebit-identity').check();
  await mandateForm.getByTestId('autodebit-informed').check();
  await expect(mandateForm.getByTestId('autodebit-summary')).toContainText('Queda por aprobar por otra persona');
  if (process.env['ACCOUNTS_E2E_SCREENSHOTS']) {
    await mandateForm.screenshot({ path: resolve(process.env['ACCOUNTS_E2E_SCREENSHOTS'], `autodebit-form-${info.project.name}.png`),
      animations: 'disabled' });
  }
  // El cuerpo se lee en cuanto llega: Chromium puede descartarlo si se pide más tarde.
  const registered = page.waitForResponse(r => r.url().endsWith('/api/accounts/autodebit/mandates') && r.request().method() === 'POST')
    .then(async response => ({ status: response.status(), body: await response.json() as { status: string } }));
  await mandateForm.getByTestId('autodebit-submit').click();
  const registeredResponse = await registered;
  expect(registeredResponse.status).toBe(201);
  expect(registeredResponse.body.status).toBe('PENDING_APPROVAL');
  await expect(autodebit.getByTestId('autodebit-table')).toContainText('Por aprobar');
  await expect(autodebit.getByTestId('autodebit-table')).toContainText('La aprueba otra persona');
  // Si algo desborda, el mensaje nombra los elementos más externos que salen del ancho.
  const overflowing = await page.evaluate(() => {
    const width = document.documentElement.clientWidth + 1;
    const clipped = (element: Element) => {
      for (let node = element.parentElement; node && node !== document.body; node = node.parentElement) {
        if (!node.classList.contains('app-frame') && getComputedStyle(node).overflowX !== 'visible') return true;
      }
      return false;
    };
    return [...document.querySelectorAll('body *')].filter(element => element.getBoundingClientRect().right > width && !clipped(element))
      .slice(0, 5).map(element => `${element.closest('[_nghost-ng-c0],app-loan-documents,app-autodebit-mandates,app-amortization-schedule')?.tagName.toLowerCase() ?? ''} ${element.tagName.toLowerCase()}.${[...element.classList].join('.')}[${Math.round(element.getBoundingClientRect().right)}/${width}]`);
  });
  // La sección de débitos automáticos cabe en su ancho y en la pantalla (los avisos
  // emergentes y el resto de la ficha quedan fuera de esta comprobación; se registran).
  if (overflowing.length) console.log(`[${info.project.name}] fuera del ancho en la ficha del préstamo: ${overflowing.join(', ')}`);
  // 2H-08: barra superior y menú de cuenta completos en la ficha del préstamo; en escritorio también con
  // menos ancho útil (1280 y 1024 px equivalen a un zoom de 113 % y 141 % sobre 1440 px).
  const projectViewport = page.viewportSize()!;
  for (const width of info.project.name === 'desktop' ? [projectViewport.width, 1280, 1024] : [projectViewport.width]) {
    if (width !== page.viewportSize()!.width) await page.setViewportSize({ width, height: projectViewport.height });
    expect(await topbarReport(page), `barra superior completa a ${width}px`).toEqual([]);
    expect(await accountMenuFits(page), `menú de cuenta dentro de la pantalla a ${width}px`).toBe(true);
    expect(await noOverflow(page), `ficha del préstamo sin desplazamiento horizontal a ${width}px`).toBe(true);
  }
  if (page.viewportSize()!.width !== projectViewport.width) await page.setViewportSize(projectViewport);
  expect(await autodebit.evaluate(element => element.scrollWidth <= element.clientWidth + 1
    && element.getBoundingClientRect().right <= document.documentElement.clientWidth + 1),
  'débitos automáticos del préstamo sin desbordamiento horizontal').toBe(true);
  // Otra persona aprueba desde su bandeja de Cuentas.
  await ensureBudget(approverPage, 60);
  await navigate(approverPage, /^Cuentas de clientes$/);
  await approverPage.getByRole('tab', { name: /Solicitudes/ }).click();
  const inbox = approverPage.getByTestId('pending-autodebit');
  await expect(inbox).toContainText(seed.loan.loanNumber);
  const approvedMandate = approverPage.waitForResponse(r => /\/api\/accounts\/autodebit\/mandates\/[^/]+\/approve$/.test(r.url()))
    .then(async response => ({ status: response.status(), body: await response.json() as { status: string } }));
  await inbox.getByTestId('autodebit-inbox-approve').first().click();
  await confirmWithReason(approverPage, 'Aprobar', 'Autorización revisada por persona independiente');
  const approvedResponse = await approvedMandate;
  expect(approvedResponse.status).toBe(200);
  expect(approvedResponse.body.status).toBe('ACTIVE');
  await expect(inbox).toContainText('Sin débitos automáticos por aprobar');
  // La cuenta debitada muestra el mandato activo (navegación SPA).
  await navigate(page, /^Cuentas de clientes$/);
  await reopenAccount(page, accountUrl);
  await expect(page.getByTestId('autodebit-table')).toContainText(`FORM-E2E-${info.project.name}`);
  await expect(page.getByTestId('autodebit-table')).toContainText('Activo');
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

  // 3B A: registration uses the real customer form; client review and account approval remain separate.
  await ensureBudget(page, 90);
  await navigate(page, /^Cuentas de clientes$/);
  await page.getByTestId('accounts-open').click();
  const presencial = page.getByRole('dialog', {name:'Solicitar apertura'});
  await presencial.getByTestId('opening-new-client').click();
  const customerForm = page.getByRole('dialog', {name:'Nuevo cliente'});
  await customerForm.locator('[name="firstName"]').fill('María');
  await customerForm.locator('[name="lastName"]').fill('Presencial');
  await customerForm.locator('[name="documentType"]').selectOption('PASSPORT');
  await customerForm.locator('[name="documentNumber"]').fill('B' + Date.now().toString());
  await customerForm.locator('[name="issuingCountry"]').fill('DO');
  await customerForm.locator('[name="phone"]').fill('8095550133');
  await customerForm.locator('[name="email"]').fill('presencial@example.test');
  const createdClient = page.waitForResponse(r => r.url().endsWith('/api/clients') && r.request().method()==='POST');
  await customerForm.getByRole('button', {name:'Guardar cliente',exact:true}).click();
  const createdResponse = await createdClient;
  expect(createdResponse.status()).toBe(201);
  const newClient = await createdResponse.json() as {id:string;approvalStatus:string};
  if (newClient.approvalStatus !== 'APPROVED') {
    await expect(presencial.getByTestId('opening-client-pending')).toContainText('No se ha reservado cupo');
    await expect(presencial.getByTestId('opening-submit')).toBeDisabled();
    await navigate(approverPage, /^Clientes$/);
    await approverPage.getByPlaceholder('Buscar por nombre, documento o teléfono…').fill('María Presencial');
    await approverPage.getByRole('button', {name:'Acciones de María Presencial',exact:true}).click();
    await approverPage.getByRole('menuitem', {name:'Aprobar cliente',exact:true}).click();
    const reviewedClient = approverPage.waitForResponse(r => r.url().endsWith(`/api/clients/${newClient.id}/review`));
    await approverPage.getByRole('alertdialog').getByRole('button', {name:'Aprobar cliente',exact:true}).click();
    expect((await reviewedClient).status()).toBe(200);
    await presencial.getByRole('button', {name:'Comprobar aprobación'}).click();
  }
  await expect(presencial.getByTestId('opening-conditions')).toContainText('Requisitos comprobados');
  await expect(presencial.getByTestId('opening-submit')).toBeEnabled();
  await presencial.screenshot({path:info.outputPath('apertura-presencial.png')});
  const sent = page.waitForResponse(r=>r.url().endsWith('/api/accounts') && r.request().method()==='POST');
  await presencial.getByTestId('opening-submit').click();expect((await sent).status()).toBe(201);
  await expect(page.getByTestId('account-balance')).toContainText('0.00 DOP');
  await expect(page.getByTestId('account-approve')).toHaveCount(0);
  const presencialUrl = page.url();
  await navigate(approverPage, /^Cuentas de clientes$/);
  await approverPage.getByRole('tab',{name:/Solicitudes/}).click();
  await approverPage.getByTestId('requests-search').fill('María Presencial');
  await expect(approverPage.getByTestId('requests-table')).toContainText('María Presencial');
  await approverPage.getByTestId('requests-table').getByRole('link',{name:'María Presencial'}).click();
  await approverPage.getByTestId('account-approve').click();
  await confirmWithReason(approverPage,'Aprobar y activar','Revisión independiente de apertura presencial');
  await expect(approverPage.getByTestId('account-status')).toContainText('Activa');
  await reopenAccount(page,presencialUrl);
  await expect(page.getByTestId('account-balance')).toContainText('0.00 DOP');
  await expect(page.getByTestId('movements-empty')).toBeVisible();
  await expect(page.getByTestId('account-opening-next')).toBeVisible();
  await expect(page.getByTestId('deposit-new')).toBeVisible();

  await context.close();
  expect(monetary).toEqual([]);
  expect(errors).toEqual([]);
  console.log(`[${info.project.name}] POST /auth/refresh: ${refreshes}`);
  expect(refreshes, 'cargas completas que consumen el límite compartido de /auth/refresh').toBeLessThanOrEqual(REFRESH_BUDGET);
});
