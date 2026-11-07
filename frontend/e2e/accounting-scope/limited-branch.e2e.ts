import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';
const work = process.env['ONBOARDING_E2E_WORK'];
if (!work?.startsWith('/tmp/algocredito-onboarding-e2e.'))
    throw Error('Disposable fixture required.');
const ready = JSON.parse(readFileSync(resolve(work, 'ready.json'), 'utf8')) as { uiOrigin: string; accounts: Record<string, { username: string; password: string; tenantId: string }> };
const db = new URL(process.env['APP_E2E_DISPOSABLE_DATABASE_URL'] ?? '');
if (db.hostname !== '127.0.0.1' || db.pathname !== '/onboarding_e2e_test')
    throw Error('Disposable loopback DB required.');

async function login(page: Page, actor: string) {
    await page.goto(ready.uiOrigin + '/acceso');
    await page.getByLabel(/Correo electrónico o usuario/i).fill(ready.accounts[actor].username);
    await page.locator('input[name=password]').fill(ready.accounts[actor].password);
    const response = page.waitForResponse(r => r.url().endsWith('/api/auth/login') && r.request().method() === 'POST');
    await page.getByRole('button', { name: /Entrar a mi cuenta/i }).click();
    const session = await (await response).json() as { user: { id: string } };
    await page.waitForURL(/\/inicio/);
    return session;
}
function watch(page: Page) {
    const seen: Array<{ path: string; status: number }> = [];
    page.on('response', r => { const path = new URL(r.url()).pathname; if (/\/api\/accounting\/(health|periods\/[^/]+\/(preflight|transitions)|reconciliation-dashboard)/.test(path)) seen.push({ path, status: r.status() }); });
    return seen;
}
async function seedPeriod(tenantId: string) {
    const sql = new pg.Client({ connectionString: db.toString() });
    await sql.connect();
    try {
        await sql.query('BEGIN');
        await sql.query("SELECT set_config('app.tenant_id',$1,true)", [tenantId]);
        await sql.query("SELECT accounting_period_for_date_124($1, (CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo')::date)", [tenantId]);
        await sql.query('COMMIT');
    }
    finally { await sql.end(); }
}

test('con acceso a una sucursal no se ofrece cerrar ni se piden datos de toda la empresa', async ({ page }) => {
    const tenantId = ready.accounts.mobile.tenantId;
    const session = await login(page, 'mobile');
    const sql = new pg.Client({ connectionString: db.toString() });
    await sql.connect();
    try {
        await sql.query('BEGIN');
        await sql.query("SELECT set_config('app.tenant_id',$1,true)", [tenantId]);
        const role = await sql.query("INSERT INTO roles (tenant_id, code, name, permissions, is_system, is_owner) VALUES ($1,'CONTABLE_C11','Contable de sucursal',ARRAY['accounting.view','accounting.period.manage','accounting.period.reopen']::text[],false,false) RETURNING id", [tenantId]);
        const main = await sql.query('SELECT id FROM branches WHERE tenant_id=$1 AND is_main LIMIT 1', [tenantId]);
        await sql.query('INSERT INTO user_branch_assignments (tenant_id,user_id,branch_id,is_primary,assigned_by) VALUES ($1,$2,$3,true,$2) ON CONFLICT DO NOTHING', [tenantId, session.user.id, main.rows[0].id]);
        await sql.query("UPDATE memberships SET role='CUSTOM', role_id=$3 WHERE tenant_id=$1 AND user_id=$2", [tenantId, session.user.id, role.rows[0].id]);
        // Los permisos efectivos unen todos los roles: el de propietario no puede quedar como rol adicional.
        await sql.query(`DELETE FROM membership_roles WHERE tenant_id=$1 AND membership_id IN (SELECT id FROM memberships WHERE tenant_id=$1 AND user_id=$2)`, [tenantId, session.user.id]);
        await sql.query('COMMIT');
    }
    finally { await sql.end(); }
    await seedPeriod(tenantId);
    await page.reload();
    await expect(page.getByRole('navigation').first()).toBeVisible();
    const seen = watch(page);
    // Solo la de esta pantalla: la anterior puede dejar una en vuelo. El cuerpo se lee al llegar: Chromium lo descarta al navegar.
    const periods = page.waitForResponse(r => new URL(r.url()).pathname.endsWith('/api/accounting/periods') && r.request().method() === 'GET' && r.frame().url().includes('/contabilidad'))
        .then(r => r.json() as Promise<Array<Record<string, unknown>>>);
    await page.goto(ready.uiOrigin + '/contabilidad?tab=PERIODOS');
    await expect(page.getByRole('heading', { name: 'Períodos contables' })).toBeVisible();
    await expect(page.locator('.row-actions').first()).toBeAttached();
    // C-12: el período y su estado, sin quién cerró ni por qué, y sin columnas vacías.
    for (const row of await periods)
        expect(Object.keys(row).sort()).toEqual(['fiscalYear', 'id', 'periodEnd', 'periodStart', 'status']);
    await expect(page.locator('.data-table thead th')).toHaveCount(4);
    await expect(page.locator('.data-table tbody tr').first().locator('td')).toHaveCount(4);
    await expect(page.locator('.data-table')).not.toContainText('CERRADO POR');
    await expect(page.locator('.data-table tbody tr').first().locator('app-status-badge')).toBeVisible();
    for (const name of ['Cerrar', 'Cierre blando', 'Deshacer cierre blando', 'Reabrir'])
        await expect(page.locator('.row-actions').getByRole('button', { name, exact: true })).toHaveCount(0);
    await page.goto(ready.uiOrigin + '/contabilidad?tab=CIERRE');
    await expect(page.locator('app-accounting-close')).toContainText('requiere acceso a todas las sucursales');
    await expect(page.locator('app-accounting-close [role=tablist]')).toHaveCount(0);
    await expect(page.locator('app-accounting-close .form-error')).toHaveCount(0);
    await page.waitForLoadState('networkidle');
    expect(seen).toEqual([]);
});

