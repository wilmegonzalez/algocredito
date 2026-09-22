import { chromium } from 'playwright';
const browser = await chromium.launch();
const page = await browser.newPage();
await page.goto('http://localhost:4310/', { waitUntil: 'load' });
await page.waitForTimeout(2500);
const rows = await page.evaluate(() =>
  performance.getEntriesByType('resource').concat(performance.getEntriesByType('navigation')).map((e) => ({
    name: e.name.replace(location.origin + '/', '') || '(index.html)',
    transfer: e.transferSize, decoded: e.decodedBodySize
  })).sort((a, b) => b.transfer - a.transfer));
let t = 0, d = 0;
for (const r of rows) {
  t += r.transfer; d += r.decoded;
  console.log(String(Math.round(r.transfer / 1024)).padStart(5) + ' KB  (sin comprimir ' +
    String(Math.round(r.decoded / 1024)).padStart(4) + ' KB)  ' + r.name.slice(0, 46));
}
console.log(`TOTAL transferido ${Math.round(t / 1024)} KB — sin comprimir serían ${Math.round(d / 1024)} KB — ${rows.length} peticiones`);
await browser.close();
