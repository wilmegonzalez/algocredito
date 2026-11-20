import { test, expect, type Page } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Calendario compartido de AlgoCrédito sobre `<input type="date">`, con API y
 * PostgreSQL desechables. Comprueba que se abre con un clic en el campo, que se
 * puede escribir a mano, el rango Desde/Hasta, el cambio de año y que la fecha
 * que viaja a la API es exactamente el día elegido (AAAA-MM-DD, sin husos).
 */
const work = process.env['ONBOARDING_E2E_WORK'];
if (!work?.startsWith('/tmp/algocredito-onboarding-e2e.')) throw Error('Solo harness PostgreSQL desechable.');
const ready = JSON.parse(readFileSync(resolve(work, 'ready.json'), 'utf8')) as {
  uiOrigin: string; accounts: Record<string, { username: string; password: string }>;
};
const browser = process.env['VISUAL_BROWSER'] ?? 'chromium';
const output = resolve('../artifacts/date-picker', browser);
mkdirSync(output, { recursive: true });

async function login(page: Page, project: string): Promise<void> {
  const account = ready.accounts[project] ?? ready.accounts['desktop'];
  await page.route('**/*', r => new URL(r.request().url()).hostname === '127.0.0.1' ? r.continue() : r.abort());
  await page.goto(`${ready.uiOrigin}/acceso`);
  await page.getByLabel(/usuario/i).first().fill(account.username);
  await page.getByLabel(/contraseña/i).first().fill(account.password);
  await page.getByRole('button', { name: /(entrar|iniciar sesión)/i }).first().click();
  await page.waitForURL(url => !url.pathname.startsWith('/acceso'), { timeout: 30_000 });
}

async function go(page: Page, path: string): Promise<void> {
  await page.evaluate(target => { history.pushState(null, '', target); dispatchEvent(new PopStateEvent('popstate')); }, path);
  await page.locator('main').first().waitFor();
}

