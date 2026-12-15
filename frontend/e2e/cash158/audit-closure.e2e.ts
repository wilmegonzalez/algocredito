import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { openSidebarLink } from '../navigation';

/*
 * Un cierre de Caja no termina con un arqueo en curso en su alcance (195).
 * Con datos sintéticos: la bóveda abre el día, y al intentar cerrarlo el
 * servidor lo rechaza nombrando el arqueo activo. El día sigue abierto y no
 * se registra ningún conteo de cierre.
 */
const work = process.env['ONBOARDING_E2E_WORK'];
if (!work?.startsWith('/tmp/algocredito-onboarding-e2e.')) throw new Error('Use el harness desechable.');
const ready = JSON.parse(readFileSync(resolve(work, 'ready.json'), 'utf8')) as {
  uiOrigin: string; accounts: Record<string, { username: string; password: string; cash158: {
    audits?: { active?: string };
  } }>;
};

async function login(page: Page, credentials: { username: string; password: string }) {
  await page.goto(`${ready.uiOrigin}/acceso`);
  await page.getByLabel(/Correo electrónico o usuario/i).fill(credentials.username);
  await page.locator('input[name="password"][autocomplete="current-password"]').fill(credentials.password);
  await page.getByRole('button', { name: /Iniciar sesión/i }).click();
  await expect(page).not.toHaveURL(/\/acceso(?:\?|$)/);
}

async function openSection(page: Page, link: RegExp) {
  const menu = page.getByRole('button', { name: 'Abrir menú', exact: true });
  if (await menu.isVisible() && !/mobile-open/.test(await page.locator('.sidebar').getAttribute('class') ?? '')) await menu.click();
  await openSidebarLink(page, link);
}

test('Cierre del día de bóveda bloqueado por un arqueo en curso', async ({ page }, info) => {
  const account = ready.accounts[`cash-audit-closure-${info.project.name}`];
  const activeCode = account.cash158.audits?.active;
  test.skip(!activeCode, 'Requiere CASH_AUDITS_UI_E2E=1');
  if (!activeCode) return;
  await page.route('**/*', (route) => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const closes: number[] = [];
  page.on('response', (response) => {
    if (response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/cash/vaults/day/close') {
      closes.push(response.status());
    }
  });

  await login(page, account);
  await openSection(page, /^Bóveda y efectivo/);

  // Abrir el día no es un cierre: el arqueo no lo impide.
  const openDay = page.getByRole('button', { name: 'Abrir día' }).first();
  await openDay.focus();
  await openDay.press('Enter');
  let dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: 'Cerrar conteo de bóveda' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(openDay).toBeFocused();
  await openDay.press('Enter');
  const observations = dialog.getByRole('textbox', { name: 'Observaciones (opcional)' });
  await observations.fill('abc');
  await expect(observations).toHaveAttribute('aria-invalid', 'true');
  await expect(dialog.locator('button[type="submit"]')).toBeDisabled();
  await observations.clear();
  await expect(dialog.getByText('Total contado')).toBeVisible();
  await dialog.locator('button[type="submit"]').click();
  await expect(dialog).toHaveCount(0);

  // Cerrar el día con el arqueo en curso: rechazado, nombrando el arqueo.
  await page.getByRole('button', { name: 'Cerrar día' }).first().click();
  dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('textbox', { name: 'Observaciones (opcional)' })).toHaveValue('');
  await dialog.locator('button[type="submit"]').click();
  const message = dialog.locator('.form-error');
  await expect(message).toContainText(activeCode);
  await expect(message).toContainText('resolverse o cancelarse');
  await expect(message).not.toContainText(/RD\$|\d+\.\d{2}/);
  expect(closes).toEqual([409]);
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancelar' }).click();

  // El arqueo sigue en conteo en el historial de Conciliación.
  await openSection(page, /^Caja$/);
  await page.getByRole('tab', { name: /Conciliación/ }).click();
  const row = page.locator('app-cash-audits tr', { hasText: activeCode });
  await expect(row).toBeVisible();
  const startCount = row.getByRole('button', { name: 'Declarar conteo' });
  await startCount.focus();
  await startCount.press('Enter');
  const countDialog = page.getByRole('dialog', { name: new RegExp(`Declarar conteo ${activeCode}`) });
  const closeCount = countDialog.getByRole('button', { name: 'Cerrar conteo' });
  const declareCount = countDialog.getByRole('button', { name: 'Declarar conteo', exact: true });
  await expect(closeCount).toBeFocused();
  await expect(declareCount).toBeDisabled();
  await countDialog.getByRole('spinbutton').first().fill('2');
  await expect(declareCount).toBeEnabled();
  await expect(countDialog.locator('app-cash-count-summary')).toContainText('Total contado');
  await expect(countDialog.locator('app-cash-count-summary')).toBeInViewport();
  await expect(countDialog.getByText('Esperado', { exact: true })).toHaveCount(0);
  await closeCount.focus();
  await page.keyboard.press('Shift+Tab');
  await expect(declareCount).toBeFocused();
  await countDialog.screenshot({ path: info.outputPath('conteo-de-arqueo.png') });
  await page.keyboard.press('Escape');
  await expect(countDialog).toHaveCount(0);
  await expect(startCount).toBeFocused();

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  expect(errors).toEqual([]);
});
