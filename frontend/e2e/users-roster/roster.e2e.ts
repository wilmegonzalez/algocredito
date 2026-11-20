import { test, expect, type Page } from '@playwright/test';
import { readFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { seedTenant, purgeTenant, type E2ETenant } from '../seed';

/*
 * Usuarios con 2.000 personas sintéticas: la pantalla pide páginas al
 * servidor, nunca el censo completo, y conserva búsqueda, filtro y página.
 */
const work = process.env['ONBOARDING_E2E_WORK'];
if (!work?.startsWith('/tmp/algocredito-onboarding-e2e.')) throw Error('Disposable harness required');
const ready = JSON.parse(readFileSync(resolve(work, 'ready.json'), 'utf8'));
const db = process.env['APP_E2E_DISPOSABLE_DATABASE_URL']!;
if (!/^postgresql:\/\/[^@]+@127\.0\.0\.1:\d+\/onboarding_e2e_test$/.test(db)) throw Error('Disposable database required');
const out = resolve('../artifacts/users-roster'); mkdirSync(out, { recursive: true });
let tenant: E2ETenant; let targetUserId: string;

test.beforeAll(async () => {
  tenant = await seedTenant();
  const suffix = randomUUID().slice(0, 8);
  const pool = new pg.Pool({ connectionString: db });
  try {
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.tenant_id',$1,true)", [tenant.tenantId]);
      const role = randomUUID();
      await c.query("INSERT INTO roles(id,tenant_id,code,name,permissions) VALUES($1,$2,'ROSTER_BASE','Personal de volumen',ARRAY['dashboard.view'])", [role, tenant.tenantId]);
      await c.query(`WITH batch AS (
        INSERT INTO users(name,username,email,password_hash)
        SELECT CASE WHEN n=1777 THEN 'Persona objetivo' ELSE 'Personal ' || lpad(n::text,4,'0') END,
          'roster-' || $3 || '-' || n, 'roster-' || $3 || '-' || n || '@example.test', 'integration-test'
        FROM generate_series(1,2000) n RETURNING id, username)
        INSERT INTO memberships(tenant_id,user_id,role,role_id,is_active,created_at)
        SELECT $1, id, 'CUSTOM', $2, split_part(username,'-',3)::int % 4 <> 0,
          now() + split_part(username,'-',3)::int * interval '1 millisecond' FROM batch`, [tenant.tenantId, role, suffix]);
      targetUserId = (await c.query("SELECT id FROM users WHERE username=$1", [`roster-${suffix}-1777`])).rows[0].id;
      await c.query('COMMIT');
    } finally { c.release(); }
  } finally { await pool.end(); }
});
test.afterAll(async () => { await purgeTenant(tenant.tenantId); });

async function login(page: Page): Promise<URL[]> {
  await page.route('**/*', r => new URL(r.request().url()).hostname === '127.0.0.1' ? r.continue() : r.abort());
  await page.goto(ready.uiOrigin + '/acceso');
  await page.getByLabel(/Correo electrónico o usuario/).fill(tenant.username);
  await page.locator('input[name=password]').fill(tenant.password);
  await page.getByRole('button', { name: /Iniciar sesión/ }).click();
  await page.waitForURL(/\/inicio/);
  const requests: URL[] = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (request.method() === 'GET' && url.pathname === '/api/users') requests.push(url);
  });
  return requests;
}

const rows = (page: Page) => page.locator('.data-table tbody tr');

