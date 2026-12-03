import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

test.use({ actionTimeout: 12_000, navigationTimeout: 20_000 });

/*
 * Cumplimiento C1 con datos sintéticos y backend real: el propietario propone
 * el perfil y su propia designación; no puede aprobar ni confirmarse, y no
 * entra al área confidencial. Otra persona decide. La empresa está en el plan
 * más bajo, sin módulos opcionales: Cumplimiento no depende del plan.
 */
const work = process.env['ONBOARDING_E2E_WORK'];
if (!work?.startsWith('/tmp/algocredito-onboarding-e2e.')) throw new Error('Use el harness desechable.');
const ready = JSON.parse(readFileSync(resolve(work, 'ready.json'), 'utf8')) as {
  uiOrigin: string; accounts: Record<string, { username: string; password: string;
    compliance?: { riskClientId: string; reviewer: { username: string; password: string }; reviewerName: string } }>;
};

const localOnly = (p: Page) => p.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1'
    ? route.continue() : route.abort());

async function login(page: Page, credentials: { username: string; password: string }) {
  await page.goto(`${ready.uiOrigin}/acceso`);
  await page.getByLabel(/Correo electrónico o usuario/i).fill(credentials.username);
  await page.locator('input[name="password"][autocomplete="current-password"]').fill(credentials.password);
  await page.getByRole('button', { name: /Iniciar sesión/i }).click();
  await expect(page).not.toHaveURL(/\/acceso(?:\?|$)/);
}

async function noHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

async function decide(page: Page, button: RegExp, reason: string) {
  await page.getByRole('button', { name: button }).first().click();
  const dialog = page.getByRole('alertdialog');
  await dialog.locator('textarea').fill(reason);
  await dialog.getByRole('button', { name: button }).click();
  await expect(dialog).toBeHidden();
}