// El plan de esta empresa de prueba no incluye escribir en Contabilidad: el botón se ofrece deshabilitado por el
// plan, una regla aparte. Aquí importa que se ofrece; ejecutar el preflight y el cierre lo prueba postgres-accounting-authorization.
test('con acceso a todas las sucursales se conserva la acción de cerrar y la salud', async ({ page }) => {
    const tenantId = ready.accounts.desktop.tenantId;
    await login(page, 'desktop');
    await seedPeriod(tenantId);
    const seen = watch(page);
    await page.goto(ready.uiOrigin + '/contabilidad?tab=PERIODOS');
    await expect(page.getByRole('heading', { name: 'Períodos contables' })).toBeVisible();
    await expect(page.locator('.row-actions').getByRole('button', { name: 'Cerrar', exact: true }).first()).toBeVisible();
    await expect(page.locator('.data-table thead th')).toHaveCount(6);
    await expect(page.locator('.data-table')).toContainText('CERRADO POR');
    await page.goto(ready.uiOrigin + '/contabilidad?tab=CIERRE');
    await expect(page.locator('app-accounting-close [role=tablist]')).toBeVisible();
    await expect(page.locator('app-accounting-close')).toContainText('Salud contable');
    await page.waitForLoadState('networkidle');
    expect(seen.filter(r => r.path.endsWith('/health'))).toEqual([expect.objectContaining({ status: 200 })]);
    expect(seen.filter(r => r.status >= 400)).toEqual([]);
});

test('un rol sin resumen entra a su primer módulo; sin ningún permiso, a su perfil', async ({ page }) => {
    const tenantId = ready.accounts.tablet.tenantId;
    const session = await login(page, 'tablet');
    const change = async (permissions: string[]) => {
        const sql = new pg.Client({ connectionString: db.toString() });
        await sql.connect();
        try {
            await sql.query('BEGIN');
            await sql.query("SELECT set_config('app.tenant_id',$1,true)", [tenantId]);
            const role = await sql.query("INSERT INTO roles (tenant_id, code, name, permissions, is_system, is_owner) VALUES ($1,$2,$2,$3::text[],false,false) RETURNING id", [tenantId, `ENTRADA_${permissions.length}`, permissions]);
            await sql.query("UPDATE memberships SET role='CUSTOM', role_id=$3 WHERE tenant_id=$1 AND user_id=$2", [tenantId, session.user.id, role.rows[0].id]);
            await sql.query('DELETE FROM membership_roles WHERE tenant_id=$1 AND membership_id IN (SELECT id FROM memberships WHERE tenant_id=$1 AND user_id=$2)', [tenantId, session.user.id]);
            await sql.query('COMMIT');
        }
        finally { await sql.end(); }
    };
    await change(['accounting.view']);
    await page.goto(ready.uiOrigin + '/');
    await page.waitForURL(/\/contabilidad/);
    await expect(page.locator('main h1').first()).toBeVisible();
    await page.goto(ready.uiOrigin + '/inicio');
    await page.waitForURL(/\/contabilidad/);
    await page.goto(ready.uiOrigin + '/usuarios');
    await page.waitForURL(/\/contabilidad/);
    await change([]);
    await page.goto(ready.uiOrigin + '/inicio');
    await page.waitForURL(/\/perfil/);
    await expect(page.locator('main h1').first()).toBeVisible();
});
