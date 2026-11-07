import { openSidebarLink } from '../navigation';
import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';
const work = process.env['ONBOARDING_E2E_WORK'];
if (!work?.startsWith('/tmp/algocredito-onboarding-e2e.'))
    throw Error('Disposable fixture required.');
const ready = JSON.parse(readFileSync(resolve(work, 'ready.json'), 'utf8')) as {
    uiOrigin: string;
    accounts: Record<string, {
        username: string;
        password: string;
        tenantId: string;
    }>;
};
const db = new URL(process.env['APP_E2E_DISPOSABLE_DATABASE_URL'] ?? '');
if (db.hostname !== '127.0.0.1' || db.pathname !== '/onboarding_e2e_test')
    throw Error('Disposable loopback DB required.');
async function login(page: Page, actor = 'desktop') {
    await page.goto(ready.uiOrigin + '/acceso');
    await page.getByLabel(/Correo electrónico o usuario/i).fill(ready.accounts[actor].username);
    await page.locator('input[name=password]').fill(ready.accounts[actor].password);
    const response = page.waitForResponse(r => r.url().endsWith('/api/auth/login') && r.request().method() === 'POST');
    await page.getByRole('button', { name: /Entrar a mi cuenta/i }).click();
    const session = await (await response).json() as {
        currentSessionId: string;
        user: {
            id: string;
        };
    };
    await page.waitForURL(/\/inicio/);
    return session;
}
async function clients(page: Page) {
    if (!page.url().endsWith('/clientes')) {
        const nav = page.getByRole('navigation').first();
        const group = nav.getByRole('button', { name: /^CLIENTES Y CUENTAS/ });
        await expect(group).toBeVisible();
        if (await group.getAttribute('aria-expanded') === 'false')
            await group.click();
        await expect(group).toHaveAttribute('aria-expanded', 'true');
        await nav.getByRole('link', { name: 'Clientes', exact: true }).click();
    }
    await expect(page.locator('main h1')).toContainText('Clientes');
}
async function open(page: Page) { await page.getByRole('button', { name: /Nuevo cliente/ }).first().click(); await expect(page.getByRole('dialog', { name: 'Nuevo cliente', exact: true })).toBeVisible(); }
async function fill(page: Page, name: string) { const d = page.getByRole('dialog', { name: 'Nuevo cliente', exact: true }); await d.locator('input[name=firstName]').fill(name); await d.locator('input[name=lastName]').fill('Sintético'); await page.waitForTimeout(650); }
async function closeDraft(page: Page) { await page.getByRole('dialog', { name: 'Nuevo cliente', exact: true }).getByRole('button', { name: 'Cerrar', exact: true }).click(); const confirm = page.getByRole('alertdialog'); await expect.poll(async () => await confirm.count() || !(await page.getByRole('dialog', { name: 'Nuevo cliente', exact: true }).count())).toBeTruthy(); if (await confirm.count()) {
    await expect(confirm).toBeVisible();
    await confirm.getByRole('button', { name: 'Salir sin guardar', exact: true }).click();
} await expect(page.getByRole('dialog', { name: 'Nuevo cliente', exact: true })).toHaveCount(0); }
async function logoutPrompt(page: Page) { await page.getByRole('button', { name: 'Abrir menú de cuenta y empresa', exact: true }).click(); await page.locator('.logout-option').click(); await expect(page.getByRole('alertdialog')).toBeVisible(); }
async function assertDiskClean(page: Page, needle: string) { const found = await page.evaluate(needle => [localStorage, sessionStorage].some(s => Object.keys(s).some(k => (s.getItem(k) ?? '').includes(needle))), needle); expect(found).toBe(false); }
test('recuperación activa, logout cancelado/confirmado, pestaña montada y otro usuario', async ({ page, context }) => {
    await page.addInitScript(() => { localStorage.setItem('algocredito.theme', 'dark'); localStorage.setItem('another-application-setting', 'keep'); localStorage.setItem('algocredito.draft.client.legacy.user', 'legacy-personal-data'); });
    await login(page);
    expect(await page.evaluate(() => localStorage.getItem('algocredito.draft.client.legacy.user'))).toBeNull();
    await clients(page);
    await open(page);
    await fill(page, 'PrivadoR03');
    await closeDraft(page);
    await open(page);
    await expect(page.locator('input[name=firstName]')).toHaveValue('PrivadoR03');
    await closeDraft(page);
    await logoutPrompt(page);
    await page.getByRole('alertdialog').getByRole('button', { name: 'Seguir trabajando', exact: true }).click();
    await open(page);
    await expect(page.locator('input[name=firstName]')).toHaveValue('PrivadoR03');
    await closeDraft(page);
    await assertDiskClean(page, 'PrivadoR03');
    await page.waitForLoadState('networkidle');
    const peer = await context.newPage();
    await peer.goto(ready.uiOrigin + '/clientes');
    await expect(peer.locator('main h1')).toBeVisible();
    await clients(peer);
    await open(peer);
    await fill(peer, 'OtraPestañaR03');
    await peer.locator('input[name=lastName]').fill('Escritura pendiente');
    await logoutPrompt(page);
    await page.getByRole('alertdialog').getByRole('button', { name: 'Cerrar sesión', exact: true }).click();
    await page.waitForURL(/\/acceso/);
    await expect(peer.locator('input[name=firstName]')).toHaveCount(0);
    await expect(peer.locator('main')).toContainText('La sesión de trabajo');
    await page.waitForTimeout(750);
    await assertDiskClean(peer, 'OtraPestañaR03');
    await peer.close();
    await login(page, 'tablet');
    await clients(page);
    await open(page);
    await expect(page.locator('input[name=firstName]')).toHaveValue('');
    expect(await page.evaluate(() => localStorage.getItem('another-application-setting'))).toBe('keep');
    expect(await page.evaluate(() => localStorage.getItem('algocredito.theme'))).toBe('dark');
});
test('recargar no deja borrador sensible en disco aunque la cookie siga vigente', async ({ page }) => {
    await login(page);
    await clients(page);
    await open(page);
    await fill(page, 'SoloMemoriaR03');
    await closeDraft(page);
    await assertDiskClean(page, 'SoloMemoriaR03');
    await page.reload();
    await expect(page.locator('main h1')).toContainText('Clientes');
    await open(page);
    await expect(page.locator('input[name=firstName]')).toHaveValue('');
});
test('cambio real de empresa descarta los datos de la identidad anterior', async ({ page }) => {
    const session = await login(page);
    const sql = new pg.Client({ connectionString: db.toString() });
    await sql.connect();
    try {
        await sql.query('BEGIN');
        await sql.query("SELECT set_config('app.tenant_id',$1,true)", [ready.accounts.tablet.tenantId]);
        await sql.query("UPDATE memberships SET role='VIEWER',is_active=false,role_id=(SELECT id FROM roles WHERE tenant_id=$1 AND code='VIEWER') WHERE tenant_id=$1", [ready.accounts.tablet.tenantId]);
        const inserted = await sql.query(`INSERT INTO memberships(tenant_id,user_id,role,role_id) SELECT $1,$2,'OWNER',id FROM roles WHERE tenant_id=$1 AND code='OWNER' LIMIT 1`, [ready.accounts.tablet.tenantId, session.user.id]);
        expect(inserted.rowCount).toBe(1);
        await sql.query('COMMIT');
    }
    finally {
        await sql.end();
    }
    // Reload only to refresh the existing institution picker, before creating work.
    await page.reload();
    await clients(page);
    await open(page);
    await fill(page, 'InstituciónAnteriorR03');
    await closeDraft(page);
    await page.getByRole('button', { name: 'Abrir menú de cuenta y empresa', exact: true }).click();
    const switched = page.waitForResponse(r => r.url().endsWith('/api/auth/switch-organization'));
    await page.locator('.organization-option:not([disabled])').first().click();
    expect((await switched).status()).toBe(200);
    await page.waitForURL(/\/inicio/);
    await clients(page);
    await open(page);
    await expect(page.locator('input[name=firstName]')).toHaveValue('');
    await assertDiskClean(page, 'InstituciónAnteriorR03');
});
test('expiración real del servidor invalida borradores y la reautenticación empieza vacía', async ({ page }) => {
    const session = await login(page, 'mobile');
    await clients(page);
    await open(page);
    await fill(page, 'ExpiraR03');
    await closeDraft(page);
    const sql = new pg.Client({ connectionString: db.toString() });
    await sql.connect();
    try {
        const expired = await sql.query('UPDATE auth_sessions SET expires_at=now()+interval \'100 milliseconds\' WHERE id=$1', [session.currentSessionId]);
        expect(expired.rowCount).toBe(1);
    }
    finally {
        await sql.end();
    }
    await page.waitForTimeout(250);
    await openSidebarLink(page, /^Usuarios$/);
    await page.waitForURL(/\/acceso/);
    await login(page, 'mobile');
    await clients(page);
    await open(page);
    await expect(page.locator('input[name=firstName]')).toHaveValue('');
    await assertDiskClean(page, 'ExpiraR03');
});
