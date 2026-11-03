import {ensureConfigurationBudget} from './budget';
import {openDeclarationEditor} from './enablement-editor';
import { test, expect, type Page, type Route } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { openSidebarLink } from '../navigation';

/**
 * Identidad institucional en la habilitación de cuentas. La API real responde con la
 * empresa sintética válida del harness; para recorrer los demás casos (dato editable,
 * suscriptor persona física e identificación fiscal protegida) solo se sustituye en
 * tránsito la clasificación `institution` de la lectura. La clasificación real la
 * prueba postgres-account-configuration-presentation. Nada se guarda.
 */
const work = process.env['ONBOARDING_E2E_WORK'];
if (!work?.startsWith('/tmp/algocredito-onboarding-e2e.')) throw new Error('Usa el harness desechable.');
const ready = JSON.parse(readFileSync(resolve(work, 'ready.json'), 'utf8'));
type Institution = Record<string, unknown>;
const editable: Institution = { identityLocked: false, identityStatus: 'INSTITUTION_DATA_INCOMPLETE',
  identityProblems: [{ code: 'INSTITUTION_DATA_INCOMPLETE', field: 'legalName', editable: true,
    message: 'Completa la razón social de la institución (al menos 3 caracteres).' }] };
const person: Institution = { entityType: 'PERSON', identityLocked: true, operator: null,
  billing: { legalName: 'Persona titular sintética', taxId: '00113918205', entityType: 'PERSON' }, identityStatus: 'SUBSCRIBER_IS_PERSON',
  identityProblems: [{ code: 'SUBSCRIBER_IS_PERSON', field: 'entityType', editable: false,
    message: 'La suscripción está registrada a nombre de una persona física. Ofrecer ahorro requiere una institución jurídica con RNC propio, y registrar una institución distinta del titular de la suscripción todavía no está disponible.' }] };
const protectedId: Institution = { identityLocked: true, identityStatus: 'PROTECTED_FISCAL_ID',
  identityProblems: [{ code: 'PROTECTED_FISCAL_ID', field: 'taxId', editable: false,
    message: 'La identificación fiscal está vinculada a la facturación y no se modifica desde AlgoCrédito. Su corrección requiere un trámite controlado.' }] };

// El límite general de la API (por dirección) lo comparten los proyectos: se espera la ventana
// anunciada cuando queda poco presupuesto, al empezar y al terminar. No se elevan límites.
async function ensureBudget(page: Page, needed: number) {
  const headers = (await page.request.get(`${ready.uiOrigin}/api/platform/config`)).headers();
  const remaining = Number(headers['ratelimit-remaining']), reset = Number(headers['ratelimit-reset']);
  if (Number.isFinite(remaining) && Number.isFinite(reset) && remaining < needed) await page.waitForTimeout(reset * 1000 + 1000);
}

test.beforeEach(async({page})=>{test.setTimeout(240_000);await ensureConfigurationBudget(page,ready.uiOrigin);});

