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
const form = (page: Page) => page.getByRole('dialog', { name: 'Nuevo cliente', exact: true });

// Configuración propia (playwright.drafts-company.config.ts): su servidor, sus cuotas de autenticación y su empresa adicional.
test('cambiar de empresa invalida el formulario abierto en otra pestaña; al recargar empieza vacío', async ({ page, context }) => {
    await page.goto(ready.uiOrigin + '/acceso');
    await page.getByLabel(/Correo electrónico o usuario/i).fill(ready.accounts.mobile.username);
    await page.locator('input[name=password]').fill(ready.accounts.mobile.password);
    const response = page.waitForResponse(r => r.url().endsWith('/api/auth/login') && r.request().method() === 'POST');
    await page.getByRole('button', { name: /Entrar a mi cuenta/i }).click();
    const session = await (await response).json() as { user: { id: string } };
    await page.waitForURL(/\/inicio/);
    const sql = new pg.Client({ connectionString: db.toString() });
    await sql.connect();
    try {
        await sql.query('BEGIN');
        await sql.query("SELECT set_config('app.tenant_id',$1,true)", [ready.accounts.desktop.tenantId]);
        await sql.query("UPDATE memberships SET role='VIEWER',is_active=false,role_id=(SELECT id FROM roles WHERE tenant_id=$1 AND code='VIEWER') WHERE tenant_id=$1", [ready.accounts.desktop.tenantId]);
        const inserted = await sql.query("INSERT INTO memberships(tenant_id,user_id,role,role_id) SELECT $1,$2,'OWNER',id FROM roles WHERE tenant_id=$1 AND code='OWNER' LIMIT 1", [ready.accounts.desktop.tenantId, session.user.id]);
        expect(inserted.rowCount).toBe(1);
        await sql.query('COMMIT');
    }
    finally { await sql.end(); }
    await page.reload();
    await expect(page.locator('main h1')).toBeVisible();

    const peer = await context.newPage();
    await peer.goto(ready.uiOrigin + '/clientes');
    await expect(peer.locator('main h1')).toContainText('Clientes');
    await peer.getByRole('button', { name: /Nuevo cliente/ }).first().click();
    await form(peer).locator('input[name=firstName]').fill('EmpresaAnteriorR03');
    await form(peer).locator('input[name=lastName]').fill('Privado');
    await peer.waitForTimeout(650);

    await page.bringToFront();
    await page.getByRole('button', { name: 'Abrir menú de cuenta y empresa', exact: true }).click();
    const switched = page.waitForResponse(r => r.url().endsWith('/api/auth/switch-organization'));
    await page.locator('.organization-option:not([disabled])').first().click();
    expect((await switched).status()).toBe(200);
    await page.waitForURL(/\/inicio/);
    await expect(page.getByRole('navigation').first()).toBeVisible();
    await expect(page.locator('main')).not.toContainText('La sesión de trabajo');

    await expect(peer.locator('main')).toContainText('La sesión de trabajo');
    await expect(peer.locator('input[name=firstName]')).toHaveCount(0);
    await expect(peer.locator('body')).not.toContainText('EmpresaAnteriorR03');
    await peer.bringToFront();
    await peer.reload();
    await expect(peer.getByRole('navigation').first()).toBeVisible();
    await peer.goto(ready.uiOrigin + '/clientes');
    await peer.getByRole('button', { name: /Nuevo cliente/ }).first().click();
    await expect(form(peer).locator('input[name=firstName]')).toHaveValue('');
    const onDisk = await peer.evaluate(n => [localStorage, sessionStorage].some(s => Object.keys(s).some(k => `${k}${s.getItem(k)}`.includes(n))), 'EmpresaAnteriorR03');
    expect(onDisk).toBe(false);
});
