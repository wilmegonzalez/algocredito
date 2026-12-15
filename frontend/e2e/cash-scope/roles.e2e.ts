import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
const work = process.env['ONBOARDING_E2E_WORK'];
if (!work?.startsWith('/tmp/algocredito-onboarding-e2e.'))
    throw Error('Disposable fixture required.');
const ready = JSON.parse(readFileSync(resolve(work, 'ready.json'), 'utf8')) as { uiOrigin: string; accounts: Record<string, { username: string; password: string; tenantId: string }> };
const db = new URL(process.env['APP_E2E_DISPOSABLE_DATABASE_URL'] ?? '');
if (db.hostname !== '127.0.0.1' || db.pathname !== '/onboarding_e2e_test')
    throw Error('Disposable loopback DB required.');

async function withDb<T>(tenantId: string, work: (sql: pg.Client) => Promise<T>): Promise<T> {
    const sql = new pg.Client({ connectionString: db.toString() });
    await sql.connect();
    try {
        await sql.query('BEGIN');
        await sql.query("SELECT set_config('app.tenant_id',$1,true)", [tenantId]);
        const result = await work(sql);
        await sql.query('COMMIT');
        return result;
    }
    finally { await sql.end(); }
}
async function login(page: Page, actor: string) {
    await page.goto(ready.uiOrigin + '/acceso');
    await page.getByLabel(/Correo electrónico o usuario/i).fill(ready.accounts[actor].username);
    await page.locator('input[name=password]').fill(ready.accounts[actor].password);
    const response = page.waitForResponse(r => r.url().endsWith('/api/auth/login') && r.request().method() === 'POST');
    await page.getByRole('button', { name: /Iniciar sesión/i }).click();
    const session = await (await response).json() as { user: { id: string } };
    await page.waitForURL(/\/inicio/);
    return session.user.id;
}

async function fixtureUser(actor: 'desktop' | 'tablet') {
    const account = ready.accounts[actor];
    return withDb(account.tenantId, async sql => {
        const result = await sql.query('SELECT id FROM users WHERE username=$1', [account.username]);
        expect(result.rowCount).toBe(1);
        return result.rows[0].id as string;
    });
}
/** El rol real del sistema, con sus permisos reales. */
async function becomeRole(tenantId: string, userId: string, code: 'CASHIER' | 'COLLECTOR') {
    await withDb(tenantId, async (sql) => {
        const role = await sql.query('SELECT id FROM roles WHERE tenant_id=$1 AND code=$2', [tenantId, code]);
        expect(role.rowCount).toBe(1);
        const membership = await sql.query('UPDATE memberships SET role=$3, role_id=$4 WHERE tenant_id=$1 AND user_id=$2 RETURNING id',
            [tenantId, userId, code === 'COLLECTOR' ? 'COLLECTOR' : 'CUSTOM', role.rows[0].id]);
        await sql.query('DELETE FROM membership_roles WHERE tenant_id=$1 AND membership_id=$2', [tenantId, membership.rows[0].id]);
        await sql.query(`INSERT INTO membership_roles(tenant_id,membership_id,user_id,role_id)
            VALUES($1,$2,$3,$4)`, [tenantId, membership.rows[0].id, userId, role.rows[0].id]);
        if (code === 'CASHIER') {
            await sql.query(`INSERT INTO operational_function_assignments
                (tenant_id,user_id,function_code,branch_id,effective_from,reason,assigned_by)
                SELECT $1,$2,'CASHIER',id,(CURRENT_TIMESTAMP AT TIME ZONE timezone)::date,
                    'Nombramiento sintético de Caja',$2 FROM branches WHERE tenant_id=$1 AND is_main`, [tenantId, userId]);
        }
    });
}
async function seedLoan(tenantId: string, ownerId: string, label: string, assignedTo: string | null) {
    return withDb(tenantId, async (sql) => {
        const clientId = randomUUID(); const loanId = randomUUID(); const number = `E2E-${label}-${loanId.slice(0, 6)}`;
        const policy = randomUUID();
        await sql.query(`INSERT INTO tenant_policy_versions (id,tenant_id,version,config,config_hash,change_reason)
            SELECT $1,$2,coalesce(max(version),0)+1,'{}'::jsonb,$3,'Prueba de cartera' FROM tenant_policy_versions WHERE tenant_id=$2`, [policy, tenantId, randomUUID().replaceAll('-', '').padEnd(64, '0')]);
        const scope = { policy, branch: (await sql.query('SELECT id FROM branches WHERE tenant_id=$1 AND is_main LIMIT 1', [tenantId])).rows[0].id };
        await sql.query(`INSERT INTO clients (id,tenant_id,first_name,last_name,phone,created_by,reviewed_by,reviewed_at,approval_status,status,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id,assigned_to)
            VALUES ($1,$2,$3,'Cartera','8095550100',$4,$4,now(),'APPROVED','ACTIVE',$5,'{}',$6,$6,$7)`, [clientId, tenantId, `Cliente${label}`, ownerId, scope.policy, scope.branch, assignedTo]);
        await sql.query(`INSERT INTO loans (id,tenant_id,client_id,loan_number,currency,principal,annual_interest_rate,installment_count,frequency,planned_first_payment_date,total_interest,total_payable,status,created_by,assigned_to,approved_at,approved_by,charges,policy_version_id,policy_snapshot,product_snapshot,origin_branch_id,servicing_branch_id)
            VALUES ($1,$2,$3,$4,'DOP',1000,24,4,'MONTHLY',CURRENT_DATE + 30,0,1000,'ACTIVE',$5,$6,now(),$5,'[]'::jsonb,$7,'{}','{}',$8,$8)`, [loanId, tenantId, clientId, number, ownerId, assignedTo, scope.policy, scope.branch]);
        return { clientId, loanId, number, label: `Cliente${label}` };
    });
}
function failures(page: Page) {
    const seen: string[] = [];
    page.on('response', (r) => { if (r.status() >= 500) seen.push(`${r.status()} ${new URL(r.url()).pathname}`); });
    return seen;
}

