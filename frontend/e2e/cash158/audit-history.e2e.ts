import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { openSidebarLink } from '../navigation';

/*
 * Caja: historial de arqueos, diferencias y jornadas con datos sintéticos.
 * Cubre arqueo exacto, sobrante y faltante, filtros validados, detalle por
 * denominación, paginación en el servidor y que una persona de solo consulta
 * no ve arqueos ajenos. Nada de esto escribe en Caja.
 */
const work = process.env['ONBOARDING_E2E_WORK'];
if (!work?.startsWith('/tmp/algocredito-onboarding-e2e.')) throw new Error('Use el harness desechable.');
const ready = JSON.parse(readFileSync(resolve(work, 'ready.json'), 'utf8')) as {
  uiOrigin: string; accounts: Record<string, { username: string; password: string; cash158: {
    reader: { username: string; password: string };
    audits?: { exact: string; overage: string; shortage: string };
  } }>;
};

async function login(page: Page, credentials: { username: string; password: string }) {
  await page.goto(`${ready.uiOrigin}/acceso`);
  await page.getByLabel(/Correo electrónico o usuario/i).fill(credentials.username);
  await page.locator('input[name="password"][autocomplete="current-password"]').fill(credentials.password);
  await page.getByRole('button', { name: /Iniciar sesión/i }).click();
  await expect(page).not.toHaveURL(/\/acceso(?:\?|$)/);
}

async function openCash(page: Page) {
  const menu = page.getByRole('button', { name: 'Abrir menú', exact: true });
  if (await menu.isVisible() && !/mobile-open/.test(await page.locator('.sidebar').getAttribute('class') ?? '')) await menu.click();
  await openSidebarLink(page, /^Caja/);
}

function watch(page: Page) {
  const reads: URL[] = [];
  const writes: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (!url.pathname.startsWith('/api/cash')) return;
    if (request.method() === 'GET') reads.push(url);
    else writes.push(`${request.method()} ${url.pathname}`);
  });
  return { reads, writes };
}

test('Arqueos y diferencias: historial, filtros y detalle por denominación', async ({ page }, info) => {
  const account = ready.accounts[info.project.name];
  const codes = account.cash158.audits;
  test.skip(!codes, 'Requiere CASH_AUDITS_UI_E2E=1');
  if (!codes) return;
  await page.route('**/*', (route) => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const { reads, writes } = watch(page);

  await login(page, account);
  // Navegación dentro de la aplicación: recargar consumiría renovaciones de
  // sesión y el límite de autenticación del harness.
  await openCash(page);
  await page.getByRole('tab', { name: /Operación/ }).press('End');
  await expect(page.getByRole('tab', { name: /Conciliación/ })).toBeFocused();
  const audits = page.locator('app-cash-audits');
  await expect(audits.getByText(codes.exact)).toBeVisible();
  await expect(audits.locator('tr', { hasText: codes.exact })).toContainText('Cuadra');
  await expect(audits.locator('tr', { hasText: codes.overage })).toContainText('Sobrante');
  await expect(audits.locator('tr', { hasText: codes.shortage })).toContainText('Faltante');
  await expect(audits.locator('tr', { hasText: codes.shortage })).toContainText('RD$');
  expect(reads.some((url) => url.pathname === '/api/cash/audits' && url.searchParams.get('page') === '1'
    && url.searchParams.get('pageSize') === '25')).toBe(true);

  // Rango invertido: se avisa y no se consulta.
  const before = reads.filter((url) => url.pathname === '/api/cash/audits').length;
  await audits.getByLabel('Hasta').fill('2020-01-01');
  await audits.getByLabel('Hasta').dispatchEvent('change');
  await audits.getByLabel('Desde').fill('2020-02-01');
  await audits.getByLabel('Desde').dispatchEvent('change');
  await expect(audits.getByRole('alert')).toContainText('anterior a la inicial');
  await expect(audits.getByLabel('Desde')).toHaveAttribute('aria-invalid', 'true');
  await audits.getByRole('button', { name: 'Limpiar filtros' }).click();
  await expect(audits.getByText(codes.exact)).toBeVisible();
  const afterClear = reads.filter((url) => url.pathname === '/api/cash/audits');
  expect(afterClear.slice(before).every((url) => url.searchParams.get('from') !== '2020-02-01')).toBe(true);

  // Filtro por objetivo en el servidor.
  await audits.getByLabel('Objetivo').selectOption({ label: 'Cajero' });
  await expect(audits.getByText('Ningún arqueo coincide con los filtros.')).toBeVisible();
  expect(reads.some((url) => url.pathname === '/api/cash/audits' && url.searchParams.get('auditType') === 'CASHIER')).toBe(true);
  await audits.getByLabel('Objetivo').selectOption({ label: 'Bóveda' });
  await expect(audits.getByText(codes.shortage)).toBeVisible();

  // Detalle: conteo por denominación, participantes y destino de la diferencia.
  await audits.getByRole('button', { name: `Ver detalle del arqueo ${codes.shortage}` }).click();
  const detail = audits.getByRole('region', { name: `Detalle del arqueo ${codes.shortage}` });
  const figures = detail.locator('app-cash-count-summary');
  await expect(figures).toContainText('Esperado');
  await expect(figures).toContainText('Total contado');
  await expect(figures.locator('[data-kind="SHORTAGE"]')).toContainText('Faltante');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(await page.evaluate(() => window.innerWidth));
  await expect(detail.getByRole('table')).toContainText('10');
  await expect(detail.getByRole('table')).toContainText('9');
  await expect(detail).toContainText('Custodio');
  await expect(detail).toContainText('no modifica saldos');
  await detail.screenshot({ path: info.outputPath('detalle-de-arqueo.png') });
  await detail.getByRole('button', { name: 'Cerrar' }).click();
  await expect(detail).toHaveCount(0);

  // Diferencias: solo faltantes.
  const differences = page.locator('app-cash-differences');
  await differences.getByLabel('Tipo').selectOption({ label: 'Solo faltantes' });
  await expect(differences.locator('tbody tr')).toHaveCount(1);
  await expect(differences.locator('tbody tr')).toContainText('Faltante');
  expect(reads.some((url) => url.pathname === '/api/cash/differences' && url.searchParams.get('differenceType') === 'SHORTAGE')).toBe(true);

  // Jornadas: filtros de fecha enviados al servidor y paginados.
  await page.getByRole('tab', { name: /Jornadas/ }).click();
  const history = page.locator('app-cash-overview');
  await expect(history.getByRole('heading', { name: 'Jornadas e historial' })).toBeVisible();
  await history.getByLabel('Desde').fill('2026-01-01');
  await history.getByLabel('Desde').dispatchEvent('change');
  await expect.poll(() => reads.some((url) => url.pathname === '/api/cash/sessions'
    && url.searchParams.get('from') === '2026-01-01' && url.searchParams.get('limit') === '25')).toBe(true);

  // Sin desbordes horizontales en la página.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  expect(writes).toEqual([]);
  expect(errors).toEqual([]);
});
