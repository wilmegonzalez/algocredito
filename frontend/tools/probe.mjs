import { chromium } from 'playwright';


const tenant = { username: 'perf.operador', password: 'Rendimiento-2026-Local!' };
const browser = await chromium.launch();
const page = await (await browser.newContext({ storageState: undefined })).newPage();
page.on('response', async (r) => {
  if (r.url().includes('/api/')) console.log(r.status(), r.url().slice(-40), (await r.text().catch(() => '')).slice(0, 120));
});
page.on('console', (m) => { if (m.type() === 'error') console.log('CONSOLA', m.text().slice(0, 160)); });
await page.goto('http://localhost:4310/acceso', { waitUntil: 'networkidle' });
await page.getByLabel(/Correo electrónico o usuario/i).fill(tenant.username);
await page.getByLabel(/^Contraseña/i).fill(tenant.password);
await page.getByRole('button', { name: /Entrar a mi cuenta/i }).click();
await page.waitForTimeout(4000);
console.log('URL FINAL', page.url());
await browser.close();
