import {ensureConfigurationBudget} from './budget';
import {test, expect, type Page} from '@playwright/test';
import {mkdirSync, readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {openSidebarLink} from '../navigation';

/**
 * Presentación de cada estado de «Ahorro a la vista». La respuesta de lectura se sustituye en tránsito
 * por estados SINTÉTICOS declarados como tales; las reglas reales (revisión abierta, subsanación,
 * aprobación desde Admin) se prueban contra PostgreSQL en postgres-account-enablement.test.ts.
 * ENABLEMENT_CAPTURE_DIR guarda capturas; ENABLEMENT_CAPTURE_PHASE=before solo captura la versión anterior.
 */
const work = process.env['ONBOARDING_E2E_WORK'];
if (!work?.startsWith('/tmp/algocredito-onboarding-e2e.')) throw new Error('Usa el harness desechable.');
const ready = JSON.parse(readFileSync(resolve(work, 'ready.json'), 'utf8'));
const captureDir = process.env['ENABLEMENT_CAPTURE_DIR'];
const before = process.env['ENABLEMENT_CAPTURE_PHASE'] === 'before';

const submittedAt = '2026-11-01T16:37:55.451Z'; // 12:37 en República Dominicana
const reviewAt = '2026-11-01T20:36:46.311Z';    // 16:36 en República Dominicana
const revision = (version: number, action: string) => ({id: `00000000-0000-4000-8000-00000000000${version}`, version, action,
  institution_kind: 'SUPERVISED_DEPOSIT', country: 'DO', legal_name: 'Institución sintética', tax_id: '101000000',
  legal_reference: 'RES-SINTETICA-2026', authority: 'Organismo supervisor sintético', fiscal_mode: 'NON_REMUNERATED',
  valid_from: '2026-11-01', valid_until: null, document_ids: ['00000000-0000-4000-9000-000000000001'], reason: 'Solicitud sintética',
  actorName: 'Propietario sintético', created_at: submittedAt, terms_version: 'v1', terms_text: 'Texto sintético', accepted: action === 'ENABLED', identity_confirmed: action === 'ENABLED'});
const review = (state: string, note: string) => ({state, note, createdAt: reviewAt});
type Fixture = Record<string, unknown>;
const states: Record<string, Fixture> = {
  none: {state: 'NOT_ENABLED', current: null, hasDraft: false, history: [], review: null, reviewHistory: [], version: 0, request: {underReview: false, submittedAt: null, submittedVersion: null, canEdit: true}},
  draft: {state: 'INCOMPLETE', current: null, hasDraft: true, history: [revision(1, 'DRAFT')], review: null, reviewHistory: [], version: 1, request: {underReview: false, submittedAt: null, submittedVersion: null, canEdit: true}},
  pending: {state: 'PLATFORM_REVIEW_PENDING', current: revision(1, 'ENABLED'), hasDraft: false, history: [revision(1, 'ENABLED')], version: 1,
    review: review('IN_REVIEW', 'Estamos revisando los documentos presentados.'), reviewHistory: [{...review('IN_REVIEW', 'Estamos revisando los documentos presentados.'), declarationVersion: 1}],
    request: {underReview: true, submittedAt, submittedVersion: 1, canEdit: false}},
  needsInfo: {state: 'PLATFORM_REVIEW_PENDING', current: revision(1, 'ENABLED'), hasDraft: false, history: [revision(1, 'ENABLED')], version: 1,
    review: review('NEEDS_INFO', 'Adjunta la resolución vigente del organismo supervisor.'), reviewHistory: [{...review('NEEDS_INFO', 'Adjunta la resolución vigente del organismo supervisor.'), declarationVersion: 1}],
    request: {underReview: false, submittedAt, submittedVersion: 1, canEdit: true}},
  rejected: {state: 'PLATFORM_REVIEW_PENDING', current: revision(1, 'ENABLED'), hasDraft: false, history: [revision(1, 'ENABLED')], version: 1,
    review: review('REJECTED', 'La actividad declarada no permite captar depósitos.'), reviewHistory: [{...review('REJECTED', 'La actividad declarada no permite captar depósitos.'), declarationVersion: 1}],
    request: {underReview: false, submittedAt, submittedVersion: 1, canEdit: true}},
  approved: {state: 'DECLARED_ENABLED', current: revision(1, 'ENABLED'), hasDraft: false, history: [revision(1, 'ENABLED')], version: 1,
    review: review('APPROVED', 'Documentación verificada.'), reviewHistory: [{...review('APPROVED', 'Documentación verificada.'), declarationVersion: 1}],
    request: {underReview: false, submittedAt, submittedVersion: 1, canEdit: true}},
  suspended: {state: 'PLATFORM_SUSPENDED', current: revision(1, 'ENABLED'), hasDraft: false, history: [revision(1, 'ENABLED')], version: 1, review: null, reviewHistory: [],
    request: {underReview: false, submittedAt, submittedVersion: 1, canEdit: true}},
  revoked: {state: 'PLATFORM_REVOKED', current: revision(1, 'ENABLED'), hasDraft: false, history: [revision(1, 'ENABLED')], version: 1, review: null, reviewHistory: [],
    request: {underReview: false, submittedAt, submittedVersion: 1, canEdit: true}}
};

async function openEnablement(page: Page, project: string) {
  const actor = ready.accounts[project];
  await page.goto(`${ready.uiOrigin}/acceso`);
  await page.getByLabel(/Correo electrónico o usuario/i).fill(actor.username);
  await page.locator('[name="password"][autocomplete="current-password"]').fill(actor.password);
  await page.getByRole('button', {name: /Entrar a mi cuenta/i}).click();
  await expect(page).not.toHaveURL(/\/acceso(?:\?|$)/);
  const menu = page.getByRole('button', {name: 'Abrir menú', exact: true});
  if (await menu.isVisible() && !/mobile-open/.test(await page.locator('.sidebar').getAttribute('class') ?? '')) await menu.click();
  await openSidebarLink(page, /^Cuentas de clientes$/);
  await page.getByRole('main').getByRole('link', {name: 'Configuración de cuentas', exact: true}).click();
  await page.getByRole('tab', {name: /Habilitación de tipos de cuenta/}).click();
  return page.getByTestId('account-enablement');
}

test.beforeEach(async ({page}) => { test.setTimeout(240_000); await ensureConfigurationBudget(page, ready.uiOrigin); });

test('cada estado muestra una sola situación y solo las acciones autorizadas', async ({page}, info) => {
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  let current = 'none';
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  await page.route('**/api/accounts/enablement', async route => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    const view = await response.json();
    view.institution.timezone = 'America/Santo_Domingo';
    view.documents = [{id: '00000000-0000-4000-9000-000000000001', kind: 'LEGAL_BASIS', reference: 'Resolución sintética', sha256: 'f'.repeat(64), originalName: 'resolucion.pdf', createdAt: submittedAt}];
    view.types = view.types.map((t: {code: string}) => t.code === 'SAVINGS_DEMAND' ? {...t, ...states[current], canDeclare: true} : t);
    await route.fulfill({response, json: view});
  });
  const section = await openEnablement(page, info.project.name);
  const card = section.getByTestId('savings-status');
  const shot = async (name: string) => {
    if (!captureDir) return;
    const dir = resolve(captureDir, before ? 'before' : 'after');
    mkdirSync(dir, {recursive: true});
    await page.emulateMedia({reducedMotion: 'reduce'});
    await page.screenshot({path: resolve(dir, `${name}-${info.project.name}-${info.project.use.browserName}.png`), fullPage: true, animations: 'disabled'});
  };
  for (const name of Object.keys(states)) {
    current = name;
    const loaded = page.waitForResponse(r => r.url().endsWith('/api/accounts/enablement') && r.request().method() === 'GET');
    await section.getByRole('button', {name: 'Actualizar estado'}).first().click();
    await loaded;
    if (before) {
      if (['pending', 'needsInfo', 'approved'].includes(name)) {
        if (name === 'pending') { await section.getByTestId('enablement-edit').first().click(); await expect(section.getByTestId('enablement-form')).toBeVisible(); }
        await shot(name === 'needsInfo' ? 'needs-info' : name);
        if (name === 'pending') await section.getByRole('button', {name: 'Cerrar', exact: true}).first().click();
      }
      continue;
    }
    await expect(card).toHaveAttribute('data-status', ({none: 'NONE', draft: 'DRAFT', pending: 'IN_REVIEW', needsInfo: 'NEEDS_INFO', rejected: 'REJECTED', approved: 'APPROVED', suspended: 'SUSPENDED', revoked: 'REVOKED'} as Record<string, string>)[name]);
    // Una sola tarjeta de estado y nunca códigos internos.
    await expect(section.getByTestId('savings-status')).toHaveCount(1);
    await expect(section).not.toContainText(/PLATFORM_|NEEDS_INFO|IN_REVIEW|DECLARED_ENABLED|SAVINGS_DEMAND/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    if (name === 'pending') {
      await expect(card).toContainText('Solicitud en revisión');
      await expect(card).toContainText('Recibimos tu solicitud. Estamos revisando la información presentada.');
      await expect(card).toContainText('No necesitas realizar ninguna acción por ahora.');
      await expect(card).toContainText(/Enviada el 1 nov 2026, 12:37/);
      await expect(section.getByTestId('enablement-edit')).toHaveCount(0);
      await expect(section.getByTestId('enablement-form')).toHaveCount(0);
      await card.getByRole('button', {name: 'Ver mi solicitud', exact: true}).click();
      const view = section.getByTestId('enablement-readonly');
      await expect(view).toBeVisible();
      await expect(view).toContainText('Organismo supervisor sintético');
      await expect(view).toContainText('RES-SINTETICA-2026');
      await expect(view).toContainText('Resolución sintética');
      await expect(view.locator('input:not([type=hidden]),select,textarea')).toHaveCount(0);
      await expect(section.getByRole('button', {name: 'Continuar', exact: true})).toHaveCount(0);
      await shot('pending');
      await view.getByRole('button', {name: 'Cerrar', exact: true}).click();
      await expect(view).toHaveCount(0);
    }
    if (name === 'needsInfo') {
      await expect(card).toContainText('Necesitamos información adicional para continuar con tu solicitud.');
      await expect(card).toContainText('Adjunta la resolución vigente del organismo supervisor.');
      await shot('needs-info');
      await card.getByTestId('enablement-edit').click();
      const form = section.getByTestId('enablement-form');
      await expect(form).toContainText('Adjunta la resolución vigente del organismo supervisor.');
      await expect(form.getByLabel('Actividad de la institución')).toHaveValue('SUPERVISED_DEPOSIT');
      await form.getByRole('button', {name: 'Cerrar', exact: true}).first().click();
      await expect(form).toHaveCount(0);
    }
    if (name === 'approved') {
      await expect(card).toContainText('Tu solicitud fue aprobada. Ya puedes configurar tus productos de ahorro.');
      await expect(card.getByRole('link', {name: 'Configurar productos de ahorro'})).toBeVisible();
      await shot('approved');
    }
    if (name === 'none') await expect(card.getByTestId('enablement-edit')).toHaveText('Solicitar habilitación');
    if (name === 'draft') await expect(card.getByTestId('enablement-edit')).toHaveText('Completar solicitud');
    if (name === 'rejected') await expect(card.getByTestId('enablement-edit')).toHaveText('Presentar una nueva solicitud');
    if (name === 'suspended' || name === 'revoked') await expect(card.getByTestId('enablement-edit')).toHaveCount(0);
  }
  expect(errors).toEqual([]);
});