test('Cumplimiento: propuesta, separación de funciones y barrera confidencial', async ({ page, browser }, info) => {
  const account = ready.accounts[info.project.name];
  const seed = account.compliance;
  test.skip(!seed, 'Requiere COMPLIANCE_UI_E2E=1');
  if (!seed) return;
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/*', (route) => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());

  // The login lands in Inicio. Let its same-origin requests finish before the
  // explicit navigation so WebKit doesn't report an aborted load as CORS.
  const homeLoaded = Promise.all(['/api/dashboard', '/api/operations/pending-work'].map(path =>
    page.waitForResponse(response => new URL(response.url()).pathname === path && response.ok())));
  await login(page, account);
  await homeLoaded;
  await page.goto(`${ready.uiOrigin}/cumplimiento`);
  await expect(page.getByRole('heading', { name: 'Perfil y políticas' })).toBeVisible();
  await expect(page.getByText('Falta aprobar el perfil').first()).toBeVisible();
  await expect(page.getByText('PROFILE_PENDING')).toHaveCount(0);
  await noHorizontalOverflow(page);

  await test.step('Propietario revisa los requisitos y crea un rol con permisos explícitos', async () => {
    await page.goto(`${ready.uiOrigin}/roles`);
    await page.getByRole('button', { name: 'Nuevo rol' }).click();
    const editor = page.getByRole('dialog', { name: 'Nuevo rol' });
    await editor.getByLabel('Nombre del rol').fill('Gestión institucional sintética');
    await editor.getByLabel('Buscar permiso por nombre o clave').fill('compliance.program.manage');
    const permission = editor.getByRole('checkbox', { name: /compliance\.program\.manage/ });
    await permission.focus();
    await permission.press('Space');
    const required = page.getByRole('alertdialog', { name: 'Añadir permisos requeridos' });
    await expect(required).toContainText('Requerido');
    await expect(required.locator('dd')).toHaveCount(3);
    await required.getByRole('button', { name: 'Cancelar' }).click();
    await expect(permission).not.toBeChecked();

    await permission.click();
    await required.getByRole('button', { name: 'Añadir y continuar' }).click();
    await expect(permission).toBeChecked();
    await editor.getByRole('button', { name: 'Crear rol' }).click();
    const saved = page.waitForResponse(response => new URL(response.url()).pathname === '/api/roles' && response.request().method() === 'POST');
    await page.getByRole('alertdialog').getByRole('button', { name: 'Crear rol' }).click();
    const result = await saved;
    expect(result.status()).toBe(201);
    expect((await result.json()).permissions).toEqual(expect.arrayContaining([
      'compliance.program.manage', 'compliance.view', 'branches.view-all', 'branches.view'
    ]));
    await expect(editor).toBeHidden();

    // Delegar el rol explícito desde su propia ficha, sin registrar una designación.
    await page.getByRole('button', { name: 'Ver 0 usuarios de Gestión institucional sintética' }).click();
    const detail = page.getByRole('dialog', { name: 'Gestión institucional sintética' });
    await detail.getByRole('button', { name: 'Agregar usuarios', exact: true }).click();
    await detail.getByRole('checkbox', { name: 'Seleccionar ' + seed.reviewerName, exact: true }).check();
    await detail.getByRole('button', { name: 'Agregar miembro', exact: true }).click();
    const assigned = page.waitForResponse(response =>
      /\/api\/users\/[^/]+\/roles\/[^/]+$/.test(new URL(response.url()).pathname) && response.request().method() === 'PUT');
    await page.getByRole('alertdialog').getByRole('button', { name: 'Agregar rol', exact: true }).click();
    expect((await assigned).status()).toBe(200);
    await expect(detail.getByRole('table', { name: 'Usuarios asignados' }).getByText(seed.reviewerName, { exact: true })).toBeVisible();
    await detail.getByRole('link', { name: 'Ir a Oficial de cumplimiento' }).click();
    await expect(page).toHaveURL(/seccion=gobierno/);
    await expect(page.getByText('Sin designaciones', { exact: true })).toBeVisible();
  });

  // Perfil: la prestamista no se presume obligada; «Por determinar» es explícito.
  await page.getByRole('tab', { name: /Perfil regulatorio/ }).click();
  await page.getByRole('button', { name: /Proponer el perfil regulatorio/ }).click();
  await page.getByLabel('Tipo de institución').selectOption('PRIVATE_LENDER');
  await page.getByLabel('Condición regulatoria').selectOption('UNDETERMINED');
  await page.getByLabel('Fundamento').fill('La Ley 155-17 no nombra a las prestamistas; pendiente de confirmar con asesoría.');
  await page.getByRole('button', { name: 'Proponer', exact: true }).click();
  await expect(page.getByText('Propusiste este perfil: lo aprueba otra persona.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Aprobar', exact: true })).toHaveCount(0);

  // Designación propia: no hay «Confirmar» para la persona designada.
  await page.getByRole('tab', { name: /Oficial de cumplimiento/ }).click();
  await page.getByRole('button', { name: /Proponer designación/ }).click();
  const designee = page.getByLabel('Persona designada');
  await designee.selectOption({ label: 'Propietario de prueba' });
  await page.getByLabel('Respaldo').fill('Acta sintética de designación del oficial titular.');
  await expect(page.getByText(/Hay .* elegible.* para confirmar esta propuesta/)).toBeVisible();
  await page.getByRole('button', { name: 'Registrar propuesta', exact: true }).click();
  await expect(page.getByText('Eres la persona designada: la confirma otra persona.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Confirmar', exact: true })).toHaveCount(0);
  const evidence = page.locator('details.designation-evidence').first();
  await expect(evidence).not.toHaveAttribute('open', '');
  await evidence.getByText('Evidencias adjuntas', { exact: true }).click();
  await expect(evidence.getByText('Seleccionar archivo', { exact: true })).toBeVisible();
  await expect(evidence.getByText('Sin archivo seleccionado', { exact: true })).toBeVisible();
  await noHorizontalOverflow(page);

  // El propietario, con todos los permisos, no entra al área confidencial.
  await page.getByRole('tab', { name: /Área confidencial/ }).click();
  await expect(page.getByText('Acceso reservado')).toBeVisible();

  // Otra persona decide el perfil y confirma la designación.
  if(process.env['AML_UI_E2E']==='1'){
    await page.goto(`${ready.uiOrigin}/cumplimiento/monitoreo`);
    await expect(page.getByRole('alert')).toContainText('oficial de cumplimiento');
    await expect(page.getByRole('button',{name:'Nueva regla'})).toHaveCount(0);
  }
  const reviewerContext = await browser.newContext({ viewport: page.viewportSize() ?? undefined });
  const reviewer = await reviewerContext.newPage();
  await reviewer.route('**/*', (route) => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  await login(reviewer, seed.reviewer);
  await reviewer.goto(`${ready.uiOrigin}/cumplimiento?seccion=perfil`);
  await decide(reviewer, /^Aprobar$/, 'Revisado: condición por determinar.');
  await expect(reviewer.getByText('Aprobado').first()).toBeVisible();
  await reviewer.getByRole('tab', { name: /Oficial de cumplimiento/ }).click();
  await decide(reviewer, /^Confirmar$/, 'Acta revisada y firmada.');
  await expect(reviewer.getByText('Vigente').first()).toBeVisible();
  await reviewer.getByRole('tab', { name: /Área confidencial/ }).click();
  await expect(reviewer.getByText('Acceso reservado')).toBeVisible();
  await reviewerContext.close();

  // Con la designación confirmada por otra persona, el oficial sí accede.
  if(process.env['AML_UI_E2E']==='1') await page.goto(`${ready.uiOrigin}/cumplimiento`);
  await page.getByRole('tab', { name: /Perfil regulatorio/ }).click();
  await page.getByRole('tab', { name: /Área confidencial/ }).click();
  await expect(page.getByText('Tienes acceso como oficial de cumplimiento designado.')).toBeVisible();
  await page.getByRole('tab', { name: /Conservación/ }).click();
  await expect(page.getByText('Cadena íntegra')).toBeVisible();
  await expect(page.getByText('Designación de oficial confirmada')).toBeVisible();
  await noHorizontalOverflow(page);
  if(process.env['AML_UI_E2E']==='1'){
    await test.step('C4: borrador, simulación local y alcance confidencial',async()=>{
      await page.goto(`${ready.uiOrigin}/cumplimiento/monitoreo`);
      await page.getByRole('tab',{name:'Reglas',exact:true}).click();
      await page.getByRole('button',{name:'Nueva regla'}).click();
      await page.getByLabel('Código',{exact:true}).fill('AML-SAMPLE');
      await page.getByLabel('Nombre de la regla').fill('Efectivo sintético');
      await page.getByLabel('Vigencia desde').fill('2025-06-03');
      await page.getByLabel('Moneda (código de tres letras)').fill('DOP');
      await page.getByLabel('Importe mínimo autorizado').fill('101,23');
      await page.getByLabel('Entrada de caja',{exact:true}).check();
      await page.getByLabel('Fundamento de la regla y referencia de la política').fill('Ejemplo técnico exclusivo de un entorno desechable.');
      await page.getByRole('button',{name:'Guardar borrador'}).click();
      await expect(page.getByText('Versión guardada como borrador.')).toBeVisible();
      await expect(page.getByRole('button',{name:'Aprobar regla'})).toHaveCount(0);
      await page.getByRole('tab',{name:'Procesamiento',exact:true}).click();
      await page.getByLabel('Versión de regla').selectOption({label:'Efectivo sintético · v1 · Borrador'});
      await page.getByLabel('Desde',{exact:true}).fill('2025-06-03');
      await page.getByLabel('Hasta',{exact:true}).fill('2025-06-03');
      await page.getByRole('button',{name:'Programar ejecución'}).click();
      await expect(page.getByText('Ejecución en cola.',{exact:false})).toBeVisible();
      await expect.poll(async()=>{
        await page.getByRole('button',{name:'Actualizar',exact:true}).click();
        return page.getByText('Completada',{exact:true}).count();
      },{timeout:15000}).toBe(1);
      await page.getByRole('button',{name:'Ver resultados'}).click();
      await expect(page.getByRole('heading',{name:'Resultados de la ejecución'})).toBeVisible();
      await expect(page.getByRole('heading', {name:'Sin hallazgos en esta vista'})).toBeVisible();
      await noHorizontalOverflow(page);
    });
  }
  await test.step('El proponente confirma a otra persona y conserva la identidad del designado', async () => {
    await page.goto(`${ready.uiOrigin}/cumplimiento?seccion=gobierno`);
    await page.getByRole('button', { name: 'Proponer designación' }).click();
    await page.getByLabel('Persona designada').selectOption({ label: seed.reviewerName });
    await page.getByLabel('Cargo', { exact: true }).selectOption('ALTERNATE');
    await page.getByLabel('Respaldo').fill('Resolución sintética para el suplente.');
    await page.getByRole('button', { name: 'Registrar propuesta' }).click();
    const proposal = page.locator('article[data-status="PROPOSED"]').filter({ hasText: seed.reviewerName });
    await proposal.getByRole('button', { name: 'Confirmar', exact: true }).click();
    const decision = page.getByRole('alertdialog');
    await expect(decision).toContainText('Estás confirmando una propuesta que registraste.');
    await decision.locator('textarea').fill('Respaldo revisado para una persona distinta.');
    await decision.getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(page.locator('article[data-status="ACTIVE"]').filter({ hasText: seed.reviewerName })).toContainText('Confirmó');
  });
  expect(errors).toEqual([]);
});

