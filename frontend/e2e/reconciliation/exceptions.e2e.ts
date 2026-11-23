import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/*
 * Excepciones de conciliación con datos sintéticos: localizar, investigar con
 * notas, ver el cobro y el historial, decidir con justificación y revisar los
 * posibles duplicados. Nada de esto aplica, anula ni ajusta dinero.
 */
const work = process.env['ONBOARDING_E2E_WORK'];
if (!work?.startsWith('/tmp/algocredito-onboarding-e2e.')) throw new Error('Use el harness desechable.');
const ready = JSON.parse(readFileSync(resolve(work, 'ready.json'), 'utf8')) as {
  uiOrigin: string; accounts: Record<string, { username: string; password: string;
    reconciliation?: { loanNumber: string; findingId: string } }>;
};

async function login(page: Page, credentials: { username: string; password: string }) {
  await page.goto(`${ready.uiOrigin}/acceso`);
  await page.getByLabel(/Correo electrónico o usuario/i).fill(credentials.username);
  await page.locator('input[name="password"][autocomplete="current-password"]').fill(credentials.password);
  await page.getByRole('button', { name: /Iniciar sesión/i }).click();
  await expect(page).not.toHaveURL(/\/acceso(?:\?|$)/);
}

test('Excepciones: investigar, decidir con historial y revisar duplicados', async ({ page }, info) => {
  const account = ready.accounts[info.project.name];
  const seed = account.reconciliation;
  test.skip(!seed, 'Requiere RECONCILIATION_UI_E2E=1');
  if (!seed) return;
  await page.route('**/*', (route) => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const moneyWrites: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() !== 'GET' && /^\/api\/(payments|cash|accounting)/.test(path)) moneyWrites.push(`${request.method()} ${path}`);
  });

  await login(page, account);
  await page.goto(`${ready.uiOrigin}/operaciones?vista=reconciliation`);
  const section = page.locator('app-reconciliation-exceptions');
  const row = section.locator('tbody tr', { hasText: seed.loanNumber });
  await expect(row).toBeVisible();
  await expect(row).toContainText('La distribución no suma el pago');
  await expect(row).toContainText('Crítica');
  await expect(row).toContainText('Pendiente');
  await expect(section).not.toContainText('PENDING_REVIEW');

  // Búsqueda y estado en el servidor.
  await section.getByLabel('Buscar').fill(seed.loanNumber);
  await section.getByRole('button', { name: 'Buscar' }).click();
  await expect(section.locator('tbody tr')).toHaveCount(1);
  await section.getByLabel('Estado').selectOption({ label: 'Resuelta' });
  await expect(section.getByText('Ninguna excepción coincide con los filtros.')).toBeVisible();
  await section.getByRole('button', { name: 'Limpiar filtros' }).click();
  await expect(row).toBeVisible();

  // Detalle: cobro relacionado e historial vacío.
  await row.getByRole('button', { name: /Ver detalle/ }).click();
  const detail = section.getByRole('region', { name: /Detalle de la excepción/ });
  await expect(detail).toContainText('Cobro relacionado');
  await expect(detail).toContainText('Todavía nadie la ha revisado.');

  // Nota de investigación.
  await detail.getByRole('button', { name: 'Agregar nota' }).click();
  await detail.getByLabel('Nota de investigación').fill('Se pidió al banco el extracto del día');
  await detail.getByRole('button', { name: 'Agregar nota' }).last().click();
  await expect(detail.locator('.timeline')).toContainText('Se pidió al banco el extracto del día');

  // Investigar y luego aceptar la diferencia con justificación.
  await detail.getByRole('button', { name: 'Investigar' }).click();
  await detail.getByLabel('Justificación').fill('Revisando el reparto del cobro');
  await detail.getByRole('button', { name: 'Investigar' }).last().click();
  await expect(detail).toContainText('En investigación');
  await detail.getByRole('button', { name: 'Resolver' }).click();
  await expect(detail.getByText('No hay reversos de este préstamo.')).toBeVisible();
  await detail.getByRole('button', { name: 'Aceptar diferencia' }).click();
  await detail.getByLabel('Justificación').fill('Diferencia confirmada con el banco');
  await detail.getByRole('button', { name: 'Aceptar diferencia' }).last().click();
  await expect(detail).toContainText('Diferencia aceptada');
  await expect(detail.locator('.timeline li')).toHaveCount(3);
  await detail.getByRole('button', { name: 'Cerrar' }).click();

  // Posibles duplicados: los dos cobros iguales del préstamo.
  await section.getByRole('tab', { name: 'Posibles duplicados' }).click();
  const pair = section.locator('tbody tr', { hasText: seed.loanNumber });
  await expect(pair).toBeVisible();
  await expect(pair).toContainText('Sí');
  await section.getByLabel('Desde').fill('2026-03-01');
  await section.getByLabel('Hasta').fill('2026-02-01');
  await expect(section.getByRole('alert')).toContainText('anterior a la inicial');

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  expect(moneyWrites).toEqual([]);
  expect(errors).toEqual([]);
});
