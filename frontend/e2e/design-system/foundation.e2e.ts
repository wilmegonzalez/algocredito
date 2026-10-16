import { test, expect } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { openSidebarLink } from '../navigation';
const work = process.env['ONBOARDING_E2E_WORK'];
if (!work?.startsWith('/tmp/algocredito-onboarding-e2e.')) throw new Error('Use el harness desechable local.');
const ready = JSON.parse(readFileSync(resolve(work, 'ready.json'), 'utf8')) as {
  uiOrigin: string; accounts: Record<string, { username: string; password: string }>;
};
const screens = [
  ['/clientes', 'Clientes'], ['/usuarios', 'Usuarios'], ['/roles', 'Roles y permisos'],
  ['/configuracion/empresa', 'Empresa y políticas'], ['/configuracion/sucursales', 'Sucursales'],
  ['/puesta-en-marcha', 'Puesta en marcha'], ['/prestamos', 'Préstamos'], ['/pagos', 'Pagos']
];
test('componentes globales en rutas reales, temas y teclado', async ({ page, browserName }, info) => {
  const errors: string[] = [];
  const mutations: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (request.method() !== 'GET' && !path.startsWith('/api/auth/')) mutations.push(path);
  });
  await page.goto(`${ready.uiOrigin}/acceso`);
  const account = ready.accounts[info.project.name];
  await page.getByLabel(/Correo electrónico o usuario/i).fill(account.username);
  await page.locator('input[name="password"][autocomplete="current-password"]').fill(account.password);
  await page.getByRole('button', { name: /Entrar a mi cuenta/i }).click();
  await page.waitForURL(/\/inicio/);
  const output = '/tmp/algocredito-ui-foundation'; mkdirSync(output, { recursive: true });
  const sidebar = page.locator('.sidebar');
  const openMenu = page.getByRole('button', { name: 'Abrir menú', exact: true });
  if (await openMenu.isVisible()) await openMenu.click();
  await expect(sidebar).toBeVisible();
  const firstGroup = sidebar.locator('.nav-toggle').first();
  await firstGroup.focus();
  const initiallyOpen = await firstGroup.getAttribute('aria-expanded') === 'true';
  await page.keyboard.press('Enter');
  await expect(firstGroup).toHaveAttribute('aria-expanded', String(!initiallyOpen));
  await page.keyboard.press('Enter');
  await expect(firstGroup).toHaveAttribute('aria-expanded', String(initiallyOpen));
  expect(await firstGroup.evaluate(el => el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
  expect(await firstGroup.evaluate(el => getComputedStyle(el).outlineStyle)).not.toBe('none');
  await firstGroup.evaluate(el => (el as HTMLElement).blur());
  const closedGroup = sidebar.locator('.nav-toggle[aria-expanded="false"]').first();
  if (await closedGroup.count()) {
    const groupId = await closedGroup.getAttribute('aria-controls');
    await expect(page.locator(`#${groupId}`)).toHaveAttribute('inert', '');
  }
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await page.evaluate(async () => { await Promise.allSettled(document.getAnimations().filter(a => Number.isFinite(a.effect?.getComputedTiming().endTime)).map(a => a.finished)); });
    await sidebar.screenshot({ path: `${output}/${browserName}-${info.project.name}-sidebar-${theme}.png` });
  }
  if (await firstGroup.getAttribute('aria-expanded') === 'false') await firstGroup.click();
  const expandedId = await firstGroup.getAttribute('aria-controls');
  await expect(page.locator(`#${expandedId}`)).not.toHaveAttribute('inert', '');
  await expect(page.locator(`#${expandedId} a`).first()).toBeVisible();
  await page.evaluate(async () => { await Promise.allSettled(document.getAnimations().filter(a => Number.isFinite(a.effect?.getComputedTiming().endTime)).map(a => a.finished)); });
  await sidebar.screenshot({ path: `${output}/${browserName}-${info.project.name}-sidebar-expanded.png` });
  expect(await sidebar.evaluate(el => el.clientHeight <= innerHeight)).toBe(true);
  await expect(sidebar.locator('.user-card')).toBeVisible();
  if (await openMenu.isVisible()) await sidebar.getByRole('button', { name: 'Cerrar menú', exact: true }).click();

  async function settle() {
    await page.evaluate(async () => {
      await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
      await Promise.allSettled(document.getAnimations().filter(animation =>
        Number.isFinite(animation.effect?.getComputedTiming().endTime)).map(animation => animation.finished));
    });
  }
  async function navigate(label: string) {
    const menu = page.getByRole('button', { name: 'Abrir menú', exact: true });
    if (await menu.isVisible() && !/mobile-open/.test(await page.locator('.sidebar').getAttribute('class') ?? '')) await menu.click();
    await openSidebarLink(page, new RegExp(`^${label}$`));
  }
  for (const [path, heading] of screens) {
    await navigate(heading);
    await expect(page).toHaveURL(`${ready.uiOrigin}${path}`);
    await expect(page.locator('main h1').first()).toBeVisible();
    await expect(page.locator('main .skeleton').first()).not.toBeVisible();
    for (const theme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await settle();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), path).toBeLessThanOrEqual(1);
      await page.screenshot({ path: `${output}/${browserName}-${info.project.name}-${path.split('/').at(-1)}-${theme}.png`, fullPage: true });
    }
  }
  await navigate('Usuarios');
  const disabled = page.locator('main button:disabled').first();
  if (await disabled.count()) await expect(disabled).toBeDisabled();
  const filter = page.getByRole('button', { name: 'Activos', exact: true });
  if (await filter.count()) {
    await filter.focus(); await page.keyboard.press('Enter');
    await expect(filter).toHaveAttribute('aria-pressed', 'true');
    expect(await filter.evaluate(el => getComputedStyle(el).outlineStyle)).not.toBe('none');
    if (info.project.name === 'mobile') {
      await expect.poll(() => filter.evaluate(el => el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
    }
  }
  const actions = page.locator('main .row-menu-trigger').first();
  await actions.click();
  const menu = page.locator('.row-menu-list:visible');
  await expect(menu).toBeVisible();
  const box = await menu.boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  // Open the existing form without submitting or creating a collaborator.
  await page.getByRole('button', { name: 'Agregar usuario', exact: true }).click();
  await expect(page.getByRole('dialog').first()).toBeVisible();
  const select = page.getByRole('dialog').first().locator('select').first();
  await expect(select).toBeVisible();
  expect(await select.evaluate(el => getComputedStyle(el).appearance)).toBe('none');
  if (info.project.name === 'mobile') expect(await select.evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
  await page.screenshot({ path: `${output}/${browserName}-${info.project.name}-form.png`, fullPage: true });
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await navigate('Puesta en marcha');
  const summary = page.locator('.infra-details > summary');
  await expect(summary).toBeVisible();
  await summary.focus(); await page.keyboard.press('Enter');
  await expect(page.locator('.infra-details')).toHaveAttribute('open', '');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await summary.evaluate(el => parseFloat(getComputedStyle(el).transitionDuration))).toBeLessThan(.01);
  if (browserName === 'chromium') {
    await page.emulateMedia({ forcedColors: 'active' });
    expect(await summary.evaluate(el => getComputedStyle(el).display)).toBe('list-item');
  }
  expect(mutations).toEqual([]);
  expect(errors).toEqual([]);
});
