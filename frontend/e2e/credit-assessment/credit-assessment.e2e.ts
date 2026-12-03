import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';

const work = process.env['ONBOARDING_E2E_WORK'];
if (!work?.startsWith('/tmp/algocredito-onboarding-e2e.')) throw new Error('Solo el arnés desechable.');
const { uiOrigin, accounts } = JSON.parse(readFileSync(resolve(work, 'ready.json'), 'utf8')) as {
  uiOrigin: string;
  accounts: Record<string, {
    tenantId: string; username: string; password: string;
    accounts160: { clientId: string; loan: { loanNumber: string } };
  }>;
};
if (new URL(uiOrigin).hostname !== '127.0.0.1') throw new Error('Solo UI de loopback.');

test('conserva escenarios y versiones de evaluación sin persistencia en el navegador', async ({ page }, info) => {
  const account = accounts[info.project.name];
  const database = new URL(process.env['APP_E2E_DISPOSABLE_DATABASE_URL'] ?? '');
  if (database.hostname !== '127.0.0.1' || database.pathname !== '/onboarding_e2e_test') {
    throw new Error('Solo la base desechable de este arnés.');
  }
  const client = new pg.Client({ connectionString: database.href });
  await client.connect();
  const productId = randomUUID();
  try {
    await client.query(`INSERT INTO loan_products
      (id,tenant_id,name,minimum_amount,maximum_amount,annual_interest_rate,calculation_method,
       minimum_installments,maximum_installments,allowed_frequencies,created_by,updated_by)
      SELECT $1,tenant_id,'Crédito evaluación sintético',100,100000,24,'FRENCH_AMORTIZATION',
        1,60,ARRAY['MONTHLY','WEEKLY']::text[],user_id,user_id
      FROM memberships WHERE tenant_id=$2 AND role='OWNER'`, [productId, account.tenantId]);
  } finally {
    await client.end();
  }

  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1'
    ? route.continue() : route.abort());
  const simulationUrl = /\/api\/loans\/simulate$/;
  let simulations = 0;
  let reads = 0;
  let creations = 0;
  page.on('request', request => {
    const pathname = new URL(request.url()).pathname;
    if (simulationUrl.test(pathname)) simulations++;
    if (pathname === '/api/clients/' + account.accounts160.clientId + '/loans') reads++;
    if (pathname === '/api/loans' && request.method() === 'POST') creations++;
  });
  await page.goto(uiOrigin + '/acceso');
  await page.getByLabel(/Correo electrónico o usuario/i).fill(account.username);
  await page.locator('input[name="password"]').fill(account.password);
  await page.getByRole('button', { name: /Iniciar sesión/i }).click();
  await page.waitForURL(/\/inicio/);
  await page.goto(uiOrigin + '/prestamos?clientId=' + account.accounts160.clientId);
  const form = page.getByRole('dialog', { name: 'Crear préstamo' });
  await expect(form).toBeVisible();
  await form.getByLabel('Producto de préstamo').selectOption(productId);
  await form.getByLabel('Capital a prestar').fill('12000');
  const response = page.waitForResponse(result => simulationUrl.test(result.url()) && result.ok());
  await form.getByLabel('Número de cuotas').fill('6');
  const baseline = await (await response).json() as { firstPaymentDate: string; operationalDate: string };
  const comparison = form.getByRole('region', { name: 'Simulación y escenarios' });
  await comparison.getByRole('button', { name: 'Añadir a comparación' }).click();
  await expect(comparison.getByRole('table')).toContainText('6 cuotas');

  const updated = page.waitForResponse(result => simulationUrl.test(result.url()) && result.ok()
    && result.request().postDataJSON().frequency === 'WEEKLY');
  await form.getByLabel('Tasa anual aplicada').fill('30');
  await form.getByLabel('Frecuencia').selectOption('WEEKLY');
  const weekly = await (await updated).json() as { firstPaymentDate: string; annualInterestRate: number };
  expect(weekly.annualInterestRate).toBe(30);
  await comparison.getByRole('button', { name: 'Añadir a comparación' }).click();
  await expect(comparison.getByRole('table')).toContainText('30 % anual');
  await expect(comparison.getByRole('table').getByRole('row')).toHaveCount(3);

  await form.getByRole('button', { name: 'Evaluar capacidad de pago' }).click();
  const assessment = form.getByRole('region', { name: 'Capacidad de pago' });
  expect(reads).toBe(0);
  await assessment.getByRole('button', { name: 'Consultar préstamos' }).click();
  await expect(assessment.getByRole('link', { name: new RegExp(account.accounts160.loan.loanNumber) })).toBeVisible();
  expect(reads).toBe(1);

  await expect(assessment.getByText('Completa ingresos, gastos', { exact: false })).toBeVisible();
  const pendingSimulationCount = simulations;
  for (const [index, amount] of ['2500', '1800', '500'].entries()) {
    await assessment.getByLabel('Importe mensual, partida ' + (index + 1)).fill(amount);
  }
  await assessment.getByRole('button', { name: 'Agregar partida' }).click();
  await assessment.getByLabel('Importe mensual, partida 4').fill('100');
  const sources = assessment.getByLabel('Fuentes consultadas');
  await sources.fill('Constancia sintética de ingresos');
  await sources.press('Enter');
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await assessment.getByLabel('Fecha de revisión').fill('2000-01-01');
  await expect(assessment.getByText('Verifica los datos para la fecha operativa', { exact: false })).toBeVisible();
  await assessment.getByLabel('Fecha de revisión').fill(baseline.operationalDate);
  await form.getByLabel('Primera cuota *').fill(baseline.firstPaymentDate);
  await expect(assessment.getByText('La comparación requiere', { exact: false })).toBeVisible();
  await form.getByLabel('Primera cuota *').fill(weekly.firstPaymentDate);
  await expect(assessment.getByText('es insuficiente para cubrir', { exact: false })).toBeVisible();

  for (const [index, [kind, amount]] of [['income', '22000'], ['expenses', '0'], ['obligations', '0']].entries()) {
    const part = 5 + index;
    await assessment.getByRole('button', { name: 'Agregar partida' }).click();
    await assessment.getByLabel('Rubro, partida ' + part).selectOption(kind);
    await assessment.getByLabel('Moneda, partida ' + part).fill('USD');
    await assessment.getByLabel('Importe mensual, partida ' + part).fill(amount);
  }
  await expect(assessment.getByRole('rowheader', { name: 'USD' })).toBeVisible();
  await expect(assessment.getByText('es insuficiente para cubrir', { exact: false })).toBeVisible();
  await form.getByRole('button', { name: 'Ocultar evaluación crediticia' }).click();
  await expect(assessment).toBeHidden();
  await form.getByRole('button', { name: 'Evaluar capacidad de pago' }).click();
  await expect(assessment.getByLabel('Importe mensual, partida 7')).toHaveValue('0');
  await expect(assessment.getByLabel('Fuentes consultadas')).toHaveValue('Constancia sintética de ingresos');
  expect(simulations).toBe(pendingSimulationCount);
  const download = page.waitForEvent('download');
  await assessment.getByRole('button', { name: 'Descargar evaluación' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('evaluacion-crediticia.txt');
  const exported = readFileSync((await file.path())!, 'utf8');
  expect(exported).toContain('Disponible (ingresos − gastos − obligaciones) · DOP 100.00');
  expect(exported).toContain('Disponible (ingresos − gastos − obligaciones) · USD 22000.00');
  const layout = await form.evaluate(element => {
    const boundary = element.getBoundingClientRect();
    const escaping = [...element.querySelectorAll<HTMLElement>('*')].filter(child =>
      !child.closest('.table-wrap') && child.getBoundingClientRect().right > boundary.right + 1
    ).map(child => ({ tag: child.tagName, classes: child.className, id: child.id, width: child.clientWidth }));
    return { overflow: element.scrollWidth - element.clientWidth, escaping: escaping.slice(0, 8) };
  });
  expect(layout.overflow, JSON.stringify(layout)).toBeLessThanOrEqual(1);

  expect(await page.evaluate(() => JSON.stringify({ localStorage, sessionStorage }))).not.toContain('Constancia sintética de ingresos');
  expect(creations).toBe(0);
  await comparison.getByRole('button', { name: 'Seleccionar', exact: true }).click();
  await form.getByLabel('Guardar evaluación con la solicitud').check();
  await form.getByLabel('Motivo de la evaluación').fill('Alta con presupuesto verificado');
  await form.getByLabel('Motivo de la tasa pactada').fill('Condiciones de crédito sintéticas');
  await form.getByRole('button', { name: 'Crear solicitud de préstamo' }).click();
  const createResponse = page.waitForResponse(result => /\/api\/loans$/.test(result.url())
    && result.request().method() === 'POST');
  await page.getByRole('alertdialog').getByRole('button', { name: 'Crear préstamo' }).click();
  const created = await createResponse;
  expect(created.status()).toBe(201);
  const { id: loanId, loanNumber } = await created.json() as { id: string; loanNumber: string };
  expect(creations).toBe(1);

  await page.goto(uiOrigin + '/clientes/' + account.accounts160.clientId);
  await page.getByRole('tab', { name: /^Préstamos/ }).click();
  await page.getByRole('link', { name: 'Abrir préstamo ' + loanNumber }).click();
  await expect(page).toHaveURL(new RegExp('/prestamos/' + loanId));
  await page.getByRole('tab', { name: /^Evaluación/ }).click();
  const history = page.getByRole('region', { name: 'Evaluación crediticia' });
  await expect(history.getByRole('heading', { name: 'Versión 1', exact: true })).toBeVisible();
  await expect(history.getByText('Alta con presupuesto verificado')).toBeVisible();
  await expect(history.getByRole('heading', { name: 'Escenarios guardados' })).toBeVisible();
  await expect(history.getByRole('article').filter({ hasText: '30 % anual' })).toContainText('Seleccionado');

  await history.getByRole('button', { name: 'Nueva versión' }).click();
  await history.getByLabel('Motivo de la evaluación').fill('Se corrigió el ingreso declarado');
  await history.getByLabel('Importe mensual, partida 1').fill('4000');
  await history.getByRole('button', { name: 'Guardar versión' }).click();
  await expect(history.getByText('Versión 2 guardada en el expediente.', { exact: true })).toBeVisible();
  await history.getByLabel('Comparar versión 2 con').selectOption({ label: 'Versión 1' });
  const versions = history.getByRole('table', { name: 'Disponibilidad en las dos versiones' });
  await expect(versions.getByRole('row', { name: /DOP/ })).toContainText('1,600.00');
  await expect(versions.getByRole('row', { name: /DOP/ })).toContainText('100.00');

  await page.reload();
  await expect(history.getByRole('heading', { name: 'Versión 2', exact: true })).toBeVisible();
  await history.getByLabel('Versión consultada').selectOption({ label: await history.getByRole('option', { name: /^Versión 1 ·/ }).textContent() ?? '' });
  await expect(history.getByRole('heading', { name: 'Versión 1', exact: true })).toBeVisible();
  await expect(history.getByText('Alta con presupuesto verificado')).toBeVisible();
});

test('trae el sueldo del perfil y conserva el importe histórico de la solicitud', async ({ page }, info) => {
  test.skip(process.env['LOCAL_UI_CLIENT_INCOME'] !== '1', 'Requiere el candidato local 215.');
  const account = accounts[info.project.name];
  const database = new URL(process.env['APP_E2E_DISPOSABLE_DATABASE_URL'] ?? '');
  if (database.hostname !== '127.0.0.1' || database.pathname !== '/onboarding_e2e_test') {
    throw new Error('Solo la base desechable de este arnés.');
  }
  const db = new pg.Client({ connectionString: database.href });
  const productId = randomUUID();
  const clientId = account.accounts160.clientId;
  await db.connect();
  try {
    await db.query(`INSERT INTO loan_products
      (id,tenant_id,name,minimum_amount,maximum_amount,annual_interest_rate,calculation_method,
       minimum_installments,maximum_installments,allowed_frequencies,created_by,updated_by)
      SELECT $1,tenant_id,'Crédito con sueldo de perfil',100,100000,24,'FRENCH_AMORTIZATION',
        1,60,ARRAY['MONTHLY']::text[],user_id,user_id
      FROM memberships WHERE tenant_id=$2 AND role='OWNER'`, [productId, account.tenantId]);
  } finally { await db.end(); }

  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1'
    ? route.continue() : route.abort());
  await page.goto(uiOrigin + '/acceso');
  await page.getByLabel(/Correo electrónico o usuario/i).fill(account.username);
  await page.locator('input[name="password"]').fill(account.password);
  await page.getByRole('button', { name: /Iniciar sesión/i }).click();
  await page.waitForURL(/\/inicio/);
  const profile = page.getByRole('region', { name: 'Ingresos', exact: true });
  const incomePath = '/api/clients/' + clientId + '/income';
  async function changeSalary(amount: string) {
    await profile.getByRole('button', { name: /Registrar sueldo|Actualizar sueldo/ }).click();
    await profile.getByLabel('Sueldo neto').fill(amount);
    await profile.getByLabel('Moneda').fill('DOP');
    await profile.getByLabel('Frecuencia').selectOption('SEMIMONTHLY');
    await profile.getByLabel('Motivo del registro').fill('Actualización sintética de sueldo');
    const saved = page.waitForResponse(response => new URL(response.url()).pathname === incomePath
      && response.request().method() === 'POST');
    await profile.getByRole('button', { name: 'Guardar sueldo' }).click();
    expect((await saved).status()).toBe(201);
    await expect(profile.getByRole('status')).toHaveText('Ingreso actualizado.');
  }
  await page.goto(uiOrigin + '/clientes/' + clientId);
  await expect(profile).toContainText('Sin registrar');
  await changeSalary('25000');
  await expect(profile).toContainText('50,000');

  await page.goto(uiOrigin + '/prestamos?clientId=' + clientId);
  const form = page.getByRole('dialog', { name: 'Crear préstamo' });
  await form.getByLabel('Producto de préstamo').selectOption(productId);
  await form.getByLabel('Capital a prestar').fill('12000');
  const simulated = page.waitForResponse(response => /\/api\/loans\/simulate$/.test(response.url()) && response.ok());
  await form.getByLabel('Número de cuotas').fill('6');
  const { operationalDate, firstPaymentDate } = await (await simulated).json();
  await form.getByLabel('Primera cuota *').fill(firstPaymentDate);
  await form.getByRole('button', { name: 'Evaluar capacidad de pago' }).click();
  const assessment = form.getByRole('region', { name: 'Capacidad de pago' });
  const salary = assessment.getByTestId('assessment-profile-income');
  await expect(salary).toContainText('25,000');
  await expect(salary).toContainText('50,000');
  await expect(salary.locator('input')).toHaveCount(0);
  await expect(assessment.locator('select option[value="income"]')).toHaveCount(0);
  await assessment.getByLabel('Importe mensual, partida 1').fill('5000');
  await assessment.getByLabel('Importe mensual, partida 2').fill('2000');
  await assessment.getByLabel('Fuentes consultadas').fill('Presupuesto sintético');
  await assessment.getByLabel('Fecha de revisión').fill(operationalDate);

  await form.getByLabel('Guardar evaluación con la solicitud').check();
  await form.getByLabel('Motivo de la evaluación').fill('Evaluación con sueldo del perfil');
  await form.getByRole('button', { name: 'Crear solicitud de préstamo' }).click();
  const saving = page.waitForResponse(response => /\/api\/loans$/.test(response.url()) && response.request().method() === 'POST');
  await page.getByRole('alertdialog').getByRole('button', { name: 'Crear préstamo' }).click();
  const saved = await saving;
  expect(saved.status()).toBe(201);
  const payload = saved.request().postDataJSON().creditAssessment;
  expect(payload.profileIncomeRef).toEqual({ clientId, version: 1 });
  expect(payload.entries.some((entry: { kind: string }) => entry.kind === 'income')).toBe(false);
  const { id: loanId } = await saved.json();

  await page.goto(uiOrigin + '/clientes/' + clientId);
  await changeSalary('31000');
  await expect(profile).toContainText('62,000');
  await profile.getByText('Historial reciente de sueldos').click();
  await expect(profile).toContainText('25,000');

  await page.goto(uiOrigin + '/prestamos/' + loanId);
  await page.getByRole('tab', { name: /^Evaluación/ }).click();
  const history = page.getByRole('region', { name: 'Evaluación crediticia' });
  await expect(history.getByRole('heading', { name: 'Versión 1', exact: true })).toBeVisible();
  await expect(history).toContainText('50,000');
  await expect(history).not.toContainText('62,000');
});
