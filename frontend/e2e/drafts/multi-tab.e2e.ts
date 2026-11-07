import { openSidebarLink } from '../navigation';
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
const BLOCKED = 'La sesión de trabajo';

async function login(page: Page, actor: string) {
    await page.goto(ready.uiOrigin + '/acceso');
    await page.getByLabel(/Correo electrónico o usuario/i).fill(ready.accounts[actor].username);
    await page.locator('input[name=password]').fill(ready.accounts[actor].password);
    const response = page.waitForResponse(r => r.url().endsWith('/api/auth/login') && r.request().method() === 'POST');
    await page.getByRole('button', { name: /Entrar a mi cuenta/i }).click();
    const session = await (await response).json() as { currentSessionId: string };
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
        await nav.getByRole('link', { name: 'Clientes', exact: true }).click();
    }
    await expect(page.locator('main h1')).toContainText('Clientes');
}
const form = (page: Page) => page.getByRole('dialog', { name: 'Nuevo cliente', exact: true });
async function open(page: Page) { await page.getByRole('button', { name: /Nuevo cliente/ }).first().click(); await expect(form(page)).toBeVisible(); }
async function fill(page: Page, name: string) { await form(page).locator('input[name=firstName]').fill(name); await form(page).locator('input[name=lastName]').fill('Privado'); await page.waitForTimeout(650); }
async function closeDraft(page: Page) {
    await form(page).getByRole('button', { name: 'Cerrar', exact: true }).click();
    const confirm = page.getByRole('alertdialog');
    await expect.poll(async () => await confirm.count() || !(await form(page).count())).toBeTruthy();
    if (await confirm.count()) await confirm.getByRole('button', { name: 'Salir sin guardar', exact: true }).click();
    await expect(form(page)).toHaveCount(0);
}
async function logout(page: Page) {
    await page.getByRole('button', { name: 'Abrir menú de cuenta y empresa', exact: true }).click();
    await page.locator('.logout-option').click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Cerrar sesión', exact: true }).click();
    await page.waitForURL(/\/acceso/);
}
async function assertDiskClean(page: Page, needle: string) {
    const found = await page.evaluate(n => [localStorage, sessionStorage].some(s => Object.keys(s).some(k => `${k}${s.getItem(k)}`.includes(n))), needle);
    expect(found).toBe(false);
}

test('abrir otra pestaña no encadena renovaciones y conserva el trabajo de la misma sesión', async ({ page, context }) => {
    const refreshes: number[] = [];
    context.on('response', r => { if (new URL(r.url()).pathname === '/api/auth/refresh') refreshes.push(r.status()); });
    await login(page, 'desktop');
    await clients(page);
    await open(page);
    await fill(page, 'RenovaciónR03');
    await closeDraft(page);
    const peer = await context.newPage();
    await peer.goto(ready.uiOrigin + '/clientes');
    await expect(peer.locator('main h1')).toContainText('Clientes');
    // Ambas pestañas siguen pidiendo datos después de que la renovación rotó el nonce.
    await page.bringToFront();
    await openSidebarLink(page, /^Usuarios$/);
    await expect(page.locator('main')).not.toContainText(BLOCKED);
    await page.waitForTimeout(1500);
    expect(refreshes).toEqual([200]);
    await clients(page);
    await open(page);
    await expect(form(page).locator('input[name=firstName]')).toHaveValue('RenovaciónR03');
    await closeDraft(page);
    await peer.bringToFront();
    await open(peer);
    await expect(form(peer).locator('input[name=firstName]')).toHaveValue('');
    await closeDraft(peer);
    await peer.close();
});

test('una respuesta tardía tras cerrar sesión en otra pestaña no restaura datos', async ({ page, context }) => {
    await login(page, 'desktop');
    const peer = await context.newPage();
    await peer.goto(ready.uiOrigin + '/inicio');
    await expect(peer.locator('main h1')).toBeVisible();
    let release: () => void = () => undefined;
    const released = new Promise<void>(done => { release = done; });
    let held = false;
    await peer.route('**/api/clients?*', async route => {
        held = true;
        await released;
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: [{ id: '00000000-0000-4000-8000-000000000001', fullName: 'TardíaR03', firstName: 'TardíaR03', lastName: 'Privado' }], total: 1, page: 1, limit: 25 }) });
    });
    await peer.getByRole('navigation').first().getByRole('button', { name: /^CLIENTES Y CUENTAS/ }).click();
    await peer.getByRole('navigation').first().getByRole('link', { name: 'Clientes', exact: true }).click();
    await expect.poll(() => held).toBe(true);
    await page.bringToFront();
    await logout(page);
    await expect(peer.locator('main')).toContainText(BLOCKED);
    release();
    await peer.waitForTimeout(500);
    await expect(peer.locator('main')).toContainText(BLOCKED);
    await expect(peer.locator('main')).not.toContainText('TardíaR03');
    await assertDiskClean(peer, 'TardíaR03');
    await peer.close();
});

test('otra identidad que entra en otra pestaña invalida el borrador abierto de la anterior', async ({ page, context }) => {
    await login(page, 'desktop');
    await clients(page);
    await open(page);
    await fill(page, 'IdentidadAnteriorR03');
    const peer = await context.newPage();
    await context.clearCookies();
    await login(peer, 'tablet');
    await expect(page.locator('main')).toContainText(BLOCKED);
    await expect(page.locator('input[name=firstName]')).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText('IdentidadAnteriorR03');
    await clients(peer);
    await open(peer);
    await expect(form(peer).locator('input[name=firstName]')).toHaveValue('');
    await closeDraft(peer);
    await page.bringToFront();
    await page.reload();
    await clients(page);
    await open(page);
    await expect(form(page).locator('input[name=firstName]')).toHaveValue('');
    await assertDiskClean(page, 'IdentidadAnteriorR03');
    await peer.close();
});

test('la expiración detectada en una pestaña invalida el borrador de la otra', async ({ page, context }) => {
    const session = await login(page, 'mobile');
    const peer = await context.newPage();
    await peer.goto(ready.uiOrigin + '/clientes');
    await expect(peer.locator('main h1')).toContainText('Clientes');
    await open(peer);
    await fill(peer, 'ExpiraOtraPestañaR03');
    const sql = new pg.Client({ connectionString: db.toString() });
    await sql.connect();
    try {
        const expired = await sql.query("UPDATE auth_sessions SET expires_at=now()+interval '100 milliseconds' WHERE id=$1", [session.currentSessionId]);
        expect(expired.rowCount).toBe(1);
    }
    finally { await sql.end(); }
    await page.waitForTimeout(250);
    await page.bringToFront();
    await openSidebarLink(page, /^Usuarios$/);
    await page.waitForURL(/\/acceso/);
    await expect(peer.locator('main')).toContainText(BLOCKED);
    await expect(peer.locator('input[name=firstName]')).toHaveCount(0);
    await assertDiskClean(peer, 'ExpiraOtraPestañaR03');
    await peer.close();
});
