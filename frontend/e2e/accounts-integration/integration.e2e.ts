import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { openSidebarLink } from '../navigation';

/**
 * Cuentas de Clientes 2H: validación integral de la interfaz del cajero sobre la
 * compilación de producción, la API real (DPoP, RLS) y PostgreSQL desechable.
 * Completa al E2E de Cuentas con lo que este no recorre: un depósito cuya respuesta
 * se pierde en la red y se reintenta sin duplicarse, la recarga de la sesión a mitad
 * del trabajo, un retiro desde el umbral aprobado por otra persona y entregado en
 * caja, un abono a capital pagado con la cuenta y su anulación desde Pagos, el pago
 * ordinario de un cliente sin cuenta, la bandeja de alertas de débitos automáticos
 * (2H-03: una alerta real del worker, consultada y atendida sin efecto monetario), un
 * usuario sin permisos de Cuentas y los intereses de ahorro (3A): la cuenta remunerada con
 * dos meses acreditados por el worker real, su comprobante MOV impreso y las condiciones
 * nuevas que solicitó el propietario, decididas por otra persona.
 * La semilla (servicios reales) deja una cuenta activa con RD$900.00.
 */
const work = process.env['ONBOARDING_E2E_WORK'];
if (!work?.startsWith('/tmp/algocredito-onboarding-e2e.')) throw new Error('Use el harness desechable.');
type Seed = {
  clientName: string; approver: { username: string; password: string }; loan: { loanId: string; loanNumber: string };
  integration: { accountId: string; accountNumber: string; plainClientName: string; plainLoan: { loanId: string; loanNumber: string };
    mandateLoan: { loanId: string; loanNumber: string };
    alertLoan: { loanId: string; loanNumber: string }; alertAccount: { id: string; accountNumber: string };
    viewer: { username: string; password: string };
    interest: { accountId: string; accountNumber: string; productName: string; credited: string;
      postings: Array<{ voucher: string; amount: string }> } };
};
const ready = JSON.parse(readFileSync(resolve(work, 'ready.json'), 'utf8')) as {
  uiOrigin: string; accounts: Record<string, { username: string; password: string; accounts160: Seed }>;
};

// El límite general de la API (por dirección) lo comparten los proyectos de este proceso: se
// espera la ventana anunciada cuando queda poco presupuesto, como en el E2E de Cuentas. No se elevan límites.
let remainingApiRequests = Number.POSITIVE_INFINITY, apiWindowEndsAt = 0;
function recordBudget(headers: Record<string, string>) {
  const remaining = Number(headers['ratelimit-remaining']), reset = Number(headers['ratelimit-reset']);
  if (Number.isFinite(remaining) && Number.isFinite(reset)) { remainingApiRequests = remaining; apiWindowEndsAt = Date.now() + reset * 1000; }
}
function trackBudget(target: Page) {
  target.on('response', response => {
    const path = new URL(response.url()).pathname;
    if (path.startsWith('/api/') && !path.startsWith('/api/auth/')) recordBudget(response.headers());
  });
}
/** Importe con separador de miles, como lo presenta la UI (texto decimal exacto, sin Number). */
function moneyText(value: string) {
  const [whole, fraction = '00'] = value.split('.');
  return `${whole!.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${fraction.padEnd(2, '0')}`;
}
function addMoney(a: string, b: string) {
  const cents = (text: string) => BigInt(text.replace('.', ''));
  const total = cents(a) + cents(b);
  return `${total / 100n}.${(total % 100n).toString().padStart(2, '0')}`;
}
async function ensureBudget(target: Page, needed: number) {
  if (remainingApiRequests >= needed) return;
  await target.waitForTimeout(Math.max(0, apiWindowEndsAt - Date.now()) + 1000);
  remainingApiRequests = Number.POSITIVE_INFINITY;
}

