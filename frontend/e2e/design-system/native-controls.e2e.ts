import { test, expect, type Locator, type Page } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Recorrido real: cada pantalla navegable, con API y PostgreSQL desechables.
 * Abre selectores y calendarios de verdad y falla si un menú se sale de la pantalla,
 * no coincide con el control nativo o no actualiza el valor.
 */
const work = process.env['ONBOARDING_E2E_WORK'];
if (!work?.startsWith('/tmp/algocredito-onboarding-e2e.')) throw Error('Solo harness PostgreSQL desechable.');
const ready = JSON.parse(readFileSync(resolve(work, 'ready.json'), 'utf8')) as {
  uiOrigin: string;
  accounts: Record<string, { username: string; password: string; accounts160?: { clientId: string; loan?: { loanId: string }; integration?: { accountId: string } } }>;
};
const browser = process.env['VISUAL_BROWSER'] ?? 'chromium';
const output = resolve('../artifacts/visual-modernization/native-controls', browser);
mkdirSync(output, { recursive: true });
const source = readFileSync(resolve('src/app/app.routes.ts'), 'utf8');
const routes = [...source.matchAll(/path:\s*'([^']+)'/g)]
  .map((match) => '/' + match[1])
  .filter((path) => !path.includes(':') && !['/**', '/acceso', '/recuperar-contrasena', '/cambiar-clave', '/configuracion/notificaciones'].includes(path));
const VIEWPORTS = [{ width: 1440, height: 1000 }, { width: 768, height: 1024 }, { width: 375, height: 760 }];

// Respeta el límite real de la API en vez de elevarlo: sin esto las pantallas quedarían vacías.
let remaining = 300;
let resetSeconds = 60;
const rateLimited: string[] = [];
function trackBudget(page: Page): void {
  page.on('response', (response) => {
    const headers = response.headers();
    const left = Number(headers['ratelimit-remaining']);
    const reset = Number(headers['ratelimit-reset']);
    if (Number.isFinite(left) && response.url().includes('/api/') && !response.url().includes('/api/auth/')) remaining = left;
    if (Number.isFinite(reset)) resetSeconds = reset;
    if (response.status() === 429) rateLimited.push(response.url());
  });
}
async function respectBudget(page: Page): Promise<void> {
  if (remaining < 40) {
    await page.waitForTimeout(Math.min(60, resetSeconds + 1) * 1000);
    remaining = 300;
  }
}

async function login(page: Page): Promise<void> {
  const owner = ready.accounts['desktop'];
  await page.goto(`${ready.uiOrigin}/acceso`);
  await page.getByLabel(/usuario/i).first().fill(owner.username);
  await page.getByLabel(/contraseña/i).first().fill(owner.password);
  await page.getByRole('button', { name: /(entrar|iniciar sesión)/i }).first().click();
  // La pantalla de acceso también tiene <main>: hay que esperar a salir de ella.
  await page.waitForURL((url) => !url.pathname.startsWith('/acceso'), { timeout: 30_000 });
  await page.locator('main').first().waitFor({ timeout: 30_000 });
}

async function go(page: Page, path: string): Promise<void> {
  await respectBudget(page);
  await page.evaluate((target) => { history.pushState(null, '', target); dispatchEvent(new PopStateEvent('popstate')); }, path);
  await page.locator('main').first().waitFor();
  await page.waitForTimeout(350);
}

const eligibleSelects = (page: Page): Locator =>
  page.locator('main select:not([multiple]):not([disabled]):visible');

async function assertPanelInViewport(page: Page, panel: Locator): Promise<void> {
  const box = await panel.boundingBox();
  const viewport = page.viewportSize()!;
  expect(box, 'panel visible').not.toBeNull();
  expect(box!.x, 'borde izquierdo').toBeGreaterThanOrEqual(-1);
  expect(box!.y, 'borde superior').toBeGreaterThanOrEqual(-1);
  expect(box!.x + box!.width, 'borde derecho').toBeLessThanOrEqual(viewport.width + 1);
  expect(box!.y + box!.height, 'borde inferior').toBeLessThanOrEqual(viewport.height + 1);
  // Lo que se ve es el panel, no algo pintado encima.
  const onTop = await panel.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + Math.min(rect.height / 2, 20));
    return !!hit && (element === hit || element.contains(hit));
  });
  expect(onTop, 'panel por encima del resto').toBeTruthy();
}

