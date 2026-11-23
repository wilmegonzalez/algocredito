import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const work = process.env['ONBOARDING_E2E_WORK'];
if (!work?.startsWith('/tmp/algocredito-onboarding-e2e.')) throw new Error('Usa la instalación de prueba desechable.');
const fixture = JSON.parse(readFileSync(resolve(work, 'ready.json'), 'utf8')) as {
  uiOrigin: string;
  accounts: Record<string, { username: string; password: string;
    accounts160: { clientId: string; clientName: string; loan: { loanId: string; loanNumber: string } } }>;
};

test('Expediente: resumen, solicitudes bajo demanda, préstamos y aislamiento', async ({ page }, info) => {
  const actor = fixture.accounts[info.project.name];
  const foreign = Object.values(fixture.accounts).find(account => account !== actor)!;
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  const requests: string[] = [];
  page.on('request', request => requests.push(new URL(request.url()).pathname));
  await page.goto(fixture.uiOrigin + '/acceso');
  await page.getByLabel(/Correo electrónico o usuario/i).fill(actor.username);
  await page.locator('input[name="password"][autocomplete="current-password"]').fill(actor.password);
  await page.getByRole('button', { name: /Iniciar sesión/i }).click();
  await expect(page).not.toHaveURL(/\/acceso/);
  const id = actor.accounts160.clientId;
  await page.goto(fixture.uiOrigin + '/clientes/' + id);
  await expect(page.getByRole('heading', { name: actor.accounts160.clientName })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Resumen financiero' })).toBeVisible();
  await expect(page.getByText('Sin cuentas visibles para este cliente.')).toBeVisible();
  expect(requests).not.toContain(`/api/clients/${id}/loans`);
  expect(requests).not.toContain(`/api/clients/${id}/documents`);
  expect(requests.some(path => path.startsWith('/api/timeline'))).toBe(false);

  const general = page.getByRole('tab', { name: /Información general/ });
  await general.press('End');
  await expect(page.getByRole('tab', { name: /^Actividad/ })).toBeFocused();
  await expect(page.getByRole('heading', { name: 'Historia', exact: true })).toBeVisible();
  await page.getByRole('tab', { name: /^Garantías/ }).click();
  await expect(page.getByText('Sin garantías vinculadas')).toBeVisible();
  await page.getByRole('tab', { name: /^Préstamos/ }).click();
  const paymentLink = page.getByRole('link', { name: 'Pagos del préstamo ' + actor.accounts160.loan.loanNumber });
  await expect(paymentLink).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(await page.evaluate(() => window.innerWidth + 1));
  await paymentLink.click();
  await expect(page).toHaveURL(/\/prestamos\/.*vista=pagos/);
  await page.goto(fixture.uiOrigin + '/clientes/' + foreign.accounts160.clientId);
  await expect(page.getByRole('heading', { name: 'Resumen financiero' })).toHaveCount(0);
  await expect(page.getByText(/no encontrado|No pudimos cargar/i).first()).toBeVisible();
});