test('identidad institucional: aviso compacto, navegación interna con regreso, sin enlaces engañosos', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  let patch: Institution | null = editable;
  await page.route('**/api/accounts/enablement', async (route: Route) => {
    if (route.request().method() !== 'GET' || !patch) return route.continue();
    const response = await route.fetch();
    const body = await response.json() as { institution: Institution; institutionLinks: Record<string,unknown> };
    body.institutionLinks={...body.institutionLinks,current:null,history:[],canRequest:true};
    const problems = (patch['identityProblems'] as Array<{ message: string }>);
    body.institution = { ...body.institution, financialOperator:{current:null,history:[]}, operator:null, ...patch, identityIssues: problems.map(p => p.message) };
    await route.fulfill({ response, json: body });
  });
  test.setTimeout(180_000);
  await ensureBudget(page, 120);
  const actor = ready.accounts[info.project.name];
  await page.goto(`${ready.uiOrigin}/acceso`);
  await page.getByLabel(/Correo electrónico o usuario/i).fill(actor.username);
  await page.locator('[name="password"][autocomplete="current-password"]').fill(actor.password);
  await page.getByRole('button', { name: /Entrar a mi cuenta/i }).click();
  await expect(page).not.toHaveURL(/\/acceso(?:\?|$)/);
  const menu = page.getByRole('button', { name: 'Abrir menú', exact: true });
  if (await menu.isVisible() && !/mobile-open/.test(await page.locator('.sidebar').getAttribute('class') ?? '')) await menu.click();
  await openSidebarLink(page, /^Cuentas de clientes$/);
  await page.getByRole('main').getByRole('link', { name: 'Configuración de cuentas', exact: true }).click();
  const openEnablement = () => page.getByRole('tab', { name: /Habilitación de tipos de cuenta/ }).click();
  await openEnablement();
  const section = page.getByTestId('account-enablement');
  const status = section.getByTestId('identity-status');
  const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);

  // 1. Dato editable: aviso compacto, enlace interno (sin otra pestaña) y regreso a esta sección.
  await expect(status).toContainText('Faltan datos de la institución');
  await expect(section.locator('.notice.warning')).toHaveCount(0);
  await expect(section.locator('a[target]')).toHaveCount(0);
  expect(await noOverflow(), 'aviso sin desbordamiento horizontal').toBe(true);
  const pages = page.context().pages().length;
  await status.getByTestId('identity-edit').click();
  await expect(page).toHaveURL(/\/configuracion\/empresa\?returnTo=/);
  expect(page.context().pages().length, 'la navegación queda en la misma pestaña').toBe(pages);
  await page.getByTestId('company-return').click();
  await expect(page).toHaveURL(/\/configuracion\/cuentas\?seccion=habilitacion/);
  await expect(section.getByTestId('identity-status')).toBeVisible();

  // 2. Cambios sin guardar: salir hacia Empresa pide confirmación y se puede seguir editando.
  await openDeclarationEditor(section);
  const form = section.getByTestId('enablement-form');
  await form.getByLabel('Actividad de la institución').selectOption('COOPERATIVE');
  await form.getByTestId('institution-source').getByRole('link').click();
  const discard = page.getByRole('alertdialog');
  await expect(discard).toContainText('Tienes cambios sin guardar.');
  await discard.getByRole('button', { name: 'Continuar editando' }).click();
  await expect(page).toHaveURL(/\/configuracion\/cuentas/);
  await expect(form.getByLabel('Actividad de la institución')).toHaveValue('COOPERATIVE');
  await form.getByRole('button', { name: 'Cerrar', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Salir sin guardar' }).click();
  await expect(form).toHaveCount(0);

  // 3. Suscriptor persona física e identificación protegida: sin enlace que prometa corregirlo.
  mkdirSync('/tmp/algocredito-accounts-identity-ux/screens', { recursive: true });
  for (const [name, value, title] of [['persona', person, 'Falta una institución jurídica'], ['protegida', protectedId, 'Identificación fiscal protegida']] as const) {
    patch = value;
    await section.getByRole('button', { name: 'Actualizar estado' }).click();
    await expect(status).toContainText(title);
    await expect(section.locator('a[href^="/configuracion/empresa"]')).toHaveCount(0);
    await expect(section).not.toContainText(/otra pestaña|Corrige el RNC|Registra el RNC/);
    // La explicación conserva su estado abierto entre lecturas: solo se abre si está cerrada.
    if (await status.locator('.identity-details').getAttribute('open') === null) await status.locator('summary').click();
    await expect(status.locator('.identity-details p')).toBeVisible();
    for (const theme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
      expect(await noOverflow(), `${name} ${theme} sin desbordamiento`).toBe(true);
      await status.screenshot({ path: `/tmp/algocredito-accounts-identity-ux/screens/${info.project.name}-${info.project.use.browserName}-${name}-${theme}.png`, animations: 'disabled' });
    }
  }
  // 4. Persona suscriptora: registrar la institución que representa, con explicación de documentos.
  patch = person;
  await section.getByRole('button', { name: 'Actualizar estado' }).click();
  const operator = section.getByTestId('institution-operator');
  await expect(operator.getByTestId('billing-identity')).toContainText('no cambian');
  await operator.getByTestId('link-open').click();
  const linkForm = operator.getByTestId('link-form');
  await expect(linkForm).toContainText('poder notarial');
  await expect(linkForm).toContainText('Escribir su RNC no basta');
  await expect(linkForm.getByTestId('link-submit')).toBeDisabled();
  await linkForm.getByLabel('RNC de la institución').fill('401007552');
  await expect(linkForm).toContainText('El RNC no es válido.');
  expect(await noOverflow(), 'formulario de institución sin desbordamiento').toBe(true);
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await operator.screenshot({ path: `/tmp/algocredito-accounts-identity-ux/screens/${info.project.name}-${info.project.use.browserName}-institucion.png`, animations: 'disabled' });
  await linkForm.getByRole('button', { name: 'Cerrar', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Salir sin guardar' }).click();
  await expect(linkForm).toHaveCount(0);
  await openDeclarationEditor(section);
  await expect(form.getByTestId('institution-source')).toContainText('vinculados a la facturación');
  await expect(form.getByTestId('institution-source').getByRole('link')).toHaveCount(0);
  await expect(form.getByRole('button', { name: 'Continuar', exact: true })).toBeDisabled();
  expect(errors).toEqual([]);
  await ensureBudget(page, 150);
});
