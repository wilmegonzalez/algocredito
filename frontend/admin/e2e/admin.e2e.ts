import { expect, test } from '@playwright/test';
import pg from 'pg';
import { accounts, fixture, login, nextCode, noHorizontalOverflow, openNav } from './helpers';

test('superadministrador: login con MFA, módulos reales, temas y responsive', async ({ page }, info) => {
  await page.goto('/login');
  await page.locator('main').getByLabel('Correo').fill(accounts(info).super.email);
  await page.locator('main').getByLabel('Contraseña').fill('Contraseña-Incorrecta-1!');
  await page.locator('main').getByRole('button', { name: 'Continuar' }).click();
  await expect(page.getByRole('alert')).toContainText('Credenciales inválidas');
  await login(page, accounts(info).super);
  await expect(page.locator('main').getByText('Empresas', { exact: true }).first()).toBeVisible();
  await noHorizontalOverflow(page);
  const modules: Array<[string, string]> = [['Empresas', 'Empresas'], ['Usuarios', 'Usuarios'], ['Períodos de prueba', 'Períodos de prueba'],
    ['Suscripciones', 'Suscripciones y planes'], ['Solicitudes', 'Solicitudes administrativas'], ['Instituciones representadas', 'Instituciones representadas'],
    ['Seguridad', 'Seguridad'], ['Auditoría', 'Auditoría'], ['Estado de plataforma', 'Estado de plataforma'], ['Configuración', 'Configuración']];
  for (const [link, heading] of modules) {
    await openNav(page, link);
    await expect(page.getByRole('heading', { level: 1, name: heading, exact: true })).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
    await noHorizontalOverflow(page);
    const filters=page.locator('main form.filters');
    if (await filters.count()) {
      const positions=await filters.first().evaluate(form=>[...form.querySelectorAll('input:not([type="checkbox"]),select,button[type="submit"]')].map(el=>{
        const r=el.getBoundingClientRect();return {left:r.left,top:r.top,bottom:r.bottom,height:r.height};
      }));
      expect(positions.every(p=>Math.abs(p.height-42)<1), 'controles con altura uniforme').toBeTruthy();
      if (info.project.name.endsWith('desktop')) {
        expect(Math.max(...positions.map(p=>p.bottom))-Math.min(...positions.map(p=>p.bottom)), 'filtros y botón alineados').toBeLessThanOrEqual(1);
      }
      await filters.first().screenshot({path:info.outputPath(`filters-${link}.png`),animations:'disabled'});
    }
    if(link==='Solicitudes') {
      const check=await page.getByRole('checkbox',{name:'Solo mías'}).boundingBox();
      expect(check!.width).toBeLessThanOrEqual(20);expect(check!.height).toBeLessThanOrEqual(20);
      await page.getByRole('checkbox',{name:'Solo mías'}).check();
      await expect(page.getByRole('checkbox',{name:'Solo mías'})).toBeChecked();
    }
    if(link==='Seguridad') {
      const actions=page.locator('.admin-actions').first();
      const layout=await actions.evaluate(el=>({width:el.clientWidth,scroll:el.scrollWidth,heights:[...el.querySelectorAll('button')].map(b=>b.getBoundingClientRect().top)}));
      expect(layout.scroll).toBeLessThanOrEqual(layout.width+1);
      expect(Math.max(...layout.heights)-Math.min(...layout.heights)).toBeLessThanOrEqual(1);
      await actions.screenshot({path:info.outputPath('security-actions.png'),animations:'disabled'});
    }
    await page.screenshot({path:info.outputPath(`module-${link}.png`),fullPage:true,animations:'disabled'});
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
    await page.screenshot({ path: info.outputPath(`tenant-${theme}.png`), fullPage: true, animations: 'disabled' });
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
  await supportPage.getByRole('button', { name: 'Solicitar restablecimiento del autenticador' }).click();
  await supportPage.getByLabel('Motivo (queda en la auditoría)').fill(`Usuaria perdió su teléfono; ticket E2E ${info.project.name}`);
  await supportPage.getByRole('button', { name: 'Crear solicitud' }).click();
  await expect(supportPage.getByRole('heading', { level: 1, name: 'Restablecimiento del autenticador', exact: true })).toBeVisible();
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
  await expect(securityPage.getByText('Videollamada con documento', { exact: false })).toBeVisible();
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
  await reauth.getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(securityPage.locator('adm-status').first()).toContainText('Ejecutada');
  await expect(securityPage.getByText('Llaves de acceso revocadas', { exact: false })).toBeVisible();
  await noHorizontalOverflow(securityPage);
  await securityPage.screenshot({ path: info.outputPath('request-executed.png'), fullPage: true, animations: 'disabled' });
});

// Casos de presentación poco frecuentes: transporte simulado solo para llenar los
// campos; la navegación, login y matriz operativa superior siguen contra el API real.
test('presentación: códigos poblados, textos libres y detalles legibles', async ({ page }, info) => {
  await login(page, accounts(info).super);
  await page.route(`**/admin-api/users/${fixture.userId}`, async route => {
    const response = await route.fetch();
    const user = await response.json();
    await route.fulfill({json:{...user,
      sessions:['LEGACY','PASSWORD','PASSWORD_TOTP','PASSWORD_RECOVERY_CODE','PASSKEY'].map((authMethod,i)=>({id:`sesion-${i}`,issuedAt:'2026-10-31T12:00:00Z',authMethod,revokedAt:'2026-10-31T13:00:00Z',revokedReason:'MFA_FACTOR_REPLACED',deviceName:'Equipo de oficina',ip:'127.0.0.1'})),
      accessEvents:[{action:'PASSKEY_LOGIN_SUCCESS',createdAt:'2026-10-31T12:00:00Z',ip:null}],
      recoveries:[{id:'recuperacion-presentacion',initiatedBy:'PLATFORM_ADMIN',createdAt:'2026-10-31T12:00:00Z',deliveryStatus:'SPOOLED',usedAt:null,invalidatedReason:null,expiresAt:'2026-10-31T13:00:00Z'}]
    }});
  });
  await page.goto(`/usuarios/${fixture.userId}`);
  await expect(page.getByRole('cell',{name:'Contraseña y código de recuperación',exact:true})).toBeVisible();
  await expect(page.getByRole('cell',{name:'Revocada · Autenticador reemplazado',exact:true}).first()).toBeVisible();
  await expect(page.getByText('Guardado en el buzón de pruebas',{exact:false})).toBeVisible();
  for(const method of ['Acceso anterior','Contraseña','Contraseña y código autenticador','Llave de acceso']) await expect(page.getByRole('cell',{name:method,exact:true})).toBeVisible();
  await expect(page.locator('main')).not.toContainText('PASSWORD_RECOVERY_CODE');
  await expect(page.locator('main')).not.toContainText('MFA_FACTOR_REPLACED');
  await expect(page.locator('main')).not.toContainText('SPOOLED');
  await noHorizontalOverflow(page);
  await page.screenshot({path:info.outputPath('user-codes-translated.png'),fullPage:true,animations:'disabled'});

  const requestId='f3780ba2-ce2f-40d6-8106-42f149932574';
  const note='REVISIÓN MANUAL Solicitada por María';
  await page.route(`**/admin-api/requests/${requestId}`, route=>route.fulfill({json:{
    id:requestId,type:'TRIAL_EXTEND',status:'EXECUTED',tenantName:'Empresa de presentación',tenantId:fixture.tenantId,
    requestedByName:'Persona solicitante',requestedAt:'2026-10-31T12:00:00Z',reason:note,version:2,
    payload:{days:7},executionResult:{tenantStatus:'ACTIVE',trialEndsAt:'2026-11-07T12:00:00Z',suspendedAt:null},
    events:[],capabilities:{canReview:false,canVerifyIdentity:false,canProvideInfo:false,canCancel:false,canExecute:false}
  }}));
  await page.goto(`/solicitudes/${requestId}`);
  await expect(page.locator('adm-record-fields dt').filter({hasText:/^Estado de la empresa$/})).toBeVisible();
  await expect(page.locator('adm-record-fields dt').filter({hasText:/^Fin de la prueba$/})).toBeVisible();
  await expect(page.getByText(note,{exact:true})).toBeVisible();
  await expect(page.locator('main')).not.toContainText('tenantStatus');
  await expect(page.locator('main')).not.toContainText('trialEndsAt');
  const layout=await page.locator('adm-record-fields').evaluateAll(nodes=>nodes.map(n=>{
    const terms=[...n.querySelectorAll('dt')].map(el=>el.getBoundingClientRect());
    const values=[...n.querySelectorAll('dd')].map(el=>el.getBoundingClientRect());
    return terms.every((r,i)=>r.right<=values[i]!.left || r.bottom<=values[i]!.top+1);
  }));
  expect(layout.every(Boolean),'campos de detalle sin solaparse').toBeTruthy();
  const detailWidths=await page.locator('adm-record-fields').evaluateAll(nodes=>nodes.map(n=>n.getBoundingClientRect().width));
  expect(detailWidths.every(width=>width>=250),'datos con espacio legible, sin columnas comprimidas').toBeTruthy();
  await noHorizontalOverflow(page);
  await page.screenshot({path:info.outputPath('request-fields-aligned.png'),fullPage:true,animations:'disabled'});

  await page.route(`**/admin-api/tenants/${fixture.tenantId}/subscription`, route=>route.fulfill({json:{
    tenantId:fixture.tenantId,notice:'Consulta de presentación',authority:'ALGOBACK',
    subscription:{status:'TRIALING',billingAuthority:'LOCAL_LEGACY',billingCycle:'MONTHLY',autoRenew:false},
    entitlement:{planName:'PLAN_PREFERENTE_PERSONALIZADO',currency:'DOP',enabledModules:['loans','cash'],futureField:'FUTURE_INTERNAL_CODE'}
  }}));
  await page.goto(`/suscripciones?tenant=${fixture.tenantId}`);
  await expect(page.getByText('PLAN_PREFERENTE_PERSONALIZADO',{exact:true})).toBeVisible();
  await expect(page.getByRole('definition').filter({hasText:'Sin descripción disponible'})).toBeVisible();
  await expect(page.getByText('FUTURE_INTERNAL_CODE',{exact:false})).not.toBeVisible();
  await page.getByText('Ver referencia técnica',{exact:true}).click();
  await expect(page.getByText('futureField: FUTURE_INTERNAL_CODE',{exact:true})).toBeVisible();
  await noHorizontalOverflow(page);
});
