import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import pg from 'pg';

/**
 * AlgoCrédito Admin E2E: navegador real contra el API real y PostgreSQL
 * desechable (admin-panel-local.test.sh con ADMIN_UI_E2E=1). Sin mocks.
 */
interface Fixture { password: string; tenantId: string; userId: string; projects: Record<string, Record<'super' | 'support' | 'security', { email: string; secret: string }>> }
const fixture: Fixture = JSON.parse(readFileSync(process.env.ADMIN_E2E_FIXTURE ?? '', 'utf8'));
const usedSteps = new Map<string, number>();

function decodeBase32(value: string): Buffer {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0; let acc = 0; const out: number[] = [];
  for (const char of value) { acc = (acc << 5) | alphabet.indexOf(char); bits += 5; if (bits >= 8) { out.push((acc >>> (bits - 8)) & 255); bits -= 8; } }
  return Buffer.from(out);
}
function totp(secret: string, step: number): string {
  const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac('sha1', decodeBase32(secret)).update(counter).digest();
  const offset = digest[digest.length - 1]! & 15;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}
/** Un paso TOTP nuevo por uso (el servidor rechaza la repetición). */
async function nextCode(account: { email: string; secret: string }): Promise<string> {
  for (;;) {
    const step = Math.floor(Date.now() / 30_000);
    const next = Math.max(step, (usedSteps.get(account.email) ?? step - 1) + 1);
    if (next <= step + 1) { usedSteps.set(account.email, next); return totp(account.secret, next); }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}
function accounts(info: TestInfo) { return fixture.projects[info.project.name]!; }

async function login(page: Page, account: { email: string; secret: string }) {
  await page.goto('/login');
  const form = page.locator('main');
  await form.getByLabel('Correo').fill(account.email);
  await form.getByLabel('Contraseña').fill(fixture.password);
  await form.getByRole('button', { name: 'Continuar' }).click();
  await form.getByLabel('Código MFA').fill(await nextCode(account));
  await form.getByRole('button', { name: 'Ingresar' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Dashboard', exact: true })).toBeVisible();
}

async function noHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, 'sin desbordamiento horizontal de la página').toBeLessThanOrEqual(1);
}

async function openNav(page: Page, label: string) {
  const menu = page.getByRole('button', { name: 'Menú' });
  if (await menu.isVisible()) await menu.click();
  await page.getByRole('navigation', { name: 'Navegación del panel' }).getByRole('link', { name: label, exact: true }).click();
}

test('superadministrador: login con MFA, módulos reales, temas y responsive', async ({ page }, info) => {
  await page.goto('/login');
  await page.locator('main').getByLabel('Correo').fill(accounts(info).super.email);
  await page.locator('main').getByLabel('Contraseña').fill('Contraseña-Incorrecta-1!');
  await page.locator('main').getByRole('button', { name: 'Continuar' }).click();
  await expect(page.getByRole('alert')).toContainText('Credenciales inválidas');
  await login(page, accounts(info).super);
  await expect(page.locator('main').getByText('Empresas', { exact: true }).first()).toBeVisible();
  await noHorizontalOverflow(page);
  const modules: Array<[string, string]> = [['Empresas', 'Empresas'], ['Usuarios', 'Usuarios'], ['Trials', 'Trials'],
    ['Suscripciones', 'Suscripciones y planes'], ['Solicitudes', 'Solicitudes administrativas'], ['Instituciones representadas', 'Instituciones representadas'],
    ['Seguridad', 'Seguridad'], ['Auditoría', 'Auditoría'], ['Estado de plataforma', 'Estado de plataforma'], ['Configuración', 'Configuración']];
  for (const [link, heading] of modules) {
    await openNav(page, link);
    await expect(page.getByRole('heading', { level: 1, name: heading, exact: true })).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
    await noHorizontalOverflow(page);
  }
  await openNav(page, 'Empresas');
  await page.getByRole('link', { name: 'Empresa E2E Admin' }).click();
  await expect(page.getByText('No la gestiona el panel')).toBeVisible();
  // Ciclo explícito: sistema → claro → oscuro.
  for (const theme of ['claro', 'oscuro']) {
    await page.getByRole('button', { name: /^Tema:/ }).click();
    await expect(page.getByRole('button', { name: `Tema: ${theme}` })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme === 'claro' ? 'light' : 'dark');
    await noHorizontalOverflow(page);
    await page.screenshot({ path: info.outputPath(`tenant-${theme}.png`), fullPage: true });
  }
  await page.getByRole('button', { name: 'Cerrar sesión' }).click();
  await expect(page.getByRole('heading', { name: 'AlgoCrédito Admin' })).toBeVisible();
});

test.describe.configure({ timeout: 180_000 });
test('reset MFA con segregación: soporte solicita, seguridad verifica identidad, aprueba y ejecuta con reautenticación', async ({ browser }, info) => {
  const supportPage = await (await browser.newContext()).newPage();
  console.log(`[e2e] ${info.project.name}: soporte inicia sesión`);
  await login(supportPage, accounts(info).support);
  await expect(supportPage.getByRole('link', { name: 'Seguridad', exact: true })).toHaveCount(0);
  await supportPage.goto(`/usuarios/${fixture.userId}`);
  await expect(supportPage.getByRole('heading', { level: 1, name: 'Usuaria E2E', exact: true })).toBeVisible();
  if(process.env.ADMIN_E2E_DISABLED_MAIL==='1'){
    await expect(supportPage.getByRole('button',{name:'Enviar recuperación de contraseña'})).toHaveCount(0);
    await expect(supportPage.getByRole('status')).toContainText('La recuperación por correo no está disponible');
  }
  await supportPage.getByRole('button', { name: 'Solicitar reset de MFA' }).click();
  await supportPage.getByLabel('Motivo (queda en la auditoría)').fill(`Usuaria perdió su teléfono; ticket E2E ${info.project.name}`);
  await supportPage.getByRole('button', { name: 'Crear solicitud' }).click();
  await expect(supportPage.getByRole('heading', { level: 1, name: 'Reset de MFA', exact: true })).toBeVisible();
  await expect(supportPage).toHaveURL(/\/solicitudes\//);
  await expect(supportPage.getByRole('button', { name: 'Aprobar' })).toHaveCount(0);
  const requestUrl = supportPage.url();

  console.log(`[e2e] ${info.project.name}: solicitud creada ${requestUrl}`);
  const securityPage = await (await browser.newContext()).newPage();
  await login(securityPage, accounts(info).security);
  console.log(`[e2e] ${info.project.name}: seguridad en sesión`);
  await securityPage.goto(new URL(requestUrl).pathname);
  await securityPage.getByLabel('Referencia').fill('Videollamada con cédula E2E');
  await securityPage.getByRole('button', { name: 'Registrar verificación de identidad' }).click();
  await expect(securityPage.getByText('VIDEO_CALL_WITH_ID')).toBeVisible();
  await securityPage.getByRole('button', { name: 'Aprobar' }).click();
  await securityPage.getByLabel('Motivo (queda en la auditoría)').fill('Identidad verificada por videollamada');
  await securityPage.getByRole('dialog').getByRole('button', { name: 'Aprobar' }).click();
  await expect(securityPage.locator('adm-status').first()).toContainText('Aprobada');
  console.log(`[e2e] ${info.project.name}: aprobada`);
  // Simula que la confirmación de identidad del inicio de sesión ya venció (solo base desechable).
  const owner = new pg.Client({ connectionString: process.env.ADMIN_TEST_ADMIN_OWNER_URL });
  await owner.connect();
  await owner.query(`UPDATE platform_admin_sessions SET reauthenticated_at=now()-interval '1 hour'
    WHERE admin_user_id=(SELECT id FROM platform_admin_users WHERE email=$1)`, [accounts(info).security.email]);
  await owner.end();
  await securityPage.getByRole('button', { name: 'Ejecutar' }).click();
  const reauth = securityPage.getByRole('dialog', { name: 'Confirma tu identidad' });
  await expect(reauth).toBeVisible();
  await reauth.getByLabel('Contraseña').fill(fixture.password);
  await reauth.getByLabel('Código MFA').fill(await nextCode(accounts(info).security));
  await reauth.getByRole('button', { name: 'Confirmar' }).click();
  await expect(securityPage.locator('adm-status').first()).toContainText('Ejecutada');
  await expect(securityPage.getByText('passkeysRevoked')).toBeVisible();
  await noHorizontalOverflow(securityPage);
  await securityPage.screenshot({ path: info.outputPath('request-executed.png'), fullPage: true });
});