test('C2: matriz independiente, evaluación e historial en Cumplimiento', async ({ page, browser }, info) => {
  const account = ready.accounts[info.project.name];
  const seed = account.compliance;
  test.skip(!seed, 'Requiere COMPLIANCE_UI_E2E=1');
  if (!seed) return;
  await localOnly(page);
  const home = page.waitForResponse(response => new URL(response.url()).pathname === '/api/dashboard' && response.ok());
  await login(page, account);
  await home;
  const clientUrl = `${ready.uiOrigin}/cumplimiento/expedientes/${seed.riskClientId}`;
  await page.goto(clientUrl);
  const dossier = page.getByRole('region', { name: 'Debida diligencia y riesgo' });
  await expect(dossier.getByText('Para iniciar una evaluación', {exact:false})).toBeVisible();
  await expect(dossier.getByRole('button', { name: 'Nueva evaluación' })).toHaveCount(0);
  await page.goto(`${ready.uiOrigin}/cumplimiento?seccion=politicas`);
  await page.getByRole('button',{name:'Configurar matriz de riesgos'}).click();
  await page.getByLabel('Título', {exact:true}).fill('Matriz sintética C2');
  await page.getByRole('textbox', { name: 'Resumen', exact: true }).fill('Criterios sintéticos de interfaz');
  const factorLabels = ['Cliente','Producto','Canal','Jurisdicción','Actividad económica'];
  for (const label of factorLabels) {
    await page.getByRole('button', {name:`Agregar opción a ${label}`,exact:true}).click();
    const factor = page.getByRole('group',{name:label,exact:true});
    await factor.getByLabel('Clave').fill('test');
    await factor.getByLabel('Opción', {exact:true}).fill('Opción sintética');
    await factor.getByLabel('Puntos').fill('2');
  }
  await page.getByRole('button',{name:'Agregar banda'}).click();
  const band = page.getByRole('group',{name:'Banda 1',exact:true});
  await band.getByLabel('Hasta puntos').fill('10');
  await band.getByLabel('Riesgo',{exact:true}).selectOption('LOW');
  await band.getByLabel('Debida diligencia').selectOption('STANDARD');
  await band.getByLabel('Días hasta la revisión').fill('17');
  await band.getByLabel('Mínimo de documentos de identidad').fill('0');
  await band.getByLabel('Requisitos del procedimiento').fill('Requisitos sintéticos');
  await page.getByRole('button',{name:'Guardar borrador'}).click();
  await expect(page.getByText('Borrador guardado', {exact:false})).toBeVisible();

  const second = await browser.newContext({viewport:page.viewportSize() ?? undefined});
  try {
    const reviewer = await second.newPage();
    await localOnly(reviewer);
    await login(reviewer, seed.reviewer);
    await reviewer.goto(`${ready.uiOrigin}/cumplimiento?seccion=politicas`);
    await decide(reviewer, /^Aprobar$/, 'Aprobación independiente sintética.');
    await page.goto(clientUrl);
    await dossier.getByRole('button',{name:'Nueva evaluación'}).click();
    for (const label of factorLabels) await dossier.getByLabel(label,{exact:true}).selectOption('test');
    await dossier.getByLabel('Justificación').fill('Descripción de riesgo sintética');
    await dossier.getByRole('button',{name:'Guardar para revisión'}).click();
    await expect(dossier.getByText('Versión 1 · Riesgo Bajo · Pendiente de revisión')).toBeVisible();
    await expect(dossier.getByRole('button',{name:'Aprobar evaluación'})).toHaveCount(0);
    await reviewer.goto(`${ready.uiOrigin}/notificaciones`);
    const reminder = reviewer.getByRole('link', { name: 'Consultar tareas de Cumplimiento' });
    await expect(reminder).toHaveCount(1);
    await expect(reviewer.getByText('Cliente Riesgo', { exact: true })).toHaveCount(0);
    await reminder.click();
    await expect(reviewer.getByText('Revisiones de clientes por atender', { exact: true })).toHaveCount(1);
    await reviewer.goto(clientUrl);
    const review = reviewer.getByRole('region',{name:'Debida diligencia y riesgo'});
    await review.getByText('Versión 1 · Riesgo Bajo · Pendiente de revisión').click();
    await decide(reviewer, /^Aprobar evaluación$/, 'Justificación independiente de C2.');
    await expect(review.getByText('Versión 1 · Riesgo Bajo · Aprobada')).toBeVisible();
    await noHorizontalOverflow(page);
  } finally { await second.close(); }
});

