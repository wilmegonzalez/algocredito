import { test, expect, type Page } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { openSidebarLink } from '../navigation';

/**
 * Panel de Cuentas de ahorro (2026-11-13) contra la API real (DPoP, RLS) y PostgreSQL desechable, sobre la semilla
 * integral 2H. Comprueba el recorrido (acceso desde Cuentas), que los indicadores sean los del servidor, los enlaces a
 * los reportes existentes con sus filtros, ausencia de desbordamiento en escritorio, tableta y teléfono, ambos temas y que
 * el inicio de la aplicación no cambie. Capturas con ACCOUNTS_REPORT_DIR.
 */
const work = process.env['ONBOARDING_E2E_WORK'];
if (!work?.startsWith('/tmp/algocredito-onboarding-e2e.')) throw new Error('Use el harness desechable.');
const ready = JSON.parse(readFileSync(resolve(work, 'ready.json'), 'utf8')) as {
  uiOrigin: string; accounts: Record<string, { username: string; password: string }>;
};
const out = process.env['ACCOUNTS_REPORT_DIR'];
let remainingApiRequests = Number.POSITIVE_INFINITY, apiWindowEndsAt = 0;

async function shot(page: Page, name: string) {
  if (!out) return;
  mkdirSync(out, { recursive: true });
  await page.screenshot({ path: `${out}/${test.info().project.name}-${name}.png`, animations: 'disabled', fullPage: true });
}
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
async function ensureBudget(page: Page, needed: number) {
  const probe = (await page.request.get(`${ready.uiOrigin}/api/platform/config`)).headers();
  if (Number.isFinite(Number(probe['ratelimit-remaining']))) { remainingApiRequests = Number(probe['ratelimit-remaining']); apiWindowEndsAt = Date.now() + Number(probe['ratelimit-reset']) * 1000; }
  if (remainingApiRequests < needed) { await page.waitForTimeout(Math.max(0, apiWindowEndsAt - Date.now()) + 1000); }
}

test('panel de cuentas: indicadores del servidor, enlaces a reportes, responsive, temas y inicio intacto', async ({ page }) => {
  test.setTimeout(240_000);
  await ensureBudget(page, 90);
  const account = ready.accounts[test.info().project.name]!;
  const requests: string[] = [];
  page.on('request', request => { const path = new URL(request.url()).pathname; if (path.startsWith('/api/')) requests.push(path); });
  await page.goto(`${ready.uiOrigin}/acceso`);
  await page.getByLabel(/Correo electrónico o usuario/i).fill(account.username);
  await page.locator('input[name="password"][autocomplete="current-password"]').fill(account.password);
  await page.getByRole('button', { name: /Entrar a mi cuenta/i }).click();
  await expect(page).not.toHaveURL(/\/acceso(?:\?|$)/);

  // El inicio de la aplicación no cambia: no consulta ni muestra nada del panel de cuentas.
  await expect(page).toHaveURL(/\/inicio/);
  expect(requests.filter(path => path === '/api/accounts/dashboard')).toEqual([]);
  await expect(page.locator('main')).not.toContainText('Panel de cuentas de ahorro');

  const menu = page.getByRole('button', { name: 'Abrir menú', exact: true });
  if (await menu.isVisible()) await menu.click();
  await openSidebarLink(page, /^Cuentas de clientes$/);
  const response = page.waitForResponse(r => new URL(r.url()).pathname === '/api/accounts/dashboard');
  await page.getByTestId('accounts-tab-dashboard').click();
  const body = await (await response).json() as { blocks: Array<{ currency: string; balance: { closing: string }; bridge: Record<string, string>; series: unknown[] }> };
  expect(body.blocks.length).toBeGreaterThan(0);
  const dop = body.blocks.find(b => b.currency === 'DOP')!;
  const balanceCard = page.getByTestId('kpi-balance');
  await expect(balanceCard).toBeVisible();
  const shown = (await balanceCard.locator('strong').textContent())!.replace(/[,\s]/g, '');
  expect(shown).toBe(dop.balance.closing);
  for (const id of ['deposits', 'withdrawals', 'net', 'active', 'dormant', 'opened', 'interest', 'fees']) await expect(page.getByTestId(`kpi-${id}`)).toBeVisible();
  await expect(page.getByTestId('dash-bridge')).toBeVisible();
  expect(await overflow(page), 'sin desbordamiento horizontal').toBeLessThanOrEqual(1);
  await shot(page, 'panel-claro');

  // Tema oscuro.
  await page.locator('.theme-toggle').click();
  await expect(page.getByTestId('kpi-balance')).toBeVisible();
  expect(await overflow(page)).toBeLessThanOrEqual(1);
  await shot(page, 'panel-oscuro');
  await page.locator('.theme-toggle').click();

  // Teclado: los filtros y los atajos son alcanzables y el atajo recalcula el período en el servidor.
  const again = page.waitForResponse(r => new URL(r.url()).pathname === '/api/accounts/dashboard');
  await page.getByRole('button', { name: '90 días', exact: true }).click();
  await again;
  await expect(page.getByRole('button', { name: '90 días', exact: true })).toHaveAttribute('aria-pressed', 'true');

  // Enlace al reporte de movimientos con los filtros del panel.
  await page.getByTestId('dash-link-movements').click();
  await expect(page.getByTestId('movements-from')).toHaveValue(/\d{4}-\d{2}-\d{2}/);
  const from = await page.getByTestId('movements-from').inputValue(), to = await page.getByTestId('movements-to').inputValue();
  expect(to >= from).toBeTruthy();
  await expect(page.locator('#accounts-tab-movements')).toHaveAttribute('aria-selected', 'true');
  await shot(page, 'movimientos-enlazado');
});
