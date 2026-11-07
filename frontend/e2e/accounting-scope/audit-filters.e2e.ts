import { test, expect, type Page, type Response } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import pg from 'pg';

/**
 * Filtros de la bitácora en un navegador real: entidades con guion y acciones con dígitos
 * funcionan, y no abren los cierres (C-12) a un usuario limitado ni a otra empresa.
 * Los eventos se siembran: cierres reales por API en postgres-accounting-closing-privacy.
 */
const work = process.env['ONBOARDING_E2E_WORK'];
if (!work?.startsWith('/tmp/algocredito-onboarding-e2e.'))
    throw Error('Disposable fixture required.');
const ready = JSON.parse(readFileSync(resolve(work, 'ready.json'), 'utf8')) as { uiOrigin: string; accounts: Record<string, { username: string; password: string; tenantId: string }> };
const db = new URL(process.env['APP_E2E_DISPOSABLE_DATABASE_URL'] ?? '');
if (db.hostname !== '127.0.0.1' || db.pathname !== '/onboarding_e2e_test')
    throw Error('Disposable loopback DB required.');

const MARKS = { closeA: 'ZZCIERREA motivo', ir2A: 'ZZIRA linea', closeB: 'ZZCIERREB motivo', ir2B: 'ZZIRB linea', actorB: 'ZZACTORB', fiscalB: 'ZZFISCALB' };

async function sql<T>(tenantId: string, work: (client: pg.Client) => Promise<T>): Promise<T> {
    const client = new pg.Client({ connectionString: db.toString() });
    await client.connect();
    try {
        await client.query('BEGIN');
        await client.query("SELECT set_config('app.tenant_id',$1,true)", [tenantId]);
        const out = await work(client);
        await client.query('COMMIT');
        return out;
    }
    finally { await client.end(); }
}
/** Actores distintos: quien solo cerró no debe aparecer; el evento fiscal sí lo ve el auditor. */
async function seedEvents(tenantId: string, closerId: string, fiscalActorId: string, closeReason: string, ir2Mark: string) {
    await sql(tenantId, async (client) => {
        const insert = 'INSERT INTO audit_logs (tenant_id, user_id, action, entity_type, entity_id, metadata) VALUES ($1,$2,$3,$4,$5,$6::jsonb)';
        await client.query(insert, [tenantId, closerId, 'ACCOUNTING_PERIOD_CLOSED', 'accounting-period', randomUUID(), JSON.stringify({ reason: closeReason })]);
        await client.query(insert, [tenantId, fiscalActorId, 'FISCAL_IR2_LINE_CREATED', 'fiscal-ir2-line', randomUUID(), JSON.stringify({ code: ir2Mark })]);
    });
}
/** La base exige que el actor de un evento sea miembro de la empresa. */
async function seedMember(tenantId: string, name: string) {
    return sql(tenantId, async (client) => {
        const id = randomUUID();
        const role = await client.query('SELECT id FROM roles WHERE tenant_id=$1 AND NOT is_owner LIMIT 1', [tenantId]);
        await client.query("INSERT INTO users (id, name, username, email, password_hash) VALUES ($1,$2,$3,$4,'integration-test')", [id, name, `zz-${id.slice(0, 8)}`, `zz-${id.slice(0, 8)}@example.test`]);
        await client.query("INSERT INTO memberships (tenant_id, user_id, role, role_id) VALUES ($1,$2,'CUSTOM',$3)", [tenantId, id, role.rows[0].id]);
        return id;
    });
}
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
const isAudit = (r: Response) => new URL(r.url()).pathname.endsWith('/api/audit-logs');
/** Guarda cada respuesta de la bitácora al llegar: Chromium descarta el cuerpo al navegar. */
function collectBodies(page: Page) {
    const bodies: string[] = [];
    page.on('response', (r) => { if (isAudit(r)) void r.text().then((text) => bodies.push(text), () => undefined); });
    return bodies;
}
/** Aplica los filtros de la pantalla y devuelve la respuesta que llevó ese filtro. */
async function apply(page: Page, name: 'entityType' | 'action', value: string) {
    const response = page.waitForResponse(r => isAudit(r) && r.url().includes(`${name}=${value}`))
        .then(async r => ({ status: r.status(), json: await r.json() as { items: Array<{ entityType: string; action: string; metadata: Record<string, unknown> }> } }));
    await page.locator('form').getByRole('button', { name: 'Aplicar filtros' }).click();
    return response;
}
const section = (page: Page, label: string) => page.getByRole('navigation', { name: 'Tipo de auditoría' }).getByRole('button', { name: new RegExp(label) });
const option = (page: Page, name: string, value: string) => page.locator(`select[name=${name}] option[value="${value}"]`);