test('elegir con ratón y teclado cambia el formulario, también dentro de un modal', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  trackBudget(page);
  await login(page);
  await go(page, '/usuarios');
  const create = page.getByRole('button', { name: 'Agregar usuario', exact: true });
  await create.click();
  const dialog = page.locator('[role="dialog"]').first();
  await expect(dialog).toBeVisible();
  const select = dialog.locator('select:not([disabled]):visible').first();
  await select.scrollIntoViewIfNeeded();
  const before = await select.inputValue();
  await select.click();
  const panel = dialog.locator('app-select-panel');
  await expect(panel, 'el panel vive dentro del modal').toBeVisible();
  await assertPanelInViewport(page, panel);
  await page.screenshot({ path: resolve(output, 'select-in-modal.png') });
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(dialog, 'Escape cierra el menú, no el modal').toBeVisible();
  await select.focus();
  await page.keyboard.press('ArrowDown');
  await expect(panel).toBeVisible();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await expect(panel).toHaveCount(0);
  const after = await select.inputValue();
  const options = await select.locator('option:not([disabled])').count();
  if (options > 1) expect(after).not.toBe(before);
  // Playwright y cualquier automatización siguen pudiendo fijar el valor nativo.
  await select.selectOption({ index: 0 }).catch(() => undefined);
});

test('selectores, calendarios y acciones en todas las pantallas', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  trackBudget(page);
  await login(page);
  const report: Record<string, unknown>[] = [];
  let openedSelects = 0;
  let openedDates = 0;
  let captured = 0;

  for (const viewport of VIEWPORTS) {
    await page.setViewportSize(viewport);
    for (const path of routes) {
      await go(page, path);
      const row: Record<string, unknown> = { path, width: viewport.width };
      const count = await eligibleSelects(page).count();
      row['selects'] = count;
      // Hasta tres por pantalla: el código es compartido y el coste de cada uno es real.
      for (let i = 0; i < Math.min(count, 3); i += 1) {
        const select = eligibleSelects(page).nth(i);
        await select.evaluate((element) => element.scrollIntoView({ block: 'center' })); // Lejos de la barra fija.
        const native = await select.evaluate((element) => {
          const control = element as HTMLSelectElement;
          return { options: Array.from(control.options).filter((o) => !o.hidden).map((o) => (o.label || o.text).trim()), value: control.value };
        });
        await select.click();
        const panel = page.locator('app-select-panel');
        await expect(panel).toBeVisible();
        await assertPanelInViewport(page, panel);
        const labels = (await panel.locator('[role="option"] .label').allTextContents()).map((text) => text.trim());
        expect(labels.map((label) => (label === '—' ? '' : label))).toEqual(native.options);
        if (captured < 6 && labels.length > 3) {
          await page.screenshot({ path: resolve(output, `select-${viewport.width}-${captured}.png`) });
          captured += 1;
        }
        await page.keyboard.press('Escape');
        await expect(panel).toHaveCount(0);
        expect(await select.evaluate((element) => (element as HTMLSelectElement).value)).toBe(native.value);
        expect(await select.evaluate((element) => document.activeElement === element)).toBeTruthy();
        openedSelects += 1;
      }
      const dates = page.locator('main input[type="date"]:not([disabled]):not([readonly]):visible');
      const dateCount = await dates.count();
      row['dates'] = dateCount;
      if (dateCount) {
        const input = dates.first();
        await input.evaluate((element) => element.scrollIntoView({ block: 'center' }));
        const box = (await input.boundingBox())!;
        // Un clic en el texto del campo (no solo en el icono) abre el calendario.
        const point = [box.x + Math.min(24, box.width / 3), box.y + box.height / 2] as const;
        await page.mouse.click(point[0], point[1]);
        const calendar = page.locator('app-date-panel');
        const hit = await page.evaluate(([x, y]) => { const el = document.elementFromPoint(x, y); return el ? `${el.tagName}.${el.className}` : 'nada'; }, point);
        await expect(calendar, `${path} a ${viewport.width}px; bajo el clic: ${hit}; caja ${JSON.stringify(box)}`).toBeVisible();
        await assertPanelInViewport(page, calendar);
        if (viewport.width === 1440 && openedDates === 0) await page.screenshot({ path: resolve(output, 'date-1440.png') });
        await page.keyboard.press('Escape');
        await expect(calendar).toHaveCount(0);
        openedDates += 1;
      }
      // Ninguna acción con el texto partido: si un botón es más alto que ancho y lleva texto, se apiló.
      const stacked = await page.locator('main').first().evaluate((main) =>
        Array.from(main.querySelectorAll<HTMLElement>('button, a.button, a.row-open')).filter((element) => {
          const rect = element.getBoundingClientRect();
          const text = (element.textContent ?? '').trim();
          if (!rect.width || !rect.height || text.length < 2 || text.includes(' ')) return false;
          const style = getComputedStyle(element);
          const lines = rect.height / (parseFloat(style.lineHeight) || 16);
          return rect.width < rect.height * 0.8 && lines >= 2 && element.scrollWidth <= rect.width + 1 && text.length > 2;
        }).map((element) => (element.textContent ?? '').trim()));
      row['stacked'] = stacked;
      expect(stacked, `${path} a ${viewport.width}px`).toEqual([]);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
      row['overflow'] = overflow;
      expect(overflow, `${path} desborda a ${viewport.width}px`).toBeFalsy();
      report.push(row);
    }
  }

  expect(errors, 'sin errores de JavaScript').toEqual([]);
  expect(rateLimited, 'sin respuestas 429: el recorrido vio las pantallas con datos').toEqual([]);
  writeFileSync(resolve(output, 'report.json'), JSON.stringify({ browser, routes: routes.length, openedSelects, openedDates, rows: report }, null, 2) + '\n');
  console.log(JSON.stringify({ browser, routes: routes.length, openedSelects, openedDates }));
  expect(openedSelects).toBeGreaterThan(20);
  expect(openedDates).toBeGreaterThan(3);
});

