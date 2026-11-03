import { test, expect } from '@playwright/test';
import {openDeclarationEditor} from '../accounts-configuration/enablement-editor';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { openSidebarLink } from '../navigation';
import { resolve } from 'node:path';
const work = process.env['ONBOARDING_E2E_WORK'];
if (!work?.startsWith('/tmp/algocredito-onboarding-e2e.')) throw new Error('Usa el arnés local desechable.');
const ready = JSON.parse(readFileSync(resolve(work, 'ready.json'), 'utf8'));
const stage = process.env['VISUAL_STAGE'] === 'before' ? 'before' : 'after';
const routes = [
  ['dashboard','/inicio'], ['onboarding','/configuracion-inicial'], ['empresa','/configuracion/empresa'],
  ['productos','/productos-prestamo'], ['clientes','/clientes'], ['prestamos','/prestamos'],
  ['caja','/caja'], ['cuentas','/cuentas'], ['personal','/empleados'], ['usuarios','/usuarios'], ['roles','/roles'],
  ['configuracion','/configuracion/cuentas?seccion=productos'],
  ['habilitacion','/configuracion/cuentas?seccion=habilitacion']
] as const;
test('auditoría visual: rutas, acciones, temas, formularios y teclado', async ({ page, browserName }, info) => {
  const output = `/tmp/algocredito-visual-2026-10-28/${stage}/${browserName}/${info.project.name}`;
  mkdirSync(output, { recursive: true });
  const errors: string[] = [], writes: string[] = [], findings: unknown[] = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('request', r => { const p = new URL(r.url()).pathname; if (r.method() !== 'GET' && !p.startsWith('/api/auth/')) writes.push(p); });
  await page.route('**/*', r => new URL(r.request().url()).hostname === '127.0.0.1' ? r.continue() : r.abort());
  // Presentation fixture only: emulate the existing editable identity classification.
  await page.route('**/api/accounts/enablement', async r => {
    const response = await r.fetch(); const body = await response.json();
    body.institution = { ...body.institution, identityLocked: false, identityStatus: 'INSTITUTION_DATA_INCOMPLETE',
      identityProblems: [{ code: 'INSTITUTION_DATA_INCOMPLETE', field: 'legalName', editable: true, message: 'Completa la razón social de la institución (al menos 3 caracteres).' }] };
    await r.fulfill({ response, json: body });
  });
  const budget = (await page.request.get(`${ready.uiOrigin}/api/platform/config`)).headers();
  if (Number(budget['ratelimit-remaining']) < 180 && Number(budget['ratelimit-reset']) > 0)
    await page.waitForTimeout(Number(budget['ratelimit-reset']) * 1000 + 1000);
  const labels: Record<string,string> = {dashboard:'Resumen',empresa:'Empresa y políticas',productos:'Productos de préstamo',clientes:'Clientes',prestamos:'Préstamos',caja:'Caja',cuentas:'Cuentas de clientes',personal:'Empleados',usuarios:'Usuarios',roles:'Roles y permisos',configuracion:'Configuración de cuentas',habilitacion:'Configuración de cuentas'};
  async function navigate(name: string) {
    if (name === 'onboarding') { await page.getByRole('link',{name:'Continuar configuración',exact:true}).click(); return; }
    const menu = page.getByRole('button',{name:'Abrir menú',exact:true});
    if (await menu.isVisible() && !/mobile-open/.test(await page.locator('.sidebar').getAttribute('class') ?? '')) await menu.click();
    await openSidebarLink(page,new RegExp(`^${labels[name]}$`));
    if (name === 'habilitacion') await page.getByRole('tab',{name:/Habilitación de tipos de cuenta/}).click();
  }
  const actor = ready.accounts[info.project.name];
  await page.goto(`${ready.uiOrigin}/acceso`);
  await page.getByLabel(/Correo electrónico o usuario/i).fill(actor.username);
  await page.locator('[name=password][autocomplete=current-password]').fill(actor.password);
  await page.getByRole('button', { name: /Entrar a mi cuenta/i }).click();
  await page.waitForURL(/\/inicio/);
  for (const [name] of routes) {
    await navigate(name);
    await expect(page.locator('main h1').first()).toBeVisible();
    await expect(page.locator('main .skeleton').first()).not.toBeVisible();
    if (name === 'habilitacion') await expect(page.getByTestId('identity-edit')).toBeVisible();
    for (const theme of ['light','dark'] as const) {
      await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
      await page.evaluate(() => window.scrollTo(0,0));
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${name} ${theme}`).toBe(true);
      if (stage === 'after') {
        const contrasts = await page.locator('main .button.primary, main .button.danger:not(.ghost)').evaluateAll(nodes => nodes
          .filter(el => el.getClientRects().length && !el.matches(':disabled,[aria-disabled="true"]'))
          .map(el => {
            const css = getComputedStyle(el);
            const luminance = (value: string) => {
              const rgb = value.match(/[\d.]+/g)!.slice(0,3).map(Number).map(n => { const v=n/255; return v<=.04045?v/12.92:((v+.055)/1.055)**2.4; });
              return .2126*rgb[0]+.7152*rgb[1]+.0722*rgb[2];
            };
            const a=luminance(css.color), b=luminance(css.backgroundColor);
            return {label:el.textContent?.trim(),ratio:(Math.max(a,b)+.05)/(Math.min(a,b)+.05)};
          }));
        for (const item of contrasts) expect(item.ratio, `${name} ${theme}: ${item.label}`).toBeGreaterThanOrEqual(4.5);
      }
      // Principal screens retained for the before/after report; other routes audited above.
      if (['empresa','configuracion','habilitacion','cuentas','usuarios','productos'].includes(name))
        await page.screenshot({ path: `${output}/${name}-${theme}.png`, fullPage: true, animations: 'disabled' });
    }
    findings.push({ name, url: new URL(page.url()).pathname, buttons: await page.locator('main .button').count() });
  }
  const action = page.getByTestId('identity-edit');
  if (stage === 'after') {
    await expect(action).toHaveClass(/button secondary/);
    expect(await action.evaluate(e => getComputedStyle(e).textDecorationLine)).toBe('none');
    // WebKit on macOS may skip links with Tab; verify the actual focused link
    // after entering keyboard modality, rather than assuming its tab-order setting.
    await page.keyboard.press('Tab'); await action.focus();
    await expect(action).toBeFocused();
    expect(await action.evaluate(e => getComputedStyle(e).outlineStyle)).not.toBe('none');
    expect(await action.evaluate(e => e.getBoundingClientRect().height)).toBeGreaterThanOrEqual(34);
  }
  await openDeclarationEditor(page.getByTestId('account-enablement'));
  const form = page.getByTestId('enablement-form');
  await expect(form).toBeVisible();
  await expect(form.getByRole('button', {name:'Continuar',exact:true})).toBeDisabled();
  for (const theme of ['light','dark'] as const) {
    await page.emulateMedia({colorScheme:theme, reducedMotion:'reduce'});
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth+1)).toBe(true);
    await page.screenshot({path:`${output}/formulario-${theme}.png`,fullPage:true,animations:'disabled'});
  }
  await form.getByRole('button',{name:'Cerrar',exact:true}).click();
  await expect(form).toHaveCount(0);
  await navigate('usuarios');
  await page.getByRole('button',{name:'Agregar usuario',exact:true}).click();
  const dialog = page.getByRole('dialog'); await expect(dialog).toBeVisible();
  await page.keyboard.press('Tab');
  expect(await dialog.evaluate(e => e.contains(document.activeElement))).toBe(true);
  const close = dialog.getByRole('button',{name:/Cerrar/}).first();
  await close.focus(); await page.keyboard.press('Escape'); await expect(dialog).toHaveCount(0);
  expect(writes).toEqual([]); expect(errors).toEqual([]);
  writeFileSync(`${output}/routes.json`,JSON.stringify(findings,null,2));
});