test('C3 verifica sin fuentes configuradas y conserva la distinción de cobertura y PEP', async ({ page },info) => {
  const account=ready.accounts[info.project.name];
  const client=account?.compliance?.riskClientId;
  if(!account || !client) throw new Error('Falta la semilla de cumplimiento.');
  await localOnly(page);
  const home = page.waitForResponse(response => new URL(response.url()).pathname === '/api/dashboard' && response.ok());
  await login(page,account);
  await home;
  await page.goto(`${ready.uiOrigin}/clientes/cumplimiento/${client}?origen=compatibilidad`);
  await expect(page).toHaveURL(new RegExp(`/cumplimiento/expedientes/${client}\\?origen=compatibilidad`));
  await page.getByRole('link',{name:'Ver screening y PEP'}).click();
  await expect(page.getByRole('heading',{name:'Screening y PEP'})).toBeVisible();
  await page.getByRole('button',{name:'Verificar cliente',exact:true}).click();
  await expect(page.getByText('Consulta incompleta').first()).toBeVisible();
  await expect(page.getByText('Sin coincidencias',{exact:true})).toHaveCount(0);
  await page.getByRole('tab',{name:'Fuentes',exact:true}).click();
  await expect(page.getByText('Licencia pendiente')).toBeVisible();
  await page.getByRole('tab',{name:'Personas expuestas políticamente',exact:true}).click();
  await page.getByLabel('Resultado observado').selectOption('PEP');
  await page.getByLabel('Fuente consultada').fill('Evidencia sintética local');
  await page.getByLabel('Justificación',{exact:true}).fill('Verificación manual sintética del expediente.');
  await page.getByRole('button',{name:'Registrar verificación PEP'}).click();
  await expect(page.getByText(/Evidencia sintética local/)).toBeVisible();
  await expect(page.getByRole('button',{name:'Revisar como alta gerencia'})).toHaveCount(0);
  await page.setViewportSize({width:375,height:812});
  await noHorizontalOverflow(page);
});
