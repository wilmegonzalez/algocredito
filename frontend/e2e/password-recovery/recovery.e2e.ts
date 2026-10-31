import { test, expect, type Page } from '@playwright/test';
import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Recuperación de contraseña en el navegador contra la API real y PostgreSQL
 * desechable. El correo de plataforma se escribe en el directorio privado del
 * harness (spool): nunca sale de esta máquina ni usa cuentas reales.
 */
const work = process.env['ONBOARDING_E2E_WORK'];
if (!work?.startsWith('/tmp/algocredito-onboarding-e2e.')) throw new Error('Use the disposable local harness.');
const ready = JSON.parse(readFileSync(resolve(work, 'ready.json'), 'utf8')) as {
  uiOrigin: string; accounts: Record<string, { username: string; password: string }>;
};
const spool = resolve(work, 'mail-spool');

async function linkFor(address: string): Promise<string> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const files = (() => { try { return readdirSync(spool).sort(); } catch { return []; } })();
    for (const file of files.reverse()) {
      const mail = JSON.parse(readFileSync(resolve(spool, file), 'utf8')) as { to: string; text: string; html?: string };
      const link = /(http\S+\/recuperar-contrasena#token=[A-Za-z0-9_-]{43})/.exec(mail.text)?.[1];
      if (mail.to === address && link) {
        expect(mail.html).toContain(link);
        return link;
      }
    }
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error('No llegó el correo de recuperación.');
}

async function login(page: Page, identifier: string, password: string) {
  await page.goto(`${ready.uiOrigin}/acceso`);
  await page.getByLabel(/Correo electrónico o usuario/i).fill(identifier);
  await page.locator('input[name="password"][autocomplete="current-password"]').fill(password);
  await page.getByRole('button', { name: /Entrar a mi cuenta/i }).click();
}

const noHorizontalOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

test('recuperación completa: solicitud genérica, enlace, cambio, enlace usado y nuevo acceso', async ({ page }, info) => {
  await page.route('**/*', (route) => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const account = ready.accounts[info.project.name]!;
  const address = `${account.username}@example.test`;
  const screenshots = `/tmp/algocredito-recovery-ux/${info.project.use.browserName}`;
  mkdirSync(screenshots, { recursive: true });
  const heading = page.locator('#recovery-title');

  await page.goto(`${ready.uiOrigin}/acceso`);
  await page.getByRole('link', { name: '¿Olvidaste tu contraseña?' }).click();
  await expect(page).toHaveURL(/\/recuperar-contrasena$/);
  await expect(heading).toHaveText('¿Olvidaste tu contraseña?');
  expect(await page.locator('meta[name="referrer"]').getAttribute('content')).toBe('no-referrer');
  expect(await noHorizontalOverflow(page)).toBe(true);
  await page.screenshot({ path: `${screenshots}/${info.project.name}-request.png`, fullPage: true });

  // Un correo inexistente recibe exactamente la misma respuesta.
  await page.getByLabel('Correo electrónico').fill(`nadie-${info.project.name}@example.test`);
  await page.getByRole('button', { name: 'Enviar enlace' }).click();
  await expect(heading).toHaveText('Solicitud recibida');
  const genericCopy = await page.locator('.intro').textContent();
  await page.goto(`${ready.uiOrigin}/recuperar-contrasena`);
  await page.getByLabel('Correo electrónico').fill(address.toUpperCase());
  await page.getByRole('button', { name: 'Enviar enlace' }).click();
  await expect(heading).toHaveText('Solicitud recibida');
  expect(await page.locator('.intro').textContent()).toBe(genericCopy);
  await page.screenshot({ path: `${screenshots}/${info.project.name}-sent.png`, fullPage: true });

  const link = await linkFor(address);
  expect(new URL(link).origin).toBe(ready.uiOrigin);

  // Un enlace manipulado se explica sin pedir la contraseña.
  await page.goto(link.replace(/.$/, (last) => last === 'A' ? 'B' : 'A'));
  await expect(heading).toHaveText('No podemos usar este enlace');
  await expect(page.locator('input[type="password"]')).toHaveCount(0);

  await page.goto(link);
  await expect(heading).toHaveText('Elige una contraseña nueva');
  expect(page.url()).not.toContain('token=');
  expect(await noHorizontalOverflow(page)).toBe(true);
  await page.screenshot({ path: `${screenshots}/${info.project.name}-reset.png`, fullPage: true });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.screenshot({ path: `${screenshots}/${info.project.name}-reset-dark.png`, fullPage: true });
  await page.emulateMedia({ colorScheme: 'light' });

  const save = page.getByRole('button', { name: 'Guardar contraseña' });
  await page.getByLabel('Contraseña nueva', { exact: true }).fill('corta');
  await page.getByLabel('Confirma la contraseña nueva').fill('corta');
  await expect(save).toBeDisabled();
  const newPassword = `Recuperada-${info.project.name}-2026!`;
  await page.getByLabel('Contraseña nueva', { exact: true }).fill(newPassword);
  await page.getByLabel('Confirma la contraseña nueva').fill(`${newPassword}x`);
  await expect(save).toBeDisabled();
  await page.getByRole('button', { name: 'Mostrar contraseña' }).click();
  await expect(page.getByLabel('Contraseña nueva', { exact: true })).toHaveAttribute('type', 'text');
  await page.getByLabel('Confirma la contraseña nueva').fill(newPassword);
  await expect(save).toBeEnabled();
  await save.click();
  await expect(heading).toHaveText('Listo, ya puedes ingresar');
  await page.screenshot({ path: `${screenshots}/${info.project.name}-done.png`, fullPage: true });

  // El mismo enlace ya no sirve.
  await page.goto(link);
  await expect(heading).toHaveText('Este enlace ya se usó');
  await page.getByRole('button', { name: 'Solicitar un enlace nuevo' }).click();
  await expect(heading).toHaveText('¿Olvidaste tu contraseña?');

  // La contraseña anterior deja de funcionar; la nueva da acceso.
  await login(page, account.username, account.password);
  await expect(page.locator('.form-error')).toContainText(/Credenciales inválidas/);
  await login(page, account.username, newPassword);
  await page.waitForURL(/\/inicio/);
  expect(errors).toEqual([]);
});
