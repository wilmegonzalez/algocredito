import { test, expect, type Page, type Request } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const work = process.env['ONBOARDING_E2E_WORK'];
if (!work?.startsWith('/tmp/algocredito-onboarding-e2e.')) throw Error('Use el arnés desechable.');
const ready = JSON.parse(readFileSync(resolve(work, 'ready.json'), 'utf8')) as {
  uiOrigin: string; accounts: Record<string, { username: string; password: string }>;
};

async function login(page: Page, account: { username: string; password: string }) {
  await page.route('**/*', route => new URL(route.request().url()).origin === ready.uiOrigin
    ? route.continue() : route.abort());
  await page.goto(ready.uiOrigin + '/acceso');
  await page.getByLabel(/Correo electrónico o usuario/i).fill(account.username);
  await page.locator('input[autocomplete="current-password"]').fill(account.password);
  const response = page.waitForResponse(r => r.url().endsWith('/api/auth/login') && r.ok());
  await page.getByRole('button', { name: /Iniciar sesión/i }).click();
  const { user } = await (await response).json();
  await expect(page).toHaveURL(/\/inicio/);
  return user.id as string;
}

// The shortcuts use the existing query-parameter URLs. A popstate keeps the
// lazy route instance mounted, as when following browser back/forward.
async function navigate(page: Page, query: string, section: string) {
  await page.evaluate(url => {
    history.pushState(null, '', url);
    dispatchEvent(new PopStateEvent('popstate'));
  }, '/caja' + query);
  await expect(page.locator('.cash-workspace')).toHaveAttribute('data-section', section);
}

test('a failed current-session read settles and retries only on refresh', async ({ page }, info) => {
  const userId = await login(page, ready.accounts[info.project.name]);
  const id = 'b92a70de-acf0-4592-bceb-43efbb7ddddd';
  const item = {
    id, responsibleUserId: userId, responsibleUser: 'Cajero sintético', status: 'OPEN',
    cashRegisterName: 'Caja de prueba', branchName: 'Principal', currency: 'DOP',
    openingAmount: 1000, operationalDate: '2026-12-14', openedAt: '2026-12-14T12:00:00Z'
  };
  await page.route(url => url.pathname === '/api/cash/sessions', route => route.fulfill({
    json: { items: [item], pagination: { page: 1, limit: 50, total: 1, totalPages: 1 } }
  }));
  let reads = 0;
  await page.route('**/api/cash/sessions/' + id, async route => {
    reads++;
    if (reads === 1) await route.fulfill({ status: 503, json: { message: 'Detalle temporalmente no disponible' } });
    else await route.fulfill({ json: { session: item, summary: [], movements: [], payments: [] } });
  });
  await navigate(page, '?grupo=caja', 'operation');
  const refresh = page.getByRole('button', { name: 'Actualizar', exact: true }).first();
  await expect(refresh).toBeEnabled();
  expect(reads).toBe(1);
  const error = page.locator('p.form-error[role="alert"]').filter({ hasText: /error inesperado/i });
  await expect(error).toBeVisible();
  await refresh.click();
  await expect.poll(() => reads).toBe(2);
  await expect(refresh).toBeEnabled();
  await expect(error).toHaveCount(0);
});

test('every cash submenu refreshes on reentry and discards a pending read', async ({ page }, info) => {
  await login(page, ready.accounts[info.project.name]);
  const counts = new Map<string, number>();
  let held = false;
  let heldRequest: Request | undefined;
  let release!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  const history = '/api/cash/sessions?limit=25';
  const errors: string[] = [];
  let cancelled = false;
  page.on('requestfailed', request => {
    if (request === heldRequest) cancelled = true;
  });
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/api/cash/**', async route => {
    const url = new URL(route.request().url());
    const key = url.pathname === '/api/cash/sessions'
      ? url.pathname + '?limit=' + url.searchParams.get('limit') : url.pathname;
    counts.set(key, (counts.get(key) ?? 0) + 1);
    if (key === history && !held) {
      held = true;
      heldRequest = route.request();
      await barrier;
      await route.fulfill({ status: 503, json: { message: 'Respuesta de una vista anterior' } }).catch(() => {});
      return;
    }
    await route.continue();
  });

  const visits = [
    ['?vista=sessions', 'sessions', history],
    ['?vista=reconciliation', 'reconciliation', '/api/cash/audits'],
    ['?vista=cash', 'cash', '/api/cash/vaults'],
    ['?vista=cash&foco=traslados', 'cash', '/api/cash/transfers'],
    ['?grupo=administracion', 'administration', '/api/cash/cashiers'],
    ['?grupo=caja', 'operation', '/api/cash/daily-summary']
  ] as const;
  try {
    for (const [query, section, key] of [...visits, ...visits]) {
      const before = counts.get(key) ?? 0;
      await navigate(page, query, section);
      await expect.poll(() => counts.get(key) ?? 0).toBeGreaterThan(before);
    }
    await expect.poll(() => cancelled).toBe(true);
    release();
    await expect(page.getByRole('button', { name: 'Actualizar', exact: true }).first()).toBeEnabled();
    await navigate(page, '?vista=sessions', 'sessions');
    await expect(page.getByText('Respuesta de una vista anterior')).toHaveCount(0);
    await page.getByRole('tab', { name: /Operación/ }).click();
    await expect(page.locator('.cash-workspace')).toHaveAttribute('data-section', 'operation');
    await page.evaluate(() => {
      history.pushState(null, '', '/inicio');
      dispatchEvent(new PopStateEvent('popstate'));
    });
    await expect(page.locator('.cash-workspace')).toHaveCount(0);
    await navigate(page, '?vista=cash', 'cash');
    await expect(page.getByRole('button', { name: 'Actualizar', exact: true }).first()).toBeEnabled();
    expect(errors).toEqual([]);
  } finally {
    release();
  }
});

test('a vault list failure leaves transfers available and can be refreshed', async ({ page }, info) => {
  await login(page, ready.accounts[info.project.name]);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  let readings = 0;
  await page.route(url => url.pathname === '/api/cash/vaults', route => {
    readings++;
    return readings === 1
      ? route.fulfill({ status: 503, json: { message: 'Error de bóveda de prueba' } })
      : route.continue();
  });
  const transfers = page.waitForResponse(response =>
    new URL(response.url()).pathname === '/api/cash/transfers' && response.ok());
  await navigate(page, '?vista=cash', 'cash');
  await transfers;
  await expect(page.locator('app-cash-transfers')).toBeVisible();
  const error = page.locator('.cash-workspace > p[role="alert"]').filter({ hasText: /error inesperado/i });
  await expect(error).toBeVisible();
  const refresh = page.getByRole('button', { name: 'Actualizar', exact: true }).first();
  await expect(refresh).toBeEnabled();
  await refresh.click();
  await expect.poll(() => readings).toBe(2);
  await expect(refresh).toBeEnabled();
  await expect(error).toHaveCount(0);
  expect(errors).toEqual([]);
});
