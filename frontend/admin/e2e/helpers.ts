import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, type Page, type TestInfo } from '@playwright/test';
interface Fixture { password: string; tenantId: string; userId: string; projects: Record<string, Record<'super' | 'support' | 'security' | 'passkey', { email: string; secret: string }>> }
export const fixture: Fixture = JSON.parse(readFileSync(process.env.ADMIN_E2E_FIXTURE ?? '', 'utf8'));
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
export async function nextCode(account: { email: string; secret: string }): Promise<string> {
  for (;;) {
    const step = Math.floor(Date.now() / 30_000);
    const next = Math.max(step, (usedSteps.get(account.email) ?? step - 1) + 1);
    if (next <= step + 1) { usedSteps.set(account.email, next); return totp(account.secret, next); }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}
export function accounts(info: TestInfo) { return fixture.projects[info.project.name]!; }

export async function login(page: Page, account: { email: string; secret: string }) {
  await page.goto('/login');
  const form = page.locator('main');
  await form.getByLabel('Correo').fill(account.email);
  await form.getByLabel('Contraseña').fill(fixture.password);
  const [passwordResponse] = await Promise.all([page.waitForResponse(r => r.url().endsWith('/admin-api/auth/login')), form.getByRole('button', { name: 'Continuar' }).click()]);
  expect(passwordResponse.status(), 'contraseña aceptada antes del segundo factor').toBe(200);
  await form.getByLabel('Código MFA').fill(await nextCode(account));
  await form.getByRole('button', { name: 'Ingresar' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Resumen de la plataforma', exact: true })).toBeVisible();
}

export async function noHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, 'sin desbordamiento horizontal de la página').toBeLessThanOrEqual(1);
}

export async function openNav(page: Page, label: string) {
  const menu = page.getByRole('button', { name: 'Menú' });
  if (await menu.isVisible()) await menu.click();
  await page.getByRole('navigation', { name: 'Navegación del panel' }).getByRole('link', { name: label, exact: true }).click();
}

