// Arranque en frío bajo una red realista.
//
// En localhost el ancho de banda es infinito y el peso del build no se nota:
// medir ahí dice que comprimir no sirve de nada, y es falso. Estas cifras se
// toman con el estrangulador del propio navegador, no extrapolando.
import { chromium } from 'playwright';

const PERFILES = {
  '4G  (9 Mbps, 60 ms)': { downloadThroughput: 9 * 1024 * 1024 / 8, uploadThroughput: 3 * 1024 * 1024 / 8, latency: 60 },
  '3G  (1.6 Mbps, 150 ms)': { downloadThroughput: 1.6 * 1024 * 1024 / 8, uploadThroughput: 750 * 1024 / 8, latency: 150 }
};

for (const [nombre, red] of Object.entries(PERFILES)) {
  const muestras = [];
  let transferido = 0;
  for (let i = 0; i < 3; i++) {
    const browser = await chromium.launch();
    const context = await browser.newContext();
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.emulateNetworkConditions', { offline: false, ...red });
    const inicio = Date.now();
    await page.goto('http://localhost:4310/', { waitUntil: 'load' });
    muestras.push(Date.now() - inicio);
    transferido = await page.evaluate(() =>
      performance.getEntriesByType('resource').concat(performance.getEntriesByType('navigation'))
        .reduce((s, e) => s + e.transferSize, 0));
    await browser.close();
  }
  const media = muestras.reduce((s, v) => s + v, 0) / muestras.length;
  console.log(`${nombre.padEnd(24)} carga=${Math.round(media)}ms  (${muestras.join('/')})  transferido=${Math.round(transferido / 1024)}KB`);
}
