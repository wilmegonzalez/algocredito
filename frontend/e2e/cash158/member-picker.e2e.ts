import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { openSidebarLink } from '../navigation';

/* Caja: el selector de cajero busca y pagina en el servidor; no descarga el censo. */
const work = process.env['ONBOARDING_E2E_WORK'];
if (!work?.startsWith('/tmp/algocredito-onboarding-e2e.')) throw new Error('Use el harness desechable.');
const ready = JSON.parse(readFileSync(resolve(work, 'ready.json'), 'utf8')) as {
  uiOrigin: string; accounts: Record<string, { username: string; password: string;
    cash158: { cashierId: string; cashierName: string } }>;
};

test('Asignar caja: selector de cajero por páginas y búsqueda', async ({ page }, info) => {
  const account = ready.accounts[info.project.name];
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  const users: URL[] = [];
  const writes: string[] = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (request.method() === 'GET' && url.pathname === '/api/users') users.push(url);
    if (request.method() !== 'GET' && url.pathname.startsWith('/api/cash')) writes.push(url.pathname);
  });
  await page.goto(`${ready.uiOrigin}/acceso`);
  await page.getByLabel(/Correo electrónico o usuario/i).fill(account.username);
  await page.locator('input[name="password"][autocomplete="current-password"]').fill(account.password);
  await page.getByRole('button', { name: /Iniciar sesión/i }).click();
  await expect(page).not.toHaveURL(/\/acceso(?:\?|$)/);
  const menu = page.getByRole('button', { name: 'Abrir menú', exact: true });
  if (await menu.isVisible() && !/mobile-open/.test(await page.locator('.sidebar').getAttribute('class') ?? '')) await menu.click();
  await openSidebarLink(page, /^Administración$/);
  await page.locator('app-cash-cashiers').getByRole('button', { name: 'Asignar caja' }).click();
  const picker = page.locator('app-member-picker[name=cashierUserId]');
  await expect(picker.getByText(/^1–\d+ de \d+$/)).toBeVisible();
  await picker.getByLabel('Buscar cajero').fill(account.cash158.cashierName);
  await expect(picker.getByLabel('Cajero', { exact: true }).locator('option', { hasText: account.cash158.cashierName })).toHaveCount(1);
  await picker.getByLabel('Cajero', { exact: true }).selectOption({ value: account.cash158.cashierId });
  await expect(picker.getByLabel('Cajero', { exact: true })).toHaveValue(account.cash158.cashierId);
  expect(users.length).toBeGreaterThan(0);
  expect(users.every(url => url.searchParams.get('page') !== null && url.searchParams.get('filter') === 'ACTIVE')).toBe(true);
  expect(writes).toEqual([]);
});
