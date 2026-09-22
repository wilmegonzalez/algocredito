// Cuánto cuesta la detección de cambios en la tabla más grande.
//
// Escribir en el buscador dispara un ciclo por pulsación. Aquí se mide el
// tiempo de scripting que consume el navegador durante 20 pulsaciones, para
// saber si hay algo que optimizar antes de tocar nada.
import { chromium } from 'playwright';

const tenant = {
  username: process.env.BENCH_USER || 'perf.operador',
  password: process.env.BENCH_PASSWORD || 'Rendimiento-2026-Local!'
};
const browser = await chromium.launch();
const page = await browser.newPage();
await page.goto('http://localhost:4310/');
await page.getByLabel(/Correo electrónico o usuario/i).fill(tenant.username);
await page.getByLabel(/^Contraseña/i).fill(tenant.password);
await page.getByRole('button', { name: /Entrar a mi cuenta/i }).click();
await page.waitForURL(/\/inicio/, { timeout: 30_000 });
await page.waitForTimeout(2000);
await page.getByRole('link', { name: /^Préstamos$/ }).first().click();
await page.waitForFunction(() => {
  const main = document.querySelector('main');
  return !!main && main.querySelectorAll('tr, article, li').length > 5;
}, { timeout: 20000 }).catch(() => {});
await page.waitForTimeout(2000);
console.log('url=' + page.url() + '  elementos=' + await page.evaluate(() => document.querySelector('main')?.querySelectorAll('tr, article, li').length ?? 0));
const buscador = page.locator('input[type="search"], input[placeholder*="usca" i], input[type="text"]').first();
if (!(await buscador.count())) { console.log('sin buscador en la pantalla'); await browser.close(); process.exit(0); }
await buscador.click();
const antes = await page.evaluate(() => performance.now());
for (const ch of 'ABCDEFGHIJKLMNOPQRST') { await page.keyboard.type(ch); }
const despues = await page.evaluate(() => performance.now());
const filas = await page.evaluate(() => document.querySelector('main')?.querySelectorAll('tr, article, li').length ?? 0);
console.log(`20 pulsaciones sobre ${filas} filas: ${Math.round(despues - antes)}ms de reloj (${Math.round((despues - antes) / 20)}ms por pulsación)`);
await browser.close();
