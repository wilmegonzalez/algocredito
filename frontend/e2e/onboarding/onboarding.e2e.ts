import { test, expect, type Page } from '@playwright/test';
import { readFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
const work = process.env['ONBOARDING_E2E_WORK'];
if(!work?.startsWith('/tmp/algocredito-onboarding-e2e.'))
  throw new Error('Use the disposable local harness.');
const ready = JSON.parse(readFileSync(resolve(work, 'ready.json'), 'utf8')) as {
  uiOrigin: string;
  accounts: Record<string, {
    username: string;
    password: string;
  }>;
};
async function login(page: Page, project: string) {
  const account = ready.accounts[project];
  await page.goto(`${ready.uiOrigin}/acceso`);
  await page.getByLabel(/Correo electrónico o usuario/i).fill(account.username);
  await page.locator('input[name="password"][autocomplete="current-password"]').fill(account.password);
  await page.getByRole('button', { name: /Entrar a mi cuenta/i }).click();
  await page.waitForURL(/\/inicio/);
}
test('existing data, persistent resume, optional steps and completion on real auth/API', async ({ page }, info) => {
  const writes: string[] = [];
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    return url.hostname === '127.0.0.1' ? route.continue() : route.abort();
  });
  page.on('request', request => {
    if(request.method() !== 'GET')
      writes.push(new URL(request.url()).pathname);
  });
  await login(page, info.project.name);
  // Each viewport has its own synthetic company and starts from a fresh guide.
  await page.goto(`${ready.uiOrigin}/configuracion-inicial`);
  const heading = page.locator('#onboarding-step-title');
  await expect(heading).toBeVisible();
  const screenshots = '/tmp/algocredito-onboarding-ux';
  mkdirSync(screenshots, { recursive: true });
  await page.screenshot({ path: `${screenshots}/${info.project.name}.png`, fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.screenshot({ path: `${screenshots}/${info.project.name}-dark.png`, fullPage: true });
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(heading).toHaveText('Bienvenida');
  await page.getByRole('button', { name: 'Guardar y continuar', exact: true }).click();
  await expect(heading).toHaveText('Tu empresa');
  await expect(page.getByText('Empresa de prueba SRL', { exact: true })).toBeVisible();
  await page.context().clearCookies();
  await page.evaluate(() => sessionStorage.clear());
  await login(page, info.project.name);
  await expect(page.getByRole('link', { name: 'Continuar configuración', exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Continuar configuración', exact: true }).click();
  await expect(heading).toHaveText('Tu empresa');
  await page.getByRole('button', { name: 'Guardar y continuar', exact: true }).click();
  await expect(heading).toHaveText('Sucursales');
  await expect(page.getByText('Tu sucursal principal ya se creó durante el registro.', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Atrás', exact: true }).click();
  await expect(heading).toHaveText('Tu empresa');
  await page.getByRole('button', { name: 'Guardar y continuar', exact: true }).click();
  await page.getByRole('button', { name: 'Guardar y continuar', exact: true }).click();
  await expect(heading).toHaveText('Tu equipo');
  await page.getByRole('button', { name: 'Hacerlo después', exact: true }).click();
  await expect(heading).toHaveText('Preferencias iniciales');
  await page.getByRole('button', { name: 'Hacerlo después', exact: true }).click();
  await expect(heading).toHaveText('Todo a tu alcance');
  await page.getByRole('button', { name: 'Finalizar guía', exact: true }).click();
  await expect(heading).toHaveText('Tu guía está completada');
  await page.reload();
  await expect(heading).toHaveText('Tu guía está completada');
  await page.goto(`${ready.uiOrigin}/inicio`);
  await expect(page.getByRole('link', { name: 'Continuar configuración', exact: true })).toHaveCount(0);
  expect(writes.filter(path => /^\/api\/(branches|users|subscription)/.test(path))).toEqual([]);
});
