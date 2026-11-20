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
  await page.getByRole('button', { name: /Iniciar sesión/i }).click();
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
  const screenshots = `/tmp/algocredito-onboarding-ux/${info.project.use.browserName}`;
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
  // Internal navigation preserves the server step; return link uses the router.
  await page.getByRole('link', { name: 'Revisar datos de empresa', exact: true }).click();
  await expect(page).toHaveURL(/configuracion\/empresa\?returnTo=/);
  await page.getByRole('link', { name: 'Volver a primeros pasos', exact: true }).click();
  await expect(heading).toHaveText('Tu empresa');

  await page.goto('about:blank');
  await page.context().clearCookies();
  await login(page, info.project.name);
  // Cookie removal intentionally triggers the session-expired notice on bootstrap.
  const expiredNotice = page.getByRole('button', { name: 'Cerrar mensaje: Tu sesión ha expirado. Inicia sesión nuevamente.', exact: true });
  if (await expiredNotice.count()) await expiredNotice.click();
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
  await expect(page.getByText('Cuentas de ahorro es opcional', { exact: false }).first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: `${screenshots}/${info.project.name}-settings.png`, fullPage: true });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.screenshot({ path: `${screenshots}/${info.project.name}-settings-dark.png`, fullPage: true });
  await page.emulateMedia({ colorScheme: 'light' });
  // Saltar al resumen desde la lista de pasos: sin revisar Preferencias no se
  // ofrece finalizar, y el aviso lleva al paso que falta.
  await page.getByRole('navigation', { name: 'Pasos de configuración' }).getByRole('button', { name: /Todo a tu alcance/ }).click();
  await expect(heading).toHaveText('Todo a tu alcance');
  await expect(page.getByRole('button', { name: 'Finalizar guía', exact: true })).toBeDisabled();
  const pendingSteps = page.locator('.pending-steps');
  await expect(pendingSteps).toContainText('Antes de finalizar');
  await pendingSteps.getByRole('button', { name: 'Preferencias iniciales', exact: true }).click();
  await expect(heading).toHaveText('Preferencias iniciales');
  await page.getByRole('button', { name: 'Hacerlo después', exact: true }).click();
  await expect(heading).toHaveText('Todo a tu alcance');
  await expect(page.locator('.pending-steps')).toHaveCount(0);
  await expect(page.getByText('Opcional · para después', { exact: true })).toHaveCount(2);
  await page.getByRole('button', { name: 'Finalizar guía', exact: true }).click();
  await expect(heading).toHaveText('Tu guía está completada');
  await expect(page.getByRole('progressbar')).not.toHaveAttribute('aria-valuenow', '100');
  await page.reload();
  await expect(heading).toHaveText('Tu guía está completada');
  await page.goto(`${ready.uiOrigin}/inicio`);
  await expect(page.getByRole('link', { name: 'Continuar configuración', exact: true })).toHaveCount(0);
  // Una guía finalizada no se vuelve a consultar en cada pantalla.
  await page.waitForLoadState('networkidle');
  let guideReads = 0;
  page.on('request', request => { if (request.method() === 'GET' && new URL(request.url()).pathname === '/api/onboarding') guideReads++; });
  for (const path of ['/perfil', '/inicio', '/perfil']) {
    await page.evaluate(p => { history.pushState(null, '', p); dispatchEvent(new PopStateEvent('popstate')); }, path);
    await expect(page).toHaveURL(new RegExp(path.replace('/', '\\/') + '$'));
  }
  await page.waitForLoadState('networkidle');
  expect(guideReads).toBe(0);
  expect(writes.filter(path => /^\/api\/(branches|users|subscription)/.test(path))).toEqual([]);
});
