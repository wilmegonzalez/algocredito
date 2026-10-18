import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { openSidebarLink } from '../navigation';

/**
 * Cuentas de Clientes, fases 1 y 1.5, contra la app real, autenticación DPoP y
 * RLS en PostgreSQL desechable. Producto → solicitud → declaración de
 * conflictos → aprobación independiente → número AHO → estados y restricción;
 * autorización legal firmada y coincidencia documental pendiente visible.
 * Ninguna operación monetaria.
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

test('160/161: producto, declaración, aprobación independiente, número, firma y conflictos sin dinero', async ({ page, browser }, info) => {
  const account = ready.accounts[info.project.name]!;
  const seed = account.accounts160;
  const errors: string[] = [], monetary: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (/deposit|withdraw|transfer|balance/i.test(new URL(request.url()).pathname)) monetary.push(request.url()); });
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
  await expect(page.getByTestId('accounts-no-money')).toContainText('Operaciones monetarias no implementadas');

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
  await context.close();

  // El propietario (sin excepción) también declara antes de gestionar.
  await ensureBudget(page, 80);
  await page.reload();
  await declare(page);
  const number = (await page.getByTestId('account-number').textContent())!.trim();
  expect(number).toMatch(/^AHO-\d{4}-\d{6}$/);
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
