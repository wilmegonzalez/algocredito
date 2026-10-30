import { test, expect } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { openSidebarLink } from '../navigation';
const work = process.env['ONBOARDING_E2E_WORK'];
if (!work?.startsWith('/tmp/algocredito-onboarding-e2e.')) throw new Error('Use el harness desechable.');
const ready = JSON.parse(readFileSync(resolve(work, 'ready.json'), 'utf8')) as {
  uiOrigin: string; accounts: Record<string, { username: string; password: string }>;
};
test('recursos: acceso real, navegación, reposo visible y oculto', async ({ page, browserName }) => {
  const errors: string[] = [], calls: { path: string; ms: number; status: number }[] = [];
  const started = new Map<object, number>();
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', req => { if (new URL(req.url()).pathname.startsWith('/api/')) started.set(req, performance.now()); });
  page.on('response', res => {
    const start = started.get(res.request());
    if (start !== undefined) calls.push({ path: new URL(res.url()).pathname, ms: performance.now() - start, status: res.status() });
  });
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  // Model tab visibility explicitly so both engines exercise the same contract.
  // No clock acceleration: token refresh and security retain their real timers.
  await page.addInitScript(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () =>
      (window as unknown as { resourceHidden?: boolean }).resourceHidden ? 'hidden' : 'visible' });
  });
  const start = performance.now();
  await page.goto(`${ready.uiOrigin}/acceso`);
  const loginReadyMs = performance.now() - start;
  await page.getByLabel(/Correo electrónico o usuario/i).fill(ready.accounts['desktop']!.username);
  await page.locator('input[name="password"][autocomplete="current-password"]').fill(ready.accounts['desktop']!.password);
  await page.getByRole('button', { name: /Entrar a mi cuenta/i }).click();
  await page.waitForURL(/\/inicio/);
  await expect(page.locator('main h1').first()).toBeVisible();
  const authenticatedMs = performance.now() - start;
  const navigations = [];
  for (let round = 0; round < 3; round++) for (const label of ['Clientes', 'Préstamos', 'Cuentas de clientes']) {
    const at = performance.now();
    await openSidebarLink(page, new RegExp(`^${label}$`));
    await expect(page.locator('main h1').first()).toBeVisible();
    await expect(page.locator('main .skeleton').first()).not.toBeVisible();
    navigations.push({ round, label, ms: performance.now() - at });
  }
  const cdp = browserName === 'chromium' ? await page.context().newCDPSession(page) : null;
  await cdp?.send('Performance.enable');
  const metrics = async () => cdp ? (await cdp.send('Performance.getMetrics')).metrics : null;
  const visibleStart = calls.length, visibleMetricsBefore = await metrics();
  await page.waitForTimeout(65000);
  const visibleCalls = calls.slice(visibleStart), visibleMetricsAfter = await metrics();
  await page.evaluate(() => {
    (window as unknown as { resourceHidden: boolean }).resourceHidden = true;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.waitForTimeout(500); // allow an already in-flight request to finish
  const hiddenStart = calls.length, hiddenMetricsBefore = await metrics();
  await page.waitForTimeout(65000);
  const hiddenCalls = calls.slice(hiddenStart), hiddenMetricsAfter = await metrics();
  if (process.env['RESOURCE_EXPECT_OPTIMIZED'] === '1') {
    expect(hiddenCalls.filter(c => c.path.endsWith('/notifications/unread-count'))).toHaveLength(0);
  }
  const restored = page.waitForResponse(res => res.url().endsWith('/api/notifications/unread-count'));
  await page.evaluate(() => {
    (window as unknown as { resourceHidden: boolean }).resourceHidden = false;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  expect((await restored).status()).toBe(200);
  const resources = await page.evaluate(() => performance.getEntriesByType('resource').map(entry => {
    const e = entry as PerformanceResourceTiming;
    return { path: new URL(e.name).pathname, encodedBytes: e.encodedBodySize, transferBytes: e.transferSize };
  }));
  const report = { browserName, visibility: 'simulated events; 65s real time per window', loginReadyMs,
    authenticatedMs, navigations, calls, visibleCalls, hiddenCalls, resources,
    visibleMetricsBefore, visibleMetricsAfter, hiddenMetricsBefore, hiddenMetricsAfter, errors };
  const out = process.env['RESOURCE_EVIDENCE_DIR'];
  if (out) {
    if (!out.startsWith('/tmp/algocredito-resource-')) throw new Error('Evidence must be private temporary data.');
    mkdirSync(out, { recursive: true, mode: 0o700 });
    writeFileSync(resolve(out, `${process.env['RESOURCE_PHASE'] ?? 'measurement'}-${browserName}.json`), JSON.stringify(report, null, 2), { mode: 0o600 });
  }
  expect(errors).toEqual([]);
  expect(calls.filter(c => c.status >= 500)).toEqual([]);
});