test('2.000 usuarios: páginas del servidor, búsqueda, filtros y regreso con estado', async ({ page }, info) => {
  const requests = await login(page);
  await page.goto(ready.uiOrigin + '/usuarios');
  await expect(rows(page)).toHaveCount(25);
  await expect(page.getByText('2001 personas en esta empresa')).toBeVisible();
  await expect(page.getByText(/Página 1 de 81/)).toBeVisible();
  // Nunca se pide el censo completo para listar.
  expect(requests.length).toBeGreaterThan(0);
  expect(requests.every(url => url.searchParams.get('page') !== null)).toBe(true);

  requests.length = 0;
  await page.getByLabel('Buscar personas por nombre, correo, usuario, rol o sucursal').pressSequentially('Persona objetivo', { delay: 20 });
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText('Persona objetivo');
  await expect(page.getByText('1 persona de 2001 en esta empresa')).toBeVisible();
  expect(requests.length).toBeLessThanOrEqual(2);
  expect(requests.at(-1)?.searchParams.get('search')).toBe('Persona objetivo');

  await page.getByLabel('Buscar personas por nombre, correo, usuario, rol o sucursal').fill('');
  await page.getByRole('group', { name: 'Filtrar personas' }).getByRole('button', { name: 'Inactivos' }).click();
  await expect(page.getByText('500 personas de 2001 en esta empresa')).toBeVisible();
  await expect(rows(page).filter({ hasText: 'ACTIVO' }).filter({ hasNotText: 'INACTIVO' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Ir a la página 3', exact: true }).click();
  await expect(page.getByText(/Página 3 de 20/)).toBeVisible();

  await page.getByLabel('Personas por página').selectOption('50');
  await expect(rows(page)).toHaveCount(50);
  await expect(page.getByText(/Página 1 de 10/)).toBeVisible();
  await page.getByRole('button', { name: 'Ir a la página 2', exact: true }).click();
  await expect(page.getByText(/Página 2 de 10/)).toBeVisible();
  // Inactivos: n múltiplo de 4, en orden de alta; la página 2 de 50 empieza en 204.
  const second = 'Personal 0204';
  await expect(rows(page).first()).toContainText(second);

  // Ficha y regreso: se conservan filtro, tamaño y página, sin nada en la URL.
  await rows(page).first().locator('.cell-open').click();
  await expect(page.getByRole('dialog').first()).toBeVisible();
  await page.keyboard.press('Escape');
  // Navegación interna (sin recargar): ir a Roles y volver con «Atrás».
  await page.locator('.heading-actions').getByRole('link', { name: /Roles y permisos/ }).click();
  await page.waitForURL(/\/roles/);
  requests.length = 0;
  await page.goBack();
  await page.waitForURL(/\/usuarios$/);
  await expect(page.getByText(/Página 2 de 10/)).toBeVisible();
  await expect(rows(page).first()).toContainText(second);
  expect(requests[0]?.searchParams.get('filter')).toBe('INACTIVE');
  expect(new URL(page.url()).search).toBe('');
  await page.screenshot({ path: resolve(out, `${info.project.name}-roster.png`) });

  // Responsive: la tabla se desplaza en su contenedor; la página no desborda.
  for (const width of [768, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `ancho ${width}`).toBeLessThanOrEqual(1);
    await expect(page.getByRole('button', { name: 'Ir a la página siguiente', exact: true })).toBeVisible();
  }
  await page.screenshot({ path: resolve(out, `${info.project.name}-roster-390.png`) });
});

test('?member= abre la ficha de una persona que no está en la primera página', async ({ page }) => {
  await login(page);
  await page.goto(ready.uiOrigin + '/usuarios?member=' + targetUserId);
  await expect(page.getByRole('dialog', { name: 'Persona objetivo', exact: true })).toBeVisible();
  await expect(rows(page)).toHaveCount(25);
});

test('Horarios y Cartera buscan personas por páginas, sin el censo completo', async ({ page }) => {
  const requests = await login(page);
  await page.goto(ready.uiOrigin + '/horarios-acceso');
  const table = page.locator('.members-surface tbody tr');
  await expect(table).toHaveCount(25);
  await expect(page.locator('.members-surface').getByText(/Página 1 de 81/)).toBeVisible();
  await page.getByLabel('Buscar usuarios por nombre, usuario o correo').fill('Persona objetivo');
  await expect(table).toHaveCount(1);
  await expect(table).toContainText('Persona objetivo');

  await page.goto(ready.uiOrigin + '/analisis-cartera');
  await page.getByRole('tab', { name: /Préstamos/ }).click();
  const picker = page.locator('app-member-picker[name=collectorId]');
  await expect(picker.getByText(/1–25 de 1501/)).toBeVisible();
  await picker.getByLabel('Buscar cobrador').fill('Persona objetivo');
  await expect(picker.getByText('1–1 de 1')).toBeVisible();
  await picker.getByLabel('Cobrador', { exact: true }).selectOption({ label: 'Persona objetivo' });
  await expect(picker.getByLabel('Cobrador', { exact: true })).toHaveValue(targetUserId);
  expect(requests.length).toBeGreaterThan(0);
  expect(requests.every(url => url.searchParams.get('page') !== null || url.searchParams.has('userId'))).toBe(true);
});