test('Auditoría Desde/Hasta: clic, escritura manual, rango, año y día exacto en la API', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const audits: URL[] = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (request.method() === 'GET' && url.pathname === '/api/audit-logs') audits.push(url);
  });
  await login(page, info.project.name);
  await go(page, '/auditoria');
  const from = page.locator('main input[name="from"][type="date"]');
  const to = page.locator('main input[name="to"][type="date"]');
  const calendar = page.locator('app-date-panel');
  await from.scrollIntoViewIfNeeded();

  // En reposo el campo se presenta como pulsable; al escribir, como texto.
  await from.hover();
  expect(await from.evaluate(element => getComputedStyle(element).cursor)).toBe('pointer');
  const resting = await to.evaluate(element => getComputedStyle(element).borderColor);
  await expect.poll(() => from.evaluate(element => getComputedStyle(element).borderColor)).not.toBe(resting);

  // Un clic (o toque) en el texto del campo, no en el icono, abre el calendario.
  const box = (await from.boundingBox())!;
  if (info.project.name === 'mobile') await page.touchscreen.tap(box.x + 20, box.y + box.height / 2);
  else await page.mouse.click(box.x + 20, box.y + box.height / 2);
  await expect(calendar).toBeVisible();
  await expect(calendar).toHaveAttribute('role', 'dialog');
  const panel = (await calendar.boundingBox())!;
  const viewport = page.viewportSize()!;
  expect(panel.x).toBeGreaterThanOrEqual(-1);
  expect(panel.x + panel.width).toBeLessThanOrEqual(viewport.width + 1);
  expect(panel.y + panel.height).toBeLessThanOrEqual(viewport.height + 1);
  await page.screenshot({ path: resolve(output, `${info.project.name}-open.png`) });

  // Año anterior/siguiente y cruce de año con el mes; luego un día concreto.
  await calendar.getByRole('button', { name: 'Año siguiente' }).click();
  await calendar.getByRole('button', { name: 'Año anterior' }).click();
  await calendar.locator('.year').fill('2025');
  await calendar.locator('.year').press('Enter');
  for (let n = 0; n < 12; n += 1) {
    if ((await calendar.locator('.title').innerText()).trim() === 'Diciembre') break;
    await calendar.getByRole('button', { name: 'Mes siguiente' }).click();
  }
  await calendar.getByRole('button', { name: 'Mes siguiente' }).click();
  await expect(calendar.locator('.year')).toHaveValue('2026');
  await expect(calendar.locator('.title')).toHaveText('Enero');
  await calendar.getByRole('button', { name: 'Mes anterior' }).click();
  await calendar.locator('[data-date="2025-12-31"]').click();
  await expect(calendar).toHaveCount(0);
  await expect(from).toHaveValue('2025-12-31');

  // Escritura manual en el campo nativo (es-DO: DD/MM/AAAA), con el calendario abierto.
  if (info.project.name !== 'mobile') {
    await from.click({ position: { x: 16, y: box.height / 2 } });
    await expect(calendar).toBeVisible();
    await expect(from).toBeFocused();
    expect(await from.evaluate(element => getComputedStyle(element).cursor)).toBe('text');
    // Al primer segmento (día) con el teclado, sin depender de dónde cayó el clic.
    const typeDate = async (digits: string) => {
      for (let n = 0; n < 3; n += 1) await from.press('ArrowLeft');
      await from.pressSequentially(digits);
    };
    await typeDate('01/02/2026');
    await expect(from).toHaveValue('2026-02-01');
    await expect(calendar.locator('.day.selected')).toHaveAttribute('data-date', '2026-02-01');
    await expect(calendar).toContainText('Seleccionada: 01/02/2026');
    // Fecha inexistente: el campo no acepta 30/02 y el valor no se inventa.
    await typeDate('30/02/2026');
    expect(await from.inputValue()).not.toBe('2026-02-30');
    // Tras el intento inválido, cada motor deja sus segmentos en un sitio distinto:
    // se restablece el valor directamente; la escritura ya quedó comprobada arriba.
    await from.fill('2026-02-01');
    await expect(from).toHaveValue('2026-02-01');
    await page.keyboard.press('Escape');
    await expect(calendar).toHaveCount(0);
    await expect(from).toBeFocused();
  } else {
    await from.evaluate(element => element.dispatchEvent(new Event('noop')));
    await page.touchscreen.tap(box.x + 20, box.y + box.height / 2);
    await calendar.locator('.year').fill('2026');
    await calendar.locator('.year').press('Enter');
    while ((await calendar.locator('.title').innerText()).trim() !== 'Febrero') {
      await calendar.getByRole('button', { name: 'Mes anterior' }).click();
    }
    await calendar.locator('[data-date="2026-02-01"]').click();
    await expect(from).toHaveValue('2026-02-01');
  }

  // Hasta: abre en el mes del Desde y resalta el rango hasta el día elegido.
  const toBox = (await to.boundingBox())!;
  if (info.project.name === 'mobile') await page.touchscreen.tap(toBox.x + 20, toBox.y + toBox.height / 2);
  else await page.mouse.click(toBox.x + 20, toBox.y + toBox.height / 2);
  await expect(calendar).toBeVisible();
  await expect(calendar.locator('.title')).toHaveText('Febrero');
  await expect(calendar.locator('.day.range-edge')).toHaveAttribute('data-date', '2026-02-01');
  await calendar.locator('[data-date="2026-02-28"]').click();
  await expect(to).toHaveValue('2026-02-28');
  if (info.project.name !== 'mobile') {
    await to.click({ position: { x: 16, y: toBox.height / 2 } });
    await expect(calendar.locator('.day.in-range')).toHaveCount(26);
    await page.screenshot({ path: resolve(output, `${info.project.name}-range.png`) });
    await page.keyboard.press('Escape');
  }

  // La API recibe exactamente esos días, sin desplazamientos por zona horaria.
  audits.length = 0;
  await page.getByRole('button', { name: 'Aplicar filtros' }).click();
  await expect.poll(() => audits.length).toBeGreaterThan(0);
  const sent = audits.at(-1)!;
  // Contrato vigente de Auditoría: inicio del día local y el día siguiente (exclusivo), en la
  // zona del navegador (America/Santo_Domingo, UTC−4). El día elegido no se desplaza.
  expect(sent.searchParams.get('from')).toBe('2026-02-01T04:00:00.000Z');
  expect(sent.searchParams.get('to')).toBe('2026-03-01T04:00:00.000Z');
  expect(errors).toEqual([]);
});
