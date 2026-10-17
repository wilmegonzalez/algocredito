import { test, expect, type Page } from '@playwright/test';
import { readFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { openSidebarLink } from '../navigation';

const work = process.env['ONBOARDING_E2E_WORK'];
if (!work?.startsWith('/tmp/algocredito-onboarding-e2e.')) throw new Error('Use el harness desechable.');
const ready = JSON.parse(readFileSync(resolve(work, 'ready.json'), 'utf8')) as {
  uiOrigin: string; accounts: Record<string, { username: string; password: string;
    cash158: { cashierId: string; cashierName: string; reader: { username: string; password: string } } }>;
};

test('158: código desde Caja y Usuarios, validaciones, permisos y navegación adaptable', async ({ page, browser, browserName }, info) => {
  const account = ready.accounts[info.project.name];
  const errors: string[] = [], mutations: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  page.on('request', request => {
    if (request.method() === 'PATCH' && request.url().endsWith('/code')) mutations.push(request.url());
  });
  async function login(target: Page, credentials: { username: string; password: string }) {
    await target.goto(`${ready.uiOrigin}/acceso`);
    await target.getByLabel(/Correo electrónico o usuario/i).fill(credentials.username);
    await target.locator('input[name="password"][autocomplete="current-password"]').fill(credentials.password);
    const loginResponse = target.waitForResponse(response => response.url().endsWith('/api/auth/login'));
    await target.getByRole('button', { name: /Entrar a mi cuenta/i }).click();
    const response = await loginResponse;
    if (response.status() !== 200) {
      const failure = await response.json() as { code?: string; message?: string };
      throw new Error(`Synthetic login rejected: ${response.status()} ${failure.code ?? ''} ${failure.message ?? ''}`);
    }
    // A read-only actor may land on its first permitted route, not Dashboard.
    await expect(target).not.toHaveURL(/\/acceso(?:\?|$)/);
  }
  const endpoint = `/api/cash/cashiers/${account.cash158.cashierId}/code`;
  async function navigate(target: Page, label: RegExp) {
    const menu = target.getByRole('button', { name: 'Abrir menú', exact: true });
    if (await menu.isVisible() && !/mobile-open/.test(await target.locator('.sidebar').getAttribute('class') ?? '')) await menu.click();
    await openSidebarLink(target, label);
  }
  async function openActions(row: ReturnType<Page['locator']>) {
    const trigger = row.getByRole('button', { name: `Acciones de ${account.cash158.cashierName}`, exact: true });
    // The real menu closes on viewport scroll. Finish scrolling to its row
    // before opening it, rather than racing Playwright's automatic scroll.
    await trigger.scrollIntoViewIfNeeded();
    await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    await trigger.click();
  }
  async function openCashCode() {
    await navigate(page, /^Administración$/);
    await expect(page.getByRole('heading', { name: 'Administración de caja', exact: true })).toBeVisible();
    const row = page.locator('app-cash-cashiers tr').filter({ hasText: account.cash158.cashierName }).first();
    await openActions(row);
    await page.getByRole('menuitem', { name: 'Código de cajero', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Código de cajero', exact: true });
    await expect(dialog.getByRole('button', { name: 'Guardar código', exact: true })).toBeDisabled();
    return dialog;
  }
  await login(page, account);
  let dialog = await openCashCode();
  await expect(dialog.locator('input[name="code"]')).toHaveValue('CAJ0001');
  await dialog.locator('input[name="code"]').fill('-MAL');
  await dialog.getByLabel('Motivo', { exact: false }).fill('Validación sintética de código');
  await dialog.getByRole('button', { name: 'Guardar código', exact: true }).click();
  expect(await dialog.locator('input[name="code"]').evaluate(el => (el as HTMLInputElement).validity.valid)).toBe(false);
  expect(mutations).toHaveLength(0);
  await dialog.locator('input[name="code"]').fill('caj-maria');
  await dialog.getByLabel('Motivo', { exact: false }).fill('x');
  await dialog.getByRole('button', { name: 'Guardar código', exact: true }).click();
  expect(mutations).toHaveLength(0);
  await dialog.getByLabel('Motivo', { exact: false }).fill('Cambio sintético desde Caja');
  const updated = page.waitForResponse(response => response.url().endsWith(endpoint) && response.request().method() === 'PATCH');
  await dialog.getByRole('button', { name: 'Guardar código', exact: true }).click();
  expect((await updated).status()).toBe(200);
  await expect(dialog).toHaveCount(0);
  dialog = await openCashCode();
  await expect(dialog.locator('input[name="code"]')).toHaveValue('CAJ-MARIA');
  await dialog.getByRole('button', { name: 'Cancelar', exact: true }).click();

  await navigate(page, /^Usuarios$/);
  await page.getByLabel('Buscar personas por nombre, correo, usuario, rol o sucursal').fill(account.cash158.cashierName);
  const member = page.locator('main tr').filter({ hasText: account.cash158.cashierName }).first();
  await openActions(member);
  await page.getByRole('menuitem', { name: 'Editar usuario', exact: true }).click();
  const edit = page.getByRole('dialog', { name: 'Editar usuario', exact: true });
  await expect(edit.locator('input[name="cashierCode"]')).toHaveValue('CAJ-MARIA');
  await edit.locator('input[name="cashierCode"]').fill('A');
  await edit.getByRole('button', { name: 'Guardar código', exact: true }).click();
  await expect(edit.locator('[role="alert"]')).toContainText('2 a 20');
  expect(mutations).toHaveLength(1);
  await edit.locator('input[name="cashierCode"]').fill('caj-ana');
  await edit.locator('textarea[name="cashierCodeReason"]').fill('Cambio sintético desde Usuarios');
  const fromUsers = page.waitForResponse(response => response.url().endsWith(endpoint) && response.request().method() === 'PATCH');
  await edit.getByRole('button', { name: 'Guardar código', exact: true }).click();
  expect((await fromUsers).status()).toBe(200);
  await expect(edit.locator('input[name="cashierCode"]')).toHaveValue('CAJ-ANA');
  await expect(edit.getByRole('button', { name: 'Guardar código', exact: true })).toBeDisabled();
  mkdirSync('/tmp/algocredito-cash158-ui', { recursive: true });
  await page.screenshot({ path: `/tmp/algocredito-cash158-ui/${browserName}-${info.project.name}-users.png`, fullPage: true, animations: 'disabled' });
  await edit.getByRole('button', { name: 'Cerrar', exact: true }).click();
  dialog = await openCashCode();
  await expect(dialog.locator('input[name="code"]')).toHaveValue('CAJ-ANA');
  expect(await dialog.evaluate(el => el.getBoundingClientRect().width <= innerWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: `/tmp/algocredito-cash158-ui/${browserName}-${info.project.name}-cash.png`, fullPage: true, animations: 'disabled' });
  expect(mutations).toHaveLength(2);

  const context = await browser.newContext({ viewport: page.viewportSize()! });
  try {
    const reader = await context.newPage();
    await reader.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
    await login(reader, account.cash158.reader);
    await navigate(reader, /^Usuarios$/);
    await expect(reader.getByRole('heading', { name: 'Usuarios', exact: true })).toBeVisible();
    await expect(reader.getByRole('button', { name: 'Agregar usuario', exact: true })).toHaveCount(0);
    await navigate(reader, /^Caja$/);
    await expect(reader.getByRole('heading', { name: 'Caja y conciliación', exact: true })).toBeVisible();
    await expect(reader.locator('app-cash-cashiers')).toHaveCount(0);
    await reader.goto(`${ready.uiOrigin}/administracion/numeraciones`);
    await expect(reader).not.toHaveURL(/\/administracion\/numeraciones/);
  } finally { await context.close(); }
  expect(errors).toEqual([]);
});