test('con acceso a todas: filtra por accounting-period y FISCAL_IR2 sin ver otra empresa', async ({ page }) => {
    const bodies = collectBodies(page);
    const session = await login(page, 'desktop');
    await seedEvents(ready.accounts.desktop.tenantId, session.user.id, session.user.id, MARKS.closeA, MARKS.ir2A);
    // Otra empresa con sus propios eventos: no deben llegar.
    const foreign = ready.accounts.mobile.tenantId;
    await seedEvents(foreign, await seedMember(foreign, MARKS.actorB), await seedMember(foreign, MARKS.fiscalB), MARKS.closeB, MARKS.ir2B);
    await page.goto(ready.uiOrigin + '/auditoria');
    await expect(option(page, 'entityType', 'accounting-period')).toBeAttached();
    await page.locator('select[name=entityType]').selectOption('accounting-period');
    const byEntity = await apply(page, 'entityType', 'accounting-period');
    expect(byEntity.status).toBe(200);
    expect(byEntity.json.items.length).toBeGreaterThan(0);
    expect(byEntity.json.items.every(item => item.entityType === 'accounting-period')).toBe(true);
    expect(byEntity.json.items.some(item => item.metadata.reason === MARKS.closeA)).toBe(true);
    await expect(page.locator('.load-error')).toHaveCount(0);
    await expect(page.locator('.audit-surface tbody tr').first()).toBeVisible();

    await section(page, 'Administración').click();
    await expect(option(page, 'action', 'FISCAL_IR2_LINE_CREATED')).toBeAttached();
    await page.locator('select[name=action]').selectOption('FISCAL_IR2_LINE_CREATED');
    const byAction = await apply(page, 'action', 'FISCAL_IR2_LINE_CREATED');
    expect(byAction.status).toBe(200);
    expect(byAction.json.items.map(item => item.action)).toEqual(['FISCAL_IR2_LINE_CREATED']);
    await expect(page.locator('.load-error')).toHaveCount(0);
    await expect(page.locator('.audit-surface tbody tr').first()).toBeVisible();

    expect(bodies.length).toBeGreaterThan(0);
    for (const body of bodies) for (const mark of [MARKS.closeB, MARKS.ir2B, MARKS.actorB, MARKS.fiscalB]) expect(body).not.toContain(mark);
});

test('con acceso limitado: los cierres no aparecen ni forzando el filtro, y el resto sigue filtrando', async ({ page }) => {
    const tenantId = ready.accounts.mobile.tenantId;
    const session = await login(page, 'mobile');
    await sql(tenantId, async (client) => {
        const main = await client.query('SELECT id FROM branches WHERE tenant_id=$1 AND is_main LIMIT 1', [tenantId]);
        const role = await client.query("INSERT INTO roles (tenant_id, code, name, permissions, is_system, is_owner) VALUES ($1,'AUDITOR_C12','Auditor de sucursal',ARRAY['dashboard.view','accounting.view','audit.view']::text[],false,false) RETURNING id", [tenantId]);
        await client.query('INSERT INTO user_branch_assignments (tenant_id,user_id,branch_id,is_primary,assigned_by) VALUES ($1,$2,$3,true,$2) ON CONFLICT DO NOTHING', [tenantId, session.user.id, main.rows[0].id]);
        await client.query("UPDATE memberships SET role='CUSTOM', role_id=$3 WHERE tenant_id=$1 AND user_id=$2", [tenantId, session.user.id, role.rows[0].id]);
        await client.query('DELETE FROM membership_roles WHERE tenant_id=$1 AND membership_id IN (SELECT id FROM memberships WHERE tenant_id=$1 AND user_id=$2)', [tenantId, session.user.id]);
    });
    await seedEvents(tenantId, await seedMember(tenantId, MARKS.actorB), session.user.id, MARKS.closeB, MARKS.ir2B);
    const bodies = collectBodies(page);
    await page.goto(ready.uiOrigin + '/auditoria');
    await expect(page.getByRole('heading', { name: 'Registro de actividad' })).toBeVisible();
    await expect(section(page, 'Auditoría interna')).toBeVisible();
    await expect(page.locator('select[name=entityType]')).toBeAttached();
    await expect(option(page, 'entityType', 'accounting-period')).toHaveCount(0);
    await expect(option(page, 'action', 'ACCOUNTING_PERIOD_CLOSED')).toHaveCount(0);

    // Forzando el filtro: la opción oculta se añade al formulario y la aplicación firma la petición normal.
    for (const [name, value] of [['entityType', 'accounting-period'], ['action', 'ACCOUNTING_PERIOD_CLOSED']] as const) {
        const select = page.locator(`select[name=${name}]`);
        await select.evaluate((element, text) => {
            const added = document.createElement('option');
            added.value = text;
            added.text = text;
            element.appendChild(added);
        }, value);
        await select.selectOption(value);
        const forced = await apply(page, name, value);
        expect(forced.status).toBe(200);
        expect(forced.json.items).toEqual([]);
        await select.selectOption('');
    }

    await section(page, 'Administración').click();
    await expect(option(page, 'action', 'FISCAL_IR2_LINE_CREATED')).toBeAttached();
    await page.locator('select[name=action]').selectOption('FISCAL_IR2_LINE_CREATED');
    const byAction = await apply(page, 'action', 'FISCAL_IR2_LINE_CREATED');
    expect(byAction.status).toBe(200);
    expect(byAction.json.items.length).toBeGreaterThan(0);
    expect(byAction.json.items.every(item => item.action === 'FISCAL_IR2_LINE_CREATED')).toBe(true);
    expect(byAction.json.items.some(item => item.metadata.code === MARKS.ir2B)).toBe(true);
    await expect(page.locator('.audit-surface tbody tr').first()).toBeVisible();

    expect(bodies.length).toBeGreaterThan(2);
    for (const body of bodies) for (const mark of [MARKS.closeB, MARKS.actorB, MARKS.closeA, MARKS.ir2A]) expect(body).not.toContain(mark);
    await expect(page.locator('main')).not.toContainText(MARKS.closeB);
});
