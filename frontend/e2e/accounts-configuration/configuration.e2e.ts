import {ensureConfigurationBudget} from './budget';
import { test, expect } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { openSidebarLink } from '../navigation';

const work = process.env['ONBOARDING_E2E_WORK'];
if (!work?.startsWith('/tmp/algocredito-onboarding-e2e.')) throw new Error('Usa el harness PostgreSQL desechable.');
const ready = JSON.parse(readFileSync(resolve(work, 'ready.json'), 'utf8')) as {
  uiOrigin: string; accounts: Record<string, { username: string; password: string }>;
};

test.beforeEach(async({page})=>{test.setTimeout(240_000);await ensureConfigurationBudget(page,ready.uiOrigin);});

test('configuración comprensible, ocho nombres, permisos y temas sin operaciones monetarias', async ({ page, browserName }, info) => {
  const errors: string[] = [], writes: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', r => {
    const path = new URL(r.url()).pathname;
    if (r.method() !== 'GET' && !path.startsWith('/api/auth/')) writes.push(path);
  });
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  const credentials = ready.accounts[info.project.name]!;
  await page.goto(`${ready.uiOrigin}/acceso`);
  await page.getByLabel(/Correo electrónico o usuario/i).fill(credentials.username);
  await page.locator('[name="password"][autocomplete="current-password"]').fill(credentials.password);
  await page.getByRole('button', { name: /Entrar a mi cuenta/i }).click();
  await expect(page).not.toHaveURL(/\/acceso(?:\?|$)/);
  const menu = page.getByRole('button', { name: 'Abrir menú', exact: true });
  if (await menu.isVisible() && !/mobile-open/.test(await page.locator('.sidebar').getAttribute('class') ?? '')) await menu.click();
  await openSidebarLink(page, /^Cuentas de clientes$/);
  await expect(page.locator('#accounts-tab-configuration')).toHaveCount(0);
  await page.goto(`${ready.uiOrigin}/cuentas?pestana=configuration`);
  await expect(page).toHaveURL(/configuracion\/cuentas.*seccion=habilitacion/);
  await page.getByRole('link', {name:'Ir a Cuentas de clientes'}).click();
  await page.getByRole('main').getByRole('link', {name:'Configuración de cuentas',exact:true}).click();
  await page.getByRole('tab', {name:/Habilitación de tipos de cuenta/}).click();
  for (const tab of await page.getByRole('tablist',{name:'Configuración de cuentas'}).getByRole('tab').all()) await expect(tab).toBeInViewport();
  let panel = page.getByRole('tabpanel');
  await expect(panel.getByRole('heading', { name: 'Habilitación de tipos de cuenta' })).toBeVisible();
  await expect(panel).not.toContainText(/DEPOSIT_TAKING|CUSTOMER_BALANCE|INTERNAL_ONLY|Reservado|Plan sin el módulo|tres llaves/);
  await expect(panel.getByTestId('account-types')).toContainText('Todavía no disponible');
  await expect(panel.getByTestId('account-enablement')).toContainText('no es una licencia gubernamental');
  await expect(panel.getByTestId('enablement-form')).toHaveCount(0);
  await page.getByRole('tab', {name:/Personalización de nombres/}).click();
  panel = page.getByRole('tabpanel');
  const names = panel.getByTestId('terminology-form');
  await expect(names.locator('fieldset')).toHaveCount(4);
  await expect(names.locator('input')).toHaveCount(8);
  const account = names.getByRole('group', { name: 'Cuenta', exact: true });
  await expect(account.getByLabel('Singular (uno)')).toHaveValue('Cuenta');
  await expect(account.getByLabel('Plural (varios)')).toHaveValue('Cuentas');

  const output = '/tmp/algocredito-config-ux/screens'; mkdirSync(output, { recursive: true });
  const backgrounds: string[] = [];
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    await expect.poll(() => panel.evaluate(e => getComputedStyle(e).backgroundColor)).not.toBe('');
    if (backgrounds.length) await expect.poll(() => panel.evaluate(e => getComputedStyle(e).backgroundColor)).not.toBe(backgrounds[0]);
    backgrounds.push(await panel.evaluate(e => getComputedStyle(e).backgroundColor));
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    for (const input of await names.locator('input').all()) {
      expect(await input.evaluate(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.left >= 0 && r.right <= innerWidth + 1; })).toBe(true);
    }
    await page.screenshot({ path: `${output}/${browserName}-${info.project.name}-${theme}.png`, fullPage: true, animations: 'disabled' });
  }
  expect(backgrounds[0]).not.toBe(backgrounds[1]);
  // Only presentation is edited; neither form is submitted and no permission is granted.
  await account.getByLabel('Singular (uno)').fill('Libreta');
  await expect(names.getByRole('button', { name: 'Guardar nombres' })).toBeEnabled();
  await page.evaluate(() => history.back());
  await page.getByRole('button',{name:'Continuar editando',exact:true}).click();
  await expect(account.getByLabel('Singular (uno)')).toHaveValue('Libreta');
  await page.getByRole('tab', {name:/Débitos automáticos/}).click();
  await page.getByRole('button',{name:'Salir sin guardar',exact:true}).click();
  const settings = page.getByTestId('autodebit-settings');
  await expect(settings).toContainText('no revierte pagos ya realizados');
  await expect(settings).toContainText('no ordena un cargo adicional');
  await expect(settings.getByRole('button', { name: 'Guardar configuración' })).toBeDisabled();
  expect(writes).toEqual([]);
  expect(errors).toEqual([]);
});