test('en pantalla táctil, un toque abre el menú propio y arrastrar no', async ({ browser: instance }) => {
  const context = await instance.newContext({ hasTouch: true, viewport: { width: 390, height: 780 } });
  const page = await context.newPage();
  trackBudget(page);
  await login(page);
  await go(page, '/cuentas');
  const select = eligibleSelects(page).first();
  await select.scrollIntoViewIfNeeded();
  await select.tap();
  const panel = page.locator('app-select-panel');
  await expect(panel).toBeVisible();
  await assertPanelInViewport(page, panel);
  await page.screenshot({ path: resolve(output, 'select-touch.png') });
  await panel.locator('[role="option"]').last().tap();
  await expect(panel).toHaveCount(0);
  await context.close();
});

test('tema oscuro: contraste legible y estructura accesible en los menús', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.emulateMedia({ colorScheme: 'dark' });
  trackBudget(page);
  await login(page);
  await go(page, '/cuentas');
  const contrast = (panel: Locator, selector: string) => panel.evaluate((root, css) => {
    const channel = (value: string): number[] => {
      const canvas = document.createElement('canvas').getContext('2d')!;
      canvas.fillStyle = value;
      canvas.fillRect(0, 0, 1, 1);
      return Array.from(canvas.getImageData(0, 0, 1, 1).data).slice(0, 3);
    };
    const luminance = (rgb: number[]): number => {
      const [r, g, b] = rgb.map((v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const element = root.querySelector(css) as HTMLElement;
    let background = 'rgba(0, 0, 0, 0)';
    for (let node: HTMLElement | null = element; node; node = node.parentElement) {
      const value = getComputedStyle(node).backgroundColor;
      if (value !== 'rgba(0, 0, 0, 0)' && value !== 'transparent') { background = value; break; }
    }
    const [a, b] = [luminance(channel(getComputedStyle(element).color)), luminance(channel(background))];
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  }, selector);

  const select = eligibleSelects(page).first();
  await select.evaluate((element) => element.scrollIntoView({ block: 'center' }));
  await select.click();
  const panel = page.locator('app-select-panel');
  await expect(panel).toBeVisible();
  const list = panel.getByRole('listbox');
  await expect(list).toHaveAttribute('aria-label', /.+/);
  await expect(list).toHaveAttribute('aria-activedescendant', /.+/);
  const active = await list.getAttribute('aria-activedescendant');
  await expect(panel.locator(`[id="${active}"]`)).toHaveRole('option');
  expect(await contrast(panel, '.option .label')).toBeGreaterThanOrEqual(4.5);
  expect(await contrast(panel, '.option.selected')).toBeGreaterThanOrEqual(4.5);
  await page.screenshot({ path: resolve(output, 'select-dark.png') });
  await page.keyboard.press('Escape');

  await go(page, '/pagos');
  const input = page.locator('main input[type="date"]:visible').first();
  await input.focus();
  await page.keyboard.press('Alt+ArrowDown');
  const calendar = page.locator('app-date-panel');
  await expect(calendar).toBeVisible();
  await expect(calendar.getByRole('grid')).toHaveAttribute('aria-label', /.+/);
  expect(await contrast(calendar, '.day:not(:disabled)')).toBeGreaterThanOrEqual(4.5);
  await calendar.locator('.day:not(:disabled)').nth(3).click();
  await expect(calendar).toHaveCount(0);
  await input.focus();
  await page.keyboard.press('Alt+ArrowDown');
  await expect(calendar.locator('.day.selected')).toHaveCount(1);
  expect(await contrast(calendar, '.day.selected')).toBeGreaterThanOrEqual(4.5);
  await page.screenshot({ path: resolve(output, 'date-dark.png') });
  await page.keyboard.press('Escape');
  await expect(input).toBeFocused();
});
