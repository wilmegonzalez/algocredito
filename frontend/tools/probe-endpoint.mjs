/**
 * Mide un endpoint varias veces desde la propia sesión del navegador.
 *
 * Una sola medición no distingue un endpoint lento de una caché fría: la
 * primera consulta tras arrancar el servidor paga la planificación y la
 * lectura desde disco. Lo que importa es el estado estable.
 */
import { chromium } from 'playwright';

const BASE = process.env.BASE || 'http://localhost:4310';
const PATHS = (process.env.PATHS ?? '/api/operations/pending-work').split(',');
const RUNS = Number(process.env.RUNS || 6);
const tenant = { username: 'perf.operador', password: 'Rendimiento-2026-Local!' };

const browser = await chromium.launch();
const page = await (await browser.newContext({ storageState: undefined })).newPage();
await page.goto(`${BASE}/acceso`, { waitUntil: 'networkidle' });
await page.getByLabel(/Correo electrónico o usuario/i).fill(tenant.username);
await page.getByLabel(/^Contraseña/i).fill(tenant.password);
await page.getByRole('button', { name: /Entrar a mi cuenta/i }).click();
await page.waitForURL(/\/inicio/, { timeout: 30_000 });
await page.waitForTimeout(2000);

for (const path of PATHS) {
  const times = [];
  for (let run = 0; run < RUNS; run += 1) {
    const elapsed = await page.evaluate(async (target) => {
      const started = performance.now();
      // Se usa la misma sesión de la pestaña: cookies, DPoP y cabeceras
      // reales. Un `curl` mediría otra cosa.
      const response = await fetch(target, { credentials: 'include' });
      const body = await response.text();
      return { ms: performance.now() - started, status: response.status, size: body.length };
    }, path);
    times.push(Math.round(elapsed.ms));
    if (run === 0) console.log('    estado=' + elapsed.status + ' bytes=' + elapsed.size);
  }
  const sorted = [...times].sort((a, b) => a - b);
  console.log(
    `${path.padEnd(42)} primera=${String(times[0]).padStart(5)}ms  ` +
    `mediana=${String(sorted[Math.floor(sorted.length / 2)]).padStart(5)}ms  ` +
    `min=${sorted[0]}ms  max=${sorted.at(-1)}ms`
  );
}
await browser.close();