test('cajero: atiende clientes y préstamos de cualquier cartera, sin ver Cuentas', async ({ page }) => {
    const tenantId = ready.accounts.desktop.tenantId;
    const userId = await fixtureUser('desktop');
    const noOwner = await seedLoan(tenantId, userId, 'SinGestor', null);
    await becomeRole(tenantId, userId, 'CASHIER');
    expect(await login(page, 'desktop')).toBe(userId);
    const broken = failures(page);
    await page.goto(ready.uiOrigin + '/prestamos');
    await expect(page.locator('main')).toContainText(noOwner.number);
    await page.goto(`${ready.uiOrigin}/prestamos/${noOwner.loanId}`);
    await expect(page.locator('main')).toContainText(noOwner.number);
    await page.goto(ready.uiOrigin + '/clientes');
    await expect(page.locator('main')).toContainText(noOwner.label);
    await page.goto(ready.uiOrigin + '/pagos');
    await expect(page.locator('main h1').first()).toBeVisible();
    const nav = page.getByRole('navigation').first();
    await expect(nav.getByRole('link', { name: 'Cuentas de clientes', exact: true })).toHaveCount(0);
    expect(broken).toEqual([]);
});

test('cobrador: solo ve su cartera; al asignarle el préstamo aparece, y al quitárselo desaparece', async ({ page }) => {
    const tenantId = ready.accounts.tablet.tenantId;
    const userId = await fixtureUser('tablet');
    const loan = await seedLoan(tenantId, userId, 'Ajeno', null);
    await becomeRole(tenantId, userId, 'COLLECTOR');
    expect(await login(page, 'tablet')).toBe(userId);
    const broken = failures(page);
    await page.goto(ready.uiOrigin + '/prestamos');
    await expect(page.locator('main h1').first()).toBeVisible();
    await page.waitForLoadState('networkidle');
    await expect(page.locator('main')).not.toContainText(loan.number);
    await page.goto(`${ready.uiOrigin}/prestamos/${loan.loanId}`);
    await page.waitForLoadState('networkidle');
    await expect(page.locator('main')).not.toContainText(loan.number);
    await page.goto(ready.uiOrigin + '/clientes');
    await page.waitForLoadState('networkidle');
    await expect(page.locator('main')).not.toContainText(loan.label);
    await withDb(tenantId, async (sql) => {
        await sql.query("INSERT INTO business_officer_assignments (tenant_id,officer_user_id,status,reason,assigned_by) VALUES ($1,$2,'ACTIVE','Prueba de cartera',$2) ON CONFLICT DO NOTHING", [tenantId, userId]);
        await sql.query('UPDATE clients SET assigned_to=$3 WHERE tenant_id=$1 AND id=$2', [tenantId, loan.clientId, userId]);
        await sql.query('UPDATE loans SET assigned_to=$3 WHERE tenant_id=$1 AND id=$2', [tenantId, loan.loanId, userId]);
    });
    await page.goto(ready.uiOrigin + '/prestamos');
    await expect(page.locator('main')).toContainText(loan.number);
    await page.goto(ready.uiOrigin + '/pagos');
    await expect(page.locator('main h1').first()).toBeVisible();
    await withDb(tenantId, async (sql) => {
        await sql.query('UPDATE clients SET assigned_to=NULL WHERE tenant_id=$1 AND id=$2', [tenantId, loan.clientId]);
        await sql.query('UPDATE loans SET assigned_to=NULL WHERE tenant_id=$1 AND id=$2', [tenantId, loan.loanId]);
    });
    await page.goto(ready.uiOrigin + '/prestamos');
    await page.waitForLoadState('networkidle');
    await expect(page.locator('main')).not.toContainText(loan.number);
    expect(broken).toEqual([]);
});
