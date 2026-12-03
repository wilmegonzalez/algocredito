import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

type Credentials = { username: string; password: string };
type Account = Credentials & { compliance: { reviewer: Credentials; riskClientId: string } };
type View = { path: string; title: string; tabs?: string; readyButton?: string };

async function signIn(page: Page, origin: string, account: Credentials) {
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1'
    ? route.continue() : route.abort());
  await page.goto(origin + '/acceso');
  await page.getByLabel(/Correo electrónico o usuario/i).fill(account.username);
  await page.locator('input[name="password"][autocomplete="current-password"]').fill(account.password);
  await page.getByRole('button', { name: /Iniciar sesión/i }).click();
  await expect(page).not.toHaveURL(/\/acceso(?:\?|$)/);
}

test('Cumplimiento: pestañas, foco y vistas responsivas en ambos temas', async ({ page, context }, info) => {
  test.skip(process.env.COMPLIANCE_SPLIT_UI_E2E !== '1', 'Requiere los datos sintéticos de Cumplimiento.');
  const work = process.env.ONBOARDING_E2E_WORK;
  if (!work?.startsWith('/tmp/algocredito-onboarding-e2e.')) throw new Error('Use el arnés desechable.');
  const fixture = JSON.parse(readFileSync(join(work, 'ready.json'), 'utf8')) as {
    uiOrigin: string; accounts: Record<string, Account>;
  };
  const project = info.project.name;
  const account = fixture.accounts[project];
  const screenshots = process.env.COMPLIANCE_UI_SCREENSHOTS;
  if (screenshots) mkdirSync(screenshots, { recursive: true });
  const viewport = page.viewportSize()!;

  async function check(target: Page, view: View) {
    await target.setViewportSize(viewport);
    await target.goto(fixture.uiOrigin + view.path);
    await expect(target.getByRole('heading', { name: view.title, level: 1 })).toBeVisible();
    if (view.readyButton) await expect(target.getByRole('button', { name: view.readyButton, exact: true })).toBeEnabled();
    await expect(target.locator('.compliance-loading')).toHaveCount(0);
    if (view.tabs) {
      const tablist = target.getByRole('tablist', { name: view.tabs });
      const first = tablist.getByRole('tab').first();
      await first.focus();
      await first.press('End');
      const last = tablist.getByRole('tab').last();
      await expect(last).toBeFocused();
      await expect(last).toHaveAttribute('aria-selected', 'true');
      await last.press('Home');
      await expect(first).toBeFocused();
      await expect(first).toHaveAttribute('aria-selected', 'true');
      const panel = target.getByRole('tabpanel');
      await expect(panel).toHaveAttribute('aria-labelledby', (await first.getAttribute('id'))!);
      await expect(target.locator('.compliance-loading')).toHaveCount(0);
    }
    const widths = project === 'desktop' ? [1440, 1024, 768, 375, 320] : [viewport.width, 320];
    for (const colorScheme of ['light', 'dark'] as const) {
      await target.emulateMedia({ colorScheme });
      for (const width of new Set(widths)) {
        await target.setViewportSize({ width, height: viewport.height });
        await expect.poll(() => target.evaluate(() => document.documentElement.scrollWidth - innerWidth),
          { message: `${view.path} · ${width}px · ${colorScheme}` }).toBeLessThanOrEqual(1);
        if (screenshots && (width === widths[0] || width === 320)) {
          const name = view.path.split('/').filter(Boolean).join('-').replace(account.compliance.riskClientId, 'ficha');
          await target.screenshot({ animations: 'disabled', path: join(screenshots, `${info.project.use.browserName}-${project}-${name}-${width}-${colorScheme}.png`) });
        }
      }
    }
  }

  await signIn(page, fixture.uiOrigin, account);
  for (const view of [
    { path: '/cumplimiento', title: 'Perfil y políticas', tabs: 'Secciones de cumplimiento' },
    { path: '/cumplimiento/expedientes', title: 'Revisión de cumplimiento' },
    { path: '/cumplimiento/kyb', title: 'Expedientes KYB' },
    { path: '/cumplimiento/screening', title: 'Screening y PEP', tabs: 'Vistas de Screening y PEP' },
    { path: '/cumplimiento/monitoreo', title: 'Monitoreo transaccional', tabs: 'Vistas de monitoreo' }
  ]) await check(page, view);

  await page.goto(fixture.uiOrigin + '/cumplimiento/expedientes/' + account.compliance.riskClientId);
  await expect(page.getByRole('heading', { name: 'Debida diligencia y riesgo' })).toBeVisible();
  await check(page, { path: '/cumplimiento/expedientes/' + account.compliance.riskClientId, title: 'Cliente Riesgo' });

  for (const [phase, view] of [
    ['c5', { path: '/cumplimiento/investigaciones', title: 'Alertas e investigaciones', tabs: 'Alertas e investigaciones' }],
    ['c6', { path: '/cumplimiento/reportes-regulatorios', title: 'Reportes regulatorios', tabs: 'Tipos de reporte' }],
    ['c7', { path: '/cumplimiento/programa-anual', title: 'Programa anual', tabs: 'Vistas del programa', readyButton: 'Aplicar filtros' }]
  ] as const) {
    const restricted = await context.browser()!.newContext({ viewport });
    try {
      const target = await restricted.newPage();
      await signIn(target, fixture.uiOrigin, fixture.accounts[`${phase}-${project}`].compliance.reviewer);
      await check(target, view);
    } finally { await restricted.close(); }
  }
});