test('2H y 3A: interfaz del cajero de extremo a extremo con errores de red, recarga, aprobación, pagos con cuenta, anulación e intereses',
  async ({ page, browser }, info) => {
  test.setTimeout(300_000);
  const account = ready.accounts[info.project.name]!;
  const seed = account.accounts160;
  const integration = seed.integration;
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  trackBudget(page);
  recordBudget((await page.request.get(`${ready.uiOrigin}/api/platform/config`)).headers());
  await ensureBudget(page, 200);
  const noOverflow = (target: Page) => target.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);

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
  async function openAccount(target: Page) {
    await navigate(target, /^Cuentas de clientes$/);
    await target.locator('#accounts-tab-accounts').click();
    await target.getByTestId('accounts-table').locator(`a[href="/cuentas/${integration.accountId}"]`).click();
    await expect(target.getByTestId('account-number')).toContainText(integration.accountNumber);
  }

  await login(page, account);
  await openAccount(page);
  await expect(page.getByTestId('account-balance')).toContainText('900.00 DOP');

  // 1. Depósito cuya respuesta se pierde en la red: el servidor lo registró, el navegador ve un fallo.
  // El reintento conserva la clave idempotente: el mismo depósito, sin duplicar efectivo ni saldo.
  let lost = 0;
  await page.route('**/api/accounts/*/deposits', async route => {
    if (route.request().method() === 'POST' && lost === 0) {
      lost += 1;
      await route.fetch();
      return route.abort('connectionreset');
    }
    return route.continue();
  });
  await page.getByTestId('deposit-new').click();
  await page.getByTestId('deposit-amount').fill('200');
  await page.getByTestId('deposit-in-100.00').fill('2');
  await expect(page.getByTestId('deposit-difference')).toContainText('coincide');
  await page.getByTestId('deposit-review').click();
  await page.getByTestId('deposit-submit').click();
  // 2H-04: el formulario dice que el depósito está protegido contra duplicados y deja los mismos datos fijos.
  await expect(page.getByTestId('deposit-error')).toContainText('protegido contra duplicados');
  await expect(page.getByTestId('deposit-review')).toHaveCount(0);
  await expect(page.getByTestId('deposit-submit')).toHaveText('Comprobar y reintentar');
  expect(lost).toBe(1);
  // Sin intercepción para el reintento; el cuerpo se lee en cuanto llega (Chromium puede descartarlo después).
  await page.unroute('**/api/accounts/*/deposits');
  const bodies: Array<{ status: number; text: string }> = [];
  const onDeposit = (response: import('@playwright/test').Response) => {
    if (/\/api\/accounts\/[^/]+\/deposits$/.test(response.url()) && response.request().method() === 'POST') {
      response.text().then(text => bodies.push({ status: response.status(), text }), () => undefined);
    }
  };
  page.on('response', onDeposit);
  await page.getByTestId('deposit-submit').click();
  await expect.poll(() => bodies.length, { timeout: 15_000 }).toBeGreaterThan(0);
  page.off('response', onDeposit);
  const replay = { status: bodies[0]!.status, body: JSON.parse(bodies[0]!.text) as { replayed?: boolean; voucherNumber: string } };
  expect(replay.status).toBeLessThan(300);
  expect(replay.body.replayed, 'el reintento devuelve el depósito ya registrado').toBe(true);
  await expect(page.getByTestId('deposit-voucher')).toContainText(replay.body.voucherNumber);
  await expect(page.getByTestId('account-balance')).toContainText('1,100.00 DOP');
  await expect(page.getByTestId('deposits-table').locator('tbody tr').filter({ hasText: '200.00' })).toHaveCount(1);

  // 2. Recarga a mitad del trabajo: la sesión se restaura y la cuenta conserva su estado.
  await page.reload();
  await expect(page.getByTestId('account-number')).toContainText(integration.accountNumber);
  await expect(page.getByTestId('account-balance')).toContainText('1,100.00 DOP');

  // 3. Abono a capital con la cuenta desde Pagos, y su anulación integral.
  await ensureBudget(page, 80);
  await navigate(page, /^Pagos$/);
  await page.getByRole('button', { name: /Registrar pago/ }).first().click();
  const payment = page.getByRole('dialog', { name: 'Registrar pago' });
  await payment.getByRole('button', { name: 'Formulario completo' }).click();
  await payment.locator('input[name="loanSearch"]').fill(seed.loan.loanNumber);
  const context = page.waitForResponse(r => /\/api\/accounts\/loan-payments\/context\?/.test(r.url()));
  await payment.locator('.loan-results').getByRole('option').filter({ hasText: seed.loan.loanNumber }).click();
  expect((await context).status()).toBe(200);
  await payment.getByRole('button', { name: /Abonar a capital/ }).click();
  await payment.getByRole('button', { name: /Reducir cantidad de cuotas/ }).click();
  await payment.locator('[data-funding="ACCOUNT"]').click();
  await payment.locator(`[data-account="${integration.accountNumber}"]`).click();
  await expect(payment.locator(`[data-account="${integration.accountNumber}"]`)).toContainText('1,100.00');
  const previewed300 = page.waitForResponse(r => r.url().endsWith('/api/payments/preview')
    && Number(r.request().postDataJSON()?.amount) === 300);
  await payment.locator('app-money-input input').fill('300');
  await previewed300;
  await payment.locator('input[name="identityVerified"]').check();
  await payment.locator('input[name="authorizationReference"]').fill(`FORM-2H-${info.project.name}`);
  await payment.getByRole('button', { name: 'Confirmar abono a capital' }).click();
  const confirm = page.getByRole('alertdialog');
  await expect(confirm).toContainText(integration.accountNumber);
  const paid = page.waitForResponse(r => /\/api\/accounts\/[^/]+\/loan-payments$/.test(r.url()) && r.request().method() === 'POST')
    .then(async response => ({ status: response.status(), body: await response.json() as { status: string; receiptNumber: string; voucherNumber: string } }));
  await confirm.getByRole('button', { name: /^Abonar / }).click();
  const paidResponse = await paid;
  expect(paidResponse.status).toBe(201);
  expect(paidResponse.body.status).toBe('EXECUTED');
  const receipt = page.getByRole('dialog').filter({ hasText: 'PAGO REGISTRADO CORRECTAMENTE' });
  await expect(receipt).toContainText(paidResponse.body.receiptNumber);
  expect(await noOverflow(page), 'recibo del abono sin desbordamiento horizontal').toBe(true);
  await receipt.getByRole('button', { name: 'Cerrar' }).click();
  const row = page.locator('tr, .payment-card, .payment-row').filter({ hasText: paidResponse.body.receiptNumber }).first();
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'Anular pago' }).click();
  const voidDialog = page.getByRole('dialog', { name: new RegExp(`Anular ${paidResponse.body.receiptNumber}`) });
  await voidDialog.locator('textarea[name="voidReason"]').fill('Abono registrado por error en la validación 2H');
  const voided = page.waitForResponse(r => /\/api\/payments\/[^/]+\/void$/.test(r.url()) && r.request().method() === 'POST');
  await voidDialog.getByRole('button', { name: 'Anular pago' }).click();
  const voidConfirm = page.getByRole('alertdialog');
  if (await voidConfirm.isVisible().catch(() => false)) await voidConfirm.getByRole('button', { name: 'Anular pago' }).click();
  expect((await voided).status()).toBe(200);
  await expect(voidDialog).toHaveCount(0);
  await openAccount(page);
  await expect(page.getByTestId('account-balance')).toContainText('1,100.00 DOP');
  await expect(page.getByTestId('movements-table')).toContainText(/Abono a capital|Pago de préstamo/);

  // 4. Retiro desde el umbral (1,000.00): reserva, aprobación de otra persona y entrega en caja.
  await ensureBudget(page, 80);
  await page.getByTestId('withdrawal-new').click();
  await page.getByTestId('withdrawal-amount').fill('1100');
  await expect(page.getByTestId('withdrawal-approval-notice')).toBeVisible();
  await page.getByTestId('withdrawal-review').click();
  const requested = page.waitForResponse(r => /\/api\/accounts\/[^/]+\/withdrawals$/.test(r.url()) && r.request().method() === 'POST');
  await page.getByTestId('withdrawal-submit').click();
  expect((await requested).status()).toBe(201);
  await expect(page.getByTestId('withdrawal-requests')).toContainText('La aprueba otra persona.');
  await expect(page.getByTestId('withdrawal-approve')).toHaveCount(0);
  await expect(page.getByTestId('account-held')).toContainText('1,100.00');
  await expect(page.getByTestId('account-balance')).toContainText('1,100.00 DOP');
  const { viewport, hasTouch } = info.project.use;
  const approverContext = await browser.newContext({ viewport, hasTouch });
  const approverPage = await approverContext.newPage();
  trackBudget(approverPage);
  await approverPage.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  await login(approverPage, seed.approver);
  await navigate(approverPage, /^Cuentas de clientes$/);
  await approverPage.getByRole('tab', { name: /Solicitudes/ }).click();
  await expect(approverPage.getByTestId('pending-withdrawals-table')).toContainText(integration.accountNumber);
  await approverPage.getByTestId('pending-withdrawals-table').locator(`a[href="/cuentas/${integration.accountId}"]`).click();
  const approved = approverPage.waitForResponse(r => /\/api\/accounts\/withdrawals\/[^/]+\/approve$/.test(r.url()));
  await approverPage.getByTestId('withdrawal-approve').click();
  expect((await approved).status()).toBe(200);
  await expect(approverPage.getByTestId('withdrawal-requests')).toContainText(/Aprobad/);
  await expect(approverPage.getByTestId('withdrawal-execute'), 'quien aprueba no entrega el efectivo').toHaveCount(0);
  await approverContext.close();
  await openAccount(page);
  await page.getByTestId('withdrawal-execute').click();
  await page.getByTestId('withdrawal-exec-500.00').fill('2');
  await page.getByTestId('withdrawal-exec-100.00').fill('1');
  const delivered = page.waitForResponse(r => /\/api\/accounts\/withdrawals\/[^/]+\/execute$/.test(r.url()));
  await page.getByTestId('withdrawal-deliver').click();
  expect((await delivered).status()).toBe(200);
  await expect(page.getByTestId('withdrawal-voucher')).toContainText(/EG-\d{6}/);
  await expect(page.getByTestId('withdrawal-voucher')).toContainText(/MOV-\d{4}-\d{6}/);
  await expect(page.getByTestId('account-balance')).toContainText('0.00 DOP');
  await expect(page.getByTestId('account-held')).toContainText('0.00');
  expect(await noOverflow(page), 'retiro aprobado sin desbordamiento horizontal').toBe(true);

  // 5. Cliente sin cuenta: la fuente «Cuenta del cliente» no tiene cuentas; paga como siempre por transferencia.
  await ensureBudget(page, 80);
  await navigate(page, /^Pagos$/);
  await page.getByRole('button', { name: /Registrar pago/ }).first().click();
  const plain = page.getByRole('dialog', { name: 'Registrar pago' });
  await plain.getByRole('button', { name: 'Formulario completo' }).click();
  await plain.locator('input[name="loanSearch"]').fill(integration.plainLoan.loanNumber);
  await plain.locator('.loan-results').getByRole('option').filter({ hasText: integration.plainLoan.loanNumber }).click();
  if (await plain.locator('[data-funding="ACCOUNT"]').count()) {
    await plain.locator('[data-funding="ACCOUNT"]').click();
    await expect(plain).toContainText('El prestatario no tiene cuentas a su nombre que puedan pagar este préstamo.');
    await plain.locator('[data-funding="METHOD"]').click();
  }
  await plain.locator('select[name="method"]').selectOption('TRANSFER');
  const previewed500 = page.waitForResponse(r => r.url().endsWith('/api/payments/preview')
    && Number(r.request().postDataJSON()?.amount) === 500);
  await plain.locator('app-money-input input').fill('500');
  await previewed500;
  const reference = plain.locator('input[name="reference"]');
  if (await reference.count()) await reference.fill('BANCO-2H');
  // Cierre 2H (2H-01): una intención que ya no corresponde al préstamo recibe el 409 real del servidor. Para
  // provocarlo de forma determinista se altera solo la huella en tránsito (otra revisión); la UI no registra nada,
  // explica qué cambió, conserva el formulario y no reenvía sola. Después se confirma de nuevo y se cobra.
  let posted = 0;
  await page.route('**/api/payments', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    posted += 1;
    const body = route.request().postDataJSON() as Record<string, unknown>;
    if (posted === 1) {
      expect(body['expectedIntent'], 'el cobro viaja con la huella del resumen').toMatch(/^[0-9a-f]{64}$/);
      return route.continue({ postData: JSON.stringify({ ...body, expectedIntent: '0'.repeat(64) }) });
    }
    return route.continue();
  });
  await plain.getByRole('button', { name: 'Confirmar pago' }).click();
  const staleConfirm = page.getByRole('alertdialog');
  const stalePosted = page.waitForResponse(r => r.url().endsWith('/api/payments') && r.request().method() === 'POST');
  // Tras el 409 la pantalla vuelve a pedir el resumen; la nueva confirmación espera ese resumen.
  const refreshed = stalePosted.then(() => page.waitForResponse(r => r.url().endsWith('/api/payments/preview')
    && Number(r.request().postDataJSON()?.amount) === 500));
  await staleConfirm.getByRole('button', { name: /^Registrar / }).click();
  const staleResponse = await stalePosted;
  expect(staleResponse.status()).toBe(409);
  expect((await staleResponse.json() as { code: string }).code).toBe('PAYMENT_INTENT_STALE');
  await expect(plain.getByTestId('payment-intent-change')).toContainText('No se registró nada');
  await expect(plain.getByTestId('payment-intent-change')).toContainText('iría a: cuota 1');
  await expect(plain.locator('app-money-input input')).toHaveValue(/500/);
  await refreshed;
  expect(posted, 'el 409 no provoca un reenvío automático').toBe(1);
  expect(await noOverflow(page), 'aviso del cambio sin desbordamiento horizontal').toBe(true);
  await plain.getByRole('button', { name: 'Confirmar pago' }).click();
  const plainConfirm = page.getByRole('alertdialog');
  const plainPaid = page.waitForResponse(r => r.url().endsWith('/api/payments') && r.request().method() === 'POST');
  await plainConfirm.getByRole('button', { name: /^Registrar / }).click();
  expect((await plainPaid).status()).toBe(201);
  expect(posted).toBe(2);
  await page.unroute('**/api/payments');
  const plainReceipt = page.getByRole('dialog').filter({ hasText: 'PAGO REGISTRADO CORRECTAMENTE' });
  await expect(plainReceipt).toContainText(/REC-\d{4}-\d{6}/);
  await plainReceipt.getByRole('button', { name: 'Cerrar' }).click();

  // 5b. Cierre 2H (2H-02): un préstamo con débito automático activo avisa en Pagos sin bloquear el cobro manual.
  await ensureBudget(page, 40);
  await page.getByRole('button', { name: /Registrar pago/ }).first().click();
  const withMandate = page.getByRole('dialog', { name: 'Registrar pago' });
  await withMandate.getByRole('button', { name: 'Formulario completo' }).click();
  await withMandate.locator('input[name="loanSearch"]').fill(integration.mandateLoan.loanNumber);
  await withMandate.locator('.loan-results').getByRole('option').filter({ hasText: integration.mandateLoan.loanNumber }).click();
  const notice = withMandate.getByTestId('payment-autodebit-notice');
  await expect(notice).toContainText('Este préstamo tiene un débito automático activo.');
  await expect(notice).toContainText('Comprueba los pagos recientes antes de continuar.');
  await expect(notice).not.toContainText(integration.accountNumber);
  await expect(withMandate.getByRole('button', { name: 'Confirmar pago' })).toBeVisible();
  expect(await noOverflow(page), 'aviso del mandato sin desbordamiento horizontal').toBe(true);
  await withMandate.getByRole('button', { name: 'Cerrar' }).first().click();

  // 5c. Cierre 2H-03: el débito automático sin fondos que el worker real no pudo cobrar aparece en la bandeja de
  // alertas; se consulta, se abre y se marca atendida con una nota. Ninguna acción de la alerta cobra ni reintenta.
  await ensureBudget(page, 60);
  const charging: string[] = [];
  const watchCharges = (request: { url(): string; method(): string }) => {
    // La previsualización de Pagos es un cálculo sin escritura (puede llegar tarde del paso anterior en WebKit).
    const path = new URL(request.url()).pathname;
    if (request.method() !== 'GET' && path !== '/api/payments/preview'
      && /\/api\/(payments|accounts\/[^/]+\/loan-payments|accounts\/autodebit\/mandates)/.test(path)) {
      charging.push(`${request.method()} ${path}`);
    }
  };
  page.on('request', watchCharges);
  await navigate(page, /^Cuentas de clientes$/);
  const alertsTab = page.getByTestId('accounts-tab-alerts');
  await expect(alertsTab.getByTestId('alerts-count')).toHaveText(/^[1-9]\d*$/);
  await alertsTab.click();
  const inbox = page.getByTestId('autodebit-alerts');
  const alertRow = inbox.getByTestId('alert-row').filter({ hasText: integration.alertLoan.loanNumber });
  await expect(alertRow).toContainText('Reintentos agotados');
  await expect(alertRow).toContainText('Fondos insuficientes');
  await expect(alertRow).toContainText('Intentos 1 / 1');
  await expect(alertRow).toContainText(integration.alertAccount.accountNumber);
  expect(await noOverflow(page), 'bandeja de alertas sin desbordamiento horizontal').toBe(true);
  await alertRow.getByTestId('alert-open').click();
  const detail = page.getByTestId('alert-detail');
  await expect(detail.getByTestId('alert-history')).toContainText('Alerta creada');
  await expect(detail.getByTestId('alert-attempts').locator('li')).toHaveCount(1);
  await expect(detail).toContainText('Contactar al titular');
  // Excepciones: desde la alerta se abre el seguimiento del débito. Explica el motivo sin códigos técnicos,
  // ofrece el cobro canónico en Pagos y registra una observación; nada de esto cobra ni reintenta.
  await detail.getByTestId('alert-follow-up').click();
  await expect(detail).toHaveCount(0);
  const followUp = page.getByTestId('exception-detail');
  await expect(followUp).toContainText(integration.alertLoan.loanNumber);
  await expect(followUp.getByTestId('exception-failure')).toContainText('Fondos insuficientes');
  await expect(followUp.getByTestId('exception-failure')).toContainText('Motivo del cliente');
  await expect(followUp.getByTestId('exception-next-step')).toContainText('Cobra la cuota desde Pagos');
  await expect(followUp.getByTestId('exception-collect')).toHaveAttribute('href', new RegExp(`/pagos\\?loanId=${integration.alertLoan.loanId}&accion=nuevo`));
  await expect(followUp).not.toContainText(/SQLSTATE|40P01|55P03|deadlock/i);
  await followUp.locator('textarea').fill('Se contactó a la titular; pagará en caja.');
  const noted = page.waitForResponse(r => /\/api\/accounts\/autodebit\/exceptions\/[^/]+\/notes$/.test(r.url()));
  await followUp.getByTestId('exception-note-save').click();
  expect((await noted).status()).toBe(200);
  await expect(followUp.getByTestId('exception-notes')).toContainText('Se contactó a la titular; pagará en caja.');
  expect(await noOverflow(page), 'seguimiento del débito sin desbordamiento horizontal').toBe(true);
  await followUp.getByRole('button', { name: 'Cerrar' }).last().click();
  const debits = page.getByTestId('autodebit-exceptions');
  await expect(debits.getByTestId('exception-row').filter({ hasText: integration.alertLoan.loanNumber })).toContainText('Requiere atención');
  expect(await noOverflow(page), 'bandeja de débitos sin desbordamiento horizontal').toBe(true);
  await page.getByTestId('autodebit-panel-alerts').click();
  await alertRow.getByTestId('alert-resolve').click();
  const attend = page.getByRole('alertdialog');
  await expect(attend).toContainText('No se reintenta el débito ni se cobra nada');
  await attend.locator('textarea').first().fill('La titular pagará en caja; contacto confirmado.');
  const resolved = page.waitForResponse(r => /\/api\/accounts\/autodebit\/alerts\/[^/]+\/resolve$/.test(r.url()));
  await attend.getByRole('button', { name: 'Marcar atendida', exact: true }).click();
  expect((await resolved).status()).toBe(200);
  await expect(inbox.getByTestId('alert-row').filter({ hasText: integration.alertLoan.loanNumber })).toHaveCount(0);
  await inbox.getByTestId('alerts-view-ATTENDED').click();
  const attendedRow = inbox.getByTestId('alert-row').filter({ hasText: integration.alertLoan.loanNumber });
  await expect(attendedRow).toContainText('Atendida');
  await expect(attendedRow.getByTestId('alert-resolve')).toHaveCount(0);
  page.off('request', watchCharges);
  expect(charging, 'consultar y atender alertas no cobra, no reintenta ni toca mandatos').toEqual([]);

  // 6. Un usuario sin permisos de Cuentas no ve el módulo ni puede abrir una cuenta por dirección.
  await ensureBudget(page, 80);
  const viewerContext = await browser.newContext({ viewport, hasTouch });
  const viewerPage = await viewerContext.newPage();
  trackBudget(viewerPage);
  await viewerPage.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  await login(viewerPage, integration.viewer);
  const menu = viewerPage.getByRole('button', { name: 'Abrir menú', exact: true });
  if (await menu.isVisible()) await menu.click();
  await expect(viewerPage.locator('.sidebar').getByRole('link', { name: /^Cuentas de clientes$/ })).toHaveCount(0);
  const denied = viewerPage.waitForResponse(r => new RegExp(`/api/accounts/${integration.accountId}$`).test(r.url()), { timeout: 15_000 })
    .then(response => response.status()).catch(() => null);
  await viewerPage.goto(`${ready.uiOrigin}/cuentas/${integration.accountId}`);
  const status = await denied;
  if (status !== null) expect(status, 'la API niega la cuenta a quien no tiene permisos').toBe(403);
  await expect(viewerPage.getByTestId('account-number')).toHaveCount(0);
  await viewerContext.close();

  // 7. Fase 3A: la cuenta remunerada muestra tasa, lo acreditado por el worker real y su historia; el comprobante
  // MOV se reimprime. Las condiciones nuevas que solicitó el propietario no las decide él: las aprueba otra persona.
  await ensureBudget(page, 80);
  const saved = integration.interest;
  await page.evaluate(() => {
    const target = window as unknown as { __printed: number; print: () => void };
    target.__printed = 0;
    target.print = () => { target.__printed += 1; };
  });
  await navigate(page, /^Cuentas de clientes$/);
  await page.locator('#accounts-tab-accounts').click();
  await page.getByTestId('accounts-table').locator(`a[href="/cuentas/${saved.accountId}"]`).click();
  await expect(page.getByTestId('account-number')).toContainText(saved.accountNumber);
  await expect(page.getByTestId('account-balance')).toContainText(`${moneyText(addMoney('5000.00', saved.credited))} DOP`);
  const interestSection = page.getByTestId('account-interest');
  await expect(interestSection.getByTestId('interest-rate')).toHaveText('5 %');
  await expect(interestSection.getByTestId('interest-credited')).toContainText(`${moneyText(saved.credited)} DOP`);
  await expect(interestSection.getByTestId('interest-row')).toHaveCount(saved.postings.length);
  const posting = saved.postings[0]!;
  const postingRow = interestSection.getByTestId('interest-row').filter({ hasText: posting.voucher });
  await expect(postingRow).toContainText('Acreditado');
  await postingRow.getByTestId('interest-reprint').click();
  const interestVoucher = interestSection.getByTestId('interest-voucher');
  await expect(interestVoucher).toContainText(posting.voucher);
  await expect(interestVoucher.getByTestId('interest-voucher-amount')).toContainText(`${moneyText(posting.amount)} DOP`);
  await expect(interestVoucher).toContainText('Proceso automático');
  await interestVoucher.getByRole('button', { name: /Imprimir/ }).click();
  expect(await page.evaluate(() => (window as unknown as { __printed: number }).__printed), 'el comprobante se imprime').toBe(1);
  await expect(page.getByTestId('movements-table')).toContainText('Interés acreditado');
  expect(await noOverflow(page), 'intereses de la cuenta sin desbordamiento horizontal').toBe(true);
  await navigate(page, /^Cuentas de clientes$/);
  await page.getByRole('tab', { name: /Solicitudes/ }).click();
  const ownTerms = page.getByTestId('pending-interest-terms-table').locator('tr').filter({ hasText: saved.productName });
  await expect(ownTerms).toContainText('5.5 %');
  await expect(ownTerms).toContainText('decide otra persona');
  await ownTerms.getByTestId('interest-terms-review').click();
  const ownPanel = page.getByTestId('product-interest-terms');
  await expect(ownPanel.getByTestId('interest-terms-self')).toBeVisible();
  await expect(ownPanel.getByTestId('interest-terms-approve'), 'quien solicita no aprueba, tampoco el propietario').toHaveCount(0);
  const deciderContext = await browser.newContext({ viewport, hasTouch });
  const deciderPage = await deciderContext.newPage();
  trackBudget(deciderPage);
  await deciderPage.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  await login(deciderPage, seed.approver);
  await navigate(deciderPage, /^Cuentas de clientes$/);
  await deciderPage.getByRole('tab', { name: /Solicitudes/ }).click();
  await deciderPage.getByTestId('pending-interest-terms-table').locator('tr').filter({ hasText: saved.productName })
    .getByTestId('interest-terms-review').click();
  const deciderPanel = deciderPage.getByTestId('product-interest-terms');
  await expect(deciderPanel.getByTestId('interest-terms-pending')).toContainText('5.5 %');
  await deciderPanel.getByTestId('interest-terms-approve').click();
  const approveTerms = deciderPage.getByRole('alertdialog');
  await expect(approveTerms).toContainText('Lo anterior no cambia');
  const termsApproved = deciderPage.waitForResponse(r => /\/api\/accounts\/interest-terms\/[^/]+\/approve$/.test(r.url()));
  await approveTerms.getByRole('button', { name: 'Aprobar', exact: true }).click();
  expect((await termsApproved).status()).toBe(200);
  await expect(deciderPanel.getByTestId('interest-terms-current')).toContainText('5.5 %');
  await expect(deciderPanel.getByTestId('interest-terms-pending')).toHaveCount(0);
  expect(await noOverflow(deciderPage), 'condiciones de interés sin desbordamiento horizontal').toBe(true);
  await deciderContext.close();

  expect(errors).toEqual([]);
});
