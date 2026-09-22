/**
 * Cuánto tarda el panel de inicio, visita tras visita.
 *
 * Se navega con clics para que las peticiones lleven la sesión y la prueba
 * DPoP reales; un `fetch` suelto desde la consola devuelve 401 y mide el
 * rechazo, no el trabajo.
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE || 'http://localhost:4310';
const tenant = { username: 'perf.operador', password: 'Rendimiento-2026-Local!' };

const browser = await chromium.launch();
const page = await (await browser.newContext({ storageState: undefined })).newPage();
const calls = [];
page.on('requestfinished', async (request) => {
  if (!request.url().includes('/api/')) return;
  const timing = await request.timing();
  calls.push({ url: request.url().replace(BASE, ''), ms: Math.round(timing.responseEnd) });
});

await page.goto(`${BASE}/acceso`, { waitUntil: 'networkidle' });
await page.getByLabel(/Correo electrónico o usuario/i).fill(tenant.username);
await page.getByLabel(/^Contraseña/i).fill(tenant.password);
await page.getByRole('button', { name: /Entrar a mi cuenta/i }).click();
await page.waitForURL(/\/inicio/, { timeout: 30_000 });
await page.waitForTimeout(2500);

for (let visit = 1; visit <= 4; visit += 1) {
  const before = calls.length;
  await page.getByRole('link', { name: /^Clientes$/ }).first().click();
  await page.waitForTimeout(900);
  const started = Date.now();
  await page.getByRole('link', { name: /^Resumen$/ }).first().click();
  await page.waitForFunction(
    () => document.querySelector(
      'main .kpi-card, main article, main .empty-state, main .load-error'
    ) !== null,
    { timeout: 15_000 }
  ).catch(() => undefined);
  const visible = Date.now() - started;
  /*
   * Una pantalla de error también «carga», y rápido. Sin esta comprobación
   * la sonda daba por buena una medición de /api/dashboard que devolvía 500:
   * el número bajaba y parecía una mejora.
   */
  const roto = await page.evaluate(() =>
    !!document.querySelector('main .load-error') ||
    /No pudimos cargar/i.test(document.querySelector('main')?.textContent ?? ''));
  if (roto) {
    console.error('LA PANTALLA FALLÓ: hay estado de error. La medición no vale.');
    await browser.close();
    process.exit(1);
  }
  await page.waitForTimeout(1200);
  const fresh = calls.slice(before);
  const detail = fresh
    .filter((call) => !call.url.includes('/clients'))
    .map((call) => `${call.url.split('?')[0]} ${call.ms}ms`)
    .join('  ');
  console.log(`visita ${visit}: contenido=${visible}ms | ${detail}`);
}
await browser.close();
