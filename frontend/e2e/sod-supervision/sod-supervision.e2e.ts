import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import type { E2ETenant } from '../seed';

/**
 * Supervisión de funciones (C-07, fase 3) con el backend real y la siembra de Préstamos: el desembolso sembrado es
 * una operación de aprobación y desembolso. Se recorre el acceso desde Auditoría, el detalle con teclado, un filtro,
 * la exportación y cinco anchos sin desbordar la página. Capturas con SOD_DIR.
 */
test.describe.configure({ mode: 'serial' });
const tenant: E2ETenant = JSON.parse(readFileSync('e2e/.tenant.json', 'utf8'));
const out = process.env['SOD_DIR'];
let page: Page;

async function shot(name: string) {
  if (!out) return;
  mkdirSync(out, { recursive: true });
  await page.screenshot({ path: `${out}/${test.info().project.name}-${name}.png`, animations: 'disabled', fullPage: true });
}

test.beforeAll(async ({ browser }) => {
  page = await (await browser.newContext({ storageState: undefined, acceptDownloads: true })).newPage();
  page.setDefaultTimeout(15_000);
  await page.goto('/acceso');
  await page.getByLabel(/Correo electrónico o usuario/i).fill(tenant.username);
  await page.getByLabel(/^Contraseña/i).fill(tenant.password);
  await page.getByRole('button', { name: /Entrar a mi cuenta/i }).click();
  await page.waitForURL(/\/inicio/, { timeout: 30_000 });
});

test('desde Auditoría se abre la supervisión, con el aviso de política y operaciones reales', async () => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/auditoria');
  await page.getByRole('link', { name: 'Supervisión de funciones' }).click();
  await page.waitForURL(/\/auditoria\/segregacion/);
  await expect(page.getByRole('heading', { name: 'Supervisión de funciones' })).toBeVisible();
  await expect(page.getByRole('note').first()).toContainText('no indica por sí solo una irregularidad');
  await expect(page.locator('.sod-table tbody tr').first()).toBeVisible();
  await expect(page.locator('.sod-card').first()).toBeVisible();
  // Sin códigos internos a la vista.
  await expect(page.locator('main')).not.toContainText(/C07[A-I]|SAME_PERSON|INSUFFICIENT|SEPARATED/);
  await shot('lista');
});

test('el detalle se abre y cierra con teclado y devuelve el foco', async () => {
  const trigger = page.locator('.sod-table tbody tr').first().getByRole('button', { name: /Ver detalle/ });
  await trigger.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.sod-steps li').first()).toBeVisible();
  await expect(dialog.getByRole('link', { name: 'Buscar en Auditoría' })).toHaveAttribute('href', /\/auditoria\?search=/);
  await shot('detalle');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

test('un filtro de resultado se aplica en el servidor', async () => {
  const firstBadge = (await page.locator('.sod-table tbody tr').first().locator('app-status-badge').innerText()).trim();
  await page.getByLabel('Resultado').selectOption({ label: firstBadge });
  const response = page.waitForResponse((r) => r.url().includes('/api/sod-supervision?') && r.url().includes('classification='));
  await page.getByRole('button', { name: 'Aplicar filtros' }).click();
  expect((await response).status()).toBe(200);
  const badges = await page.locator('.sod-table tbody app-status-badge').allInnerTexts();
  expect(badges.length).toBeGreaterThan(0);
  for (const badge of badges) expect(badge.trim()).toBe(firstBadge);
  // Un período al revés no se consulta.
  const before = page.waitForResponse((r) => r.url().includes('/api/sod-supervision?'), { timeout: 1_500 }).catch(() => null);
  await page.getByLabel('Hasta').fill('2020-01-01');
  await page.getByRole('button', { name: 'Aplicar filtros' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'no puede ser anterior' })).toBeVisible();
  expect(await before).toBeNull();
  await page.getByRole('button', { name: 'Restablecer filtros' }).click();
  await expect(page.locator('.sod-table tbody tr').first()).toBeVisible();
});

test('exporta el resultado filtrado como CSV con nombres', async () => {
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: /Exportar CSV/ }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^supervision-funciones-\d{4}-\d{2}-\d{2}-\d{4}-\d{2}-\d{2}\.csv$/);
  const text = readFileSync(await file.path(), 'utf8');
  expect(text.split('\n')[0]).toContain('Fecha');
  expect(text).toContain('Desembolsó');
});

for (const [width, height] of [[1440, 900], [1280, 720], [1024, 768], [768, 1024], [390, 844]] as const) {
  test(`${width}×${height}: la página no desborda y la tabla se desplaza dentro de su marco`, async () => {
    await page.setViewportSize({ width, height });
    await page.goto('/auditoria/segregacion');
    await expect(page.locator('.sod-table tbody tr').first()).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, 'desborde horizontal de la página').toBeLessThanOrEqual(1);
    // Los controles del filtro caben en su contenedor.
    const outside = await page.evaluate(() => {
      const form = document.querySelector('.sod-filters form')!.getBoundingClientRect();
      return [...document.querySelectorAll<HTMLElement>('.sod-filters :is(input,select,button)')]
        .filter((el) => { const b = el.getBoundingClientRect(); return b.right > form.right + 1 || b.left < form.left - 1; }).length;
    });
    expect(outside).toBe(0);
    await shot(`${width}x${height}`);
  });
}
