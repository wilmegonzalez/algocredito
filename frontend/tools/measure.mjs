/**
 * Mide el rendimiento real contra el build de producción.
 *
 * Cada módulo se abre con un clic, no con `goto`: recargar la aplicación en
 * cada pantalla mediría el arranque una y otra vez en vez de la navegación,
 * que es lo que hace de verdad quien la usa.
 */
import { chromium } from 'playwright';
const BASE = process.env.BASE || 'http://localhost:4310';
/*
 * Se mide contra la empresa sembrada con volumen —20 000 clientes, 30 000
 * préstamos, 120 000 pagos—, no contra una de una fila. Con tres registros
 * cualquier pantalla parece rápida y ningún cuello de botella aparece.
 */
const tenant = {
  username: process.env.BENCH_USER || 'perf.operador',
  password: process.env.BENCH_PASSWORD || 'Rendimiento-2026-Local!'
};

const MODULES = [
  ['Inicio', /^Resumen$/],
  ['Clientes', /^Clientes$/],
  ['Préstamos', /^Préstamos$/],
  ['Pagos', /^Pagos$/],
  ['Reportes', /^Reportes$/],
  ['Nómina', /^Nómina$/],
  ['Configuración', /^Empresa y políticas$/]
];

const browser = await chromium.launch();
const context = await browser.newContext({ storageState: undefined });
const page = await context.newPage();

const requests = [];
// Pantallas que terminaron en estado de error durante la medición.
const errores = [];
page.on('requestfinished', async (request) => {
  const response = await request.response();
  requests.push({
    url: request.url(),
    api: request.url().includes('/api/'),
    ms: (await request.timing()).responseEnd
  });
});

// ---- Carga inicial ----
const startLoad = Date.now();
await page.goto(`${BASE}/acceso`, { waitUntil: 'networkidle' });
const cold = Date.now() - startLoad;
const paint = await page.evaluate(() => {
  const fcp = performance.getEntriesByName('first-contentful-paint')[0];
  const nav = performance.getEntriesByType('navigation')[0];
  return {
    fcp: Math.round(fcp?.startTime ?? 0),
    ttfb: Math.round(nav?.responseStart ?? 0),
    domNodes: document.querySelectorAll('*').length,
    transferred: performance.getEntriesByType('resource')
      .reduce((total, entry) => total + (entry.transferSize || 0), 0)
  };
});
console.log(`ARRANQUE  cold=${cold}ms  fcp=${paint.fcp}ms  ttfb=${paint.ttfb}ms  ` +
  `dom=${paint.domNodes}  transferido=${Math.round(paint.transferred / 1024)}KB  ` +
  `peticiones=${requests.length}`);

await page.getByLabel(/Correo electrónico o usuario/i).fill(tenant.username);
await page.getByLabel(/^Contraseña/i).fill(tenant.password);
await page.getByRole('button', { name: /Entrar a mi cuenta/i }).click();
await page.waitForURL(/\/inicio/, { timeout: 30_000 });
await page.waitForLoadState('networkidle');
await page.waitForTimeout(2500);
if (process.env.DETALLE) {
  console.log('--- peticiones del panel de inicio ---');
  for (const call of requests.filter((entry) => entry.api).sort((a, b) => b.ms - a.ms).slice(0, 8)) {
    console.log('    ' + Math.round(call.ms) + 'ms  ' + call.url.replace(BASE, ''));
  }
}

// ---- Navegación entre módulos ----
for (const [name, link] of MODULES) {
  const before = requests.length;
  const sidebar = page.getByRole('navigation').first();
  const target = sidebar.getByRole('link', { name: link }).first();
  if (!(await target.count())) { console.log(`${name.padEnd(14)} SIN ENLACE`); continue; }
  // El grupo del menú puede estar plegado: se despliega, como haría cualquiera.
  const group = target.locator('xpath=ancestor::*[starts-with(@id, "nav-group-")]').first();
  if (await group.count()) {
    const toggle = sidebar.locator(`button.nav-toggle[aria-controls="${await group.getAttribute('id')}"]`);
    if (await toggle.count() && await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
  }
  /*
   * `networkidle` no sirve tras un cambio de ruta en una SPA: no hay
   * navegación del navegador y la red ya está quieta en el instante en que
   * se pregunta. Medía cero peticiones y un DOM que no crecía, es decir,
   * medía la pantalla antes de que cargara.
   *
   * Se espera a que aparezca contenido de verdad —una fila, una tarjeta o un
   * estado vacío— y luego se deja un margen para que lleguen las peticiones
   * secundarias.
   */
  const started = Date.now();
  await target.click();
  await page.waitForFunction(() => {
    const main = document.querySelector('main');
    if (!main) return false;
    return main.querySelector(
      'tbody tr, .empty-state, .kpi-card, article, .load-error, a.loan-card, a.loan-row, a.client-card'
    ) !== null;
  }, { timeout: 20_000 }).catch(() => undefined);
  const elapsed = Date.now() - started;
  /*
   * Una pantalla rota también deja de cargar, y muy deprisa. Sin esta
   * comprobación la herramienta daba por buena una medición de una petición
   * que devolvía 500, y el número mejoraba justo cuando algo fallaba.
   */
  const roto = await page.evaluate(() =>
    !!document.querySelector('main .load-error') ||
    /No pudimos cargar/i.test(document.querySelector('main')?.textContent ?? ''));
  if (roto) errores.push(name);
  // Margen para lo que llega después del primer contenido.
  await page.waitForTimeout(1500);
  const madeRequests = requests.slice(before);
  const apiCalls = madeRequests.filter((entry) => entry.api);
  // Duplicados: la misma URL pedida más de una vez en la misma navegación.
  const seen = new Map();
  for (const call of apiCalls) seen.set(call.url, (seen.get(call.url) ?? 0) + 1);
  const duplicated = [...seen.values()].filter((count) => count > 1).length;
  const stats = await page.evaluate(() => ({
    dom: document.querySelectorAll('*').length,
    longTasks: performance.getEntriesByType('longtask').length,
    memory: Math.round((performance.memory?.usedJSHeapSize ?? 0) / 1048576)
  }));
  const slowest = apiCalls.sort((a, b) => b.ms - a.ms)[0];
  if (process.env.DETALLE) {
    for (const call of apiCalls) {
      console.log('    ' + Math.round(call.ms) + 'ms  ' + call.url.replace(BASE, ''));
    }
  }
  console.log(
    `${name.padEnd(14)} nav=${String(elapsed).padStart(5)}ms  api=${String(apiCalls.length).padStart(2)}` +
    `  dup=${duplicated}  dom=${String(stats.dom).padStart(4)}  mem=${stats.memory}MB` +
    `  lenta=${slowest ? Math.round(slowest.ms) + 'ms' : '-'}`
  );
}

if (errores.length > 0) {
  console.error(
    `\nMEDICIÓN INVÁLIDA: estas pantallas terminaron en error -> ${errores.join(', ')}`
  );
  await browser.close();
  process.exit(1);
}

await browser.close();
