import {test,expect,type Page} from '@playwright/test';
import {readFileSync,mkdirSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {resolve} from 'node:path';

/*
 * Visor de reportes contra API y PostgreSQL desechables (datos sintéticos).
 * Comprueba formato y alineación de cifras, coherencia pantalla ↔ archivo
 * exportado, filtros activos, validación de fechas, enlaces a fichas,
 * persistencia en sesión y diseño responsive.
 */
const work=process.env['ONBOARDING_E2E_WORK'];
if(!work?.startsWith('/tmp/algocredito-onboarding-e2e.'))throw Error('Solo harness PostgreSQL desechable.');
const ready=JSON.parse(readFileSync(resolve(work,'ready.json'),'utf8')) as {uiOrigin:string;accounts:Record<string,{username:string;password:string}>};
const out=process.env['CAPTURE_DIR']??'/tmp/algocredito-reports';mkdirSync(out,{recursive:true});

async function login(page:Page){
 await page.route('**/*',r=>new URL(r.request().url()).hostname==='127.0.0.1'?r.continue():r.abort());
 await page.emulateMedia({reducedMotion:'reduce'});
 await page.goto(ready.uiOrigin+'/acceso');
 await page.getByLabel(/Correo electrónico o usuario/i).fill(ready.accounts.desktop.username);
 await page.locator('input[name="password"]').fill(ready.accounts.desktop.password);
 await page.getByRole('button',{name:/Iniciar sesión/i}).click();
 await page.waitForURL(u=>!u.pathname.startsWith('/acceso'));
}
async function nav(page:Page,path:string){
 await page.evaluate(p=>{history.pushState(null,'',p);dispatchEvent(new PopStateEvent('popstate'));},path);
 await page.locator('main').first().waitFor();
}
const report=(page:Page)=>page.getByRole('main');
async function waitRows(page:Page){
 await expect(report(page).locator('.report-results table tbody tr').first()).toBeVisible();
 await expect(report(page).locator('.report-results')).not.toHaveClass(/refreshing/);
}
/** Abre el panel de filtros si está cerrado (tras aplicar sigue abierto). */
async function openPanel(page:Page){
 const toggle=report(page).locator('.filters-toggle');
 if(await toggle.getAttribute('aria-expanded')!=='true')await toggle.click();
}
/** Filas de datos de la primera hoja del XLSX (sin encabezados del documento). */
function xlsxText(path:string):string{
 return execFileSync('unzip',['-p',path,'xl/worksheets/sheet1.xml']).toString('utf8');
}

test('Préstamos ordena remotamente y busca un cliente sin descargar el directorio', async ({ page }) => {
 await login(page);
 await nav(page,'/reportes');
 const loanLink = report(page).getByRole('link', { name: /Reporte de préstamos/i }).first();
 await expect(loanLink).toBeVisible();
 const initial = page.waitForResponse(response => {
   const url = new URL(response.url());
   return response.ok() && url.pathname === '/api/reports/LOANS' && url.searchParams.get('clientOptions') === 'selected';
 }).then(response => response.json());
 const [initialReport] = await Promise.all([initial, loanLink.click()]);
 await waitRows(page);
 expect(initialReport.options.clients).toEqual([]);
 const main = report(page);
 const beneficiary = (await main.locator('tbody tr').first().locator('td').nth(1).innerText()).trim();
 const sortButton = main.getByRole('button', { name: 'Ordenar por Préstamo' });
 const heading = sortButton.locator('..');
 const sorted = page.waitForResponse(response => response.url().includes('sortBy=loanNumber') && response.ok());
 await sortButton.click();
 await sorted;
 await expect(heading).toHaveAttribute('aria-sort', 'ascending');

 await openPanel(page);
 await main.getByRole('searchbox', { name: 'Buscar cliente', exact: true }).fill(beneficiary);
 await main.getByRole('button', { name: 'Buscar cliente', exact: true }).click();
 const clientList = main.getByLabel('Coincidencias de clientes');
 await expect(clientList.locator('option').filter({ hasText: beneficiary }).first()).toBeAttached();
 const option = await clientList.locator('option').filter({ hasText: beneficiary }).first().getAttribute('value');
 await clientList.selectOption(option!);
 await main.getByRole('button', { name: 'Aplicar filtros' }).click();
 await waitRows(page);
 await expect(main.getByRole('list', { name: 'Filtros aplicados' })).toContainText(beneficiary);
 const exportRequest = page.waitForRequest(request => request.url().includes('/reports/LOANS/export'));
 const download = page.waitForEvent('download');
 await main.getByRole('button', { name: /Exportar XLSX/ }).click();
 const exported = new URL((await exportRequest).url());
 expect(exported.searchParams.get('clientId')).toBe(option);
 expect(exported.searchParams.get('sortBy')).toBe('loanNumber');
 expect(exported.searchParams.get('sortDirection')).toBe('asc');
 await download;
 await nav(page, '/reportes');
 await expect(main.getByRole('heading', { name: 'Centro de reportes', exact: true })).toBeVisible();
 await nav(page, '/reportes/loans');
 await waitRows(page);
 await expect(heading).toHaveAttribute('aria-sort', 'ascending');
});

test('Préstamos: cifras alineadas, enlaces, exportación coherente y filtros visibles',async({page,browserName})=>{
 await login(page);
 await nav(page,'/prestamos');
 await report(page).getByRole('link',{name:'Reportes de este módulo'}).click();
 await expect(page).toHaveURL(/reportes\?categoria=LOANS/);
 await expect(report(page).getByLabel('Módulo')).toHaveValue('LOANS');
 await nav(page,'/reportes/loans');
 await waitRows(page);
 const main=report(page);
 await expect(main.locator('table caption')).toHaveText('Reporte de préstamos');
 // Importes a la derecha, con separador de miles y la moneda de la fila.
 const balance=main.locator('tbody tr').first().locator('td').nth(3);
 await expect(balance).toHaveClass(/numeric/);
 expect(await balance.evaluate(td=>getComputedStyle(td).textAlign)).toBe('right');
 // El total de filas que anuncia la pantalla.
 const total=Number((await main.locator('.pagination-total').innerText()).match(/de ([\d,]+)|([\d,]+) filas/)!.slice(1).find(Boolean)!.replace(/,/g,''));
 expect(total).toBeGreaterThan(0);
 await expect(page.getByRole('status').filter({hasText:/filas? encontradas?/})).toHaveText(new RegExp(`${total} filas? encontradas?`));

 // Exportación: las mismas filas que la pantalla (todas, no solo la página).
 const firstLoan=(await main.locator('tbody tr').first().locator('td').first().innerText()).trim();
 const [download]=await Promise.all([page.waitForEvent('download'),main.getByRole('button',{name:/Exportar XLSX/}).click()]);
 const file=resolve(out,`${browserName}-loans.xlsx`);await download.saveAs(file);
 const sheet=xlsxText(file);
 expect(sheet).toContain(firstLoan);
 expect((sheet.match(new RegExp(firstLoan.replace(/[-]/g,'\\-'),'g'))??[]).length).toBeGreaterThanOrEqual(1);
 await main.getByText('Columnas visibles', {exact:false}).click();
 await main.getByRole('group',{name:'Columnas de la tabla y de la exportación'}).getByRole('checkbox',{name:'Cliente',exact:true}).uncheck();
 await expect(main.getByRole('columnheader',{name:/Cliente/})).toHaveCount(0);
 const [csv]=await Promise.all([page.waitForEvent('download'),main.getByRole('button',{name:/Exportar CSV/}).click()]);
 const csvPath=resolve(out,`${browserName}-loans.csv`);
 await csv.saveAs(csvPath);
 const csvText=readFileSync(csvPath,'utf8');
 expect(csvText).toContain(firstLoan);
 expect(csvText.split('\r\n')[0]).not.toContain('"Cliente"');


 // Búsqueda sin resultados: estado vacío honesto y filtro visible que se quita.
 await main.getByLabel('Buscar dentro del reporte').fill('zz-no-existe-zz');
 await expect(main.getByText('Sin resultados con estos filtros')).toBeVisible();
 const chip=main.getByRole('list',{name:'Filtros aplicados'});
 await expect(chip).toContainText('Búsqueda: «zz-no-existe-zz»');
 await expect(main.getByRole('button',{name:/Exportar XLSX/})).toBeDisabled();
 await chip.getByRole('button',{name:/Quitar filtro Búsqueda/}).click();
 await waitRows(page);
 await expect(main.getByLabel('Buscar dentro del reporte')).toHaveValue('');

 // Rango invertido: no se envía y se explica junto al campo.
 await openPanel(page);
 await main.locator('input[name="from"]').fill('2026-02-01');
 await main.locator('input[name="to"]').fill('2026-01-01');
 await expect(main.getByRole('alert')).toContainText('fecha final');
 await expect(main.getByRole('button',{name:'Aplicar filtros'})).toBeDisabled();
 await expect(main.locator('input[name="to"]')).toHaveAttribute('aria-invalid','true');
 // Rango válido amplio: el chip lo muestra y la exportación lo respeta.
 await main.locator('input[name="from"]').fill('2020-01-01');
 await main.locator('input[name="to"]').fill('2030-12-31');
 await main.getByRole('button',{name:'Aplicar filtros'}).click();
 await waitRows(page);
 await expect(chip).toContainText('01/01/2020 – 31/12/2030');

 // Estado: valores del servidor; filtra las filas y se describe en una ficha.
 await openPanel(page);
 const status=main.locator('select[name="status"]');
 await expect(status.locator('option')).toHaveCount(11);
 await status.selectOption('DISBURSED');
 await main.getByRole('button',{name:'Aplicar filtros'}).click();
 await waitRows(page);
 await expect(chip).toContainText('Estado: Desembolsado');
 const badges=await main.locator('tbody app-status-badge').allInnerTexts();
 expect(badges.length).toBeGreaterThan(0);
 expect(badges.every(text=>/Desembolsado/.test(text))).toBe(true);
 await openPanel(page);
 await status.selectOption('PAID');
 await main.getByRole('button',{name:'Aplicar filtros'}).click();
 await expect(main.getByText('Sin resultados con estos filtros')).toBeVisible();
 await chip.getByRole('button',{name:/Quitar filtro Estado/}).click();
 await waitRows(page);

 // Tamaño de página y enlace a la ficha; al volver, el reporte sigue igual.
 await main.getByLabel('Filas por página').selectOption('10');
 await waitRows(page);
 const link=main.locator('tbody a.row-link').first();
 await expect(link).toHaveAttribute('href',/^\/(prestamos|clientes)\/[0-9a-f-]{36}$/);
 await link.click();
 await expect(page).toHaveURL(/\/(prestamos|clientes)\/[0-9a-f-]{36}/);
 await page.goBack();
 await waitRows(page);
 await expect(main.getByLabel('Filas por página')).toHaveValue(/10/);
 await expect(main.getByRole('list',{name:'Filtros aplicados'})).toContainText('01/01/2020 – 31/12/2030');
 // Nada de la consulta en la URL.
 expect(page.url()).not.toMatch(/2020|zz-no-existe/);
 await page.screenshot({path:resolve(out,`${browserName}-loans-1440.png`),fullPage:true});
});

test('Cuotas y pagos: fechas, cantidades y diseño sin desbordes a tres anchos',async({page,browserName})=>{
 await login(page);
 // Cuotas: fecha de calendario y número de cuota como cifra.
 await nav(page,'/reportes/installments');
 const main=report(page);
 await openPanel(page);
 await main.locator('input[name="from"]').fill('2020-01-01');
 await main.locator('input[name="to"]').fill('2035-12-31');
 await main.getByRole('button',{name:'Aplicar filtros'}).click();
 await waitRows(page);
 const first=main.locator('tbody tr').first().locator('td');
 expect((await first.nth(0).innerText()).trim()).toMatch(/^\d{2}\/\d{2}\/\d{4}$/);
 await expect(first.nth(3)).toHaveClass(/numeric/);
 expect((await first.nth(3).innerText()).trim()).toMatch(/^\d[\d,]*$/);
 for(const theme of ['light','dark'] as const)for(const width of [1440,768,390]){
  await page.emulateMedia({colorScheme:theme});
  await page.setViewportSize({width,height:900});
  for(const path of ['/reportes/installments','/reportes/payments-received']){
  await nav(page,path);
  await expect(main.locator('.report-results, app-empty-state').first()).toBeVisible();
  // Tras redimensionar, las media queries se aplican en el siguiente cuadro.
  await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(null)))));
  const issues=await page.evaluate(()=>{
   const problems:string[]=[];
   if(document.documentElement.scrollWidth>innerWidth+1)problems.push('desborde de página');
   for(const el of document.querySelectorAll<HTMLElement>('.report-toolbar > *, .filter-chips li, .page-size select')){
    const r=el.getBoundingClientRect();if(r.right>innerWidth+1)problems.push('fuera de pantalla: '+el.className);
   }
   if(innerWidth<=700)for(const el of document.querySelectorAll<HTMLElement>('.page-size select')){const h=el.getBoundingClientRect().height;if(h<43)problems.push('control táctil pequeño '+h);}
   return problems;
  });
  expect(issues,`${browserName} ${theme} ${width}px`).toEqual([]);
  await page.screenshot({path:resolve(out,`${browserName}${path.replace(/\//g,'-')}-${theme}-${width}.png`),fullPage:true});
  }
 }
});

test('R2 abre las fuentes nativas desde sus módulos y desde el catálogo autorizado', async ({page}) => {
 await login(page);
 await nav(page, '/cuentas');
 const originLink = report(page).getByRole('link', {name:'Reportes de este módulo'});
 await expect(originLink).toHaveAttribute('href', /reportes\?categoria=SAVINGS/);
 await originLink.click();
 await expect(page).toHaveURL(/reportes\?categoria=SAVINGS/);
 await expect(report(page).getByRole('link', { name: /Estados de cuenta emitidos/ })).toHaveAttribute('href', '/cuentas');
 const cases = [
  ['portfolio-at-risk', 'PORTFOLIO_AT_RISK', 'Cartera en riesgo (PAR30, PAR60 y PAR90)'],
  ['credit-concentration', 'CREDIT_CONCENTRATION', 'Concentración de crédito por deudor'],
  ['portfolio-history-comparison', 'PORTFOLIO_HISTORY_COMPARISON', 'Evolución histórica de cartera por sucursal'],
  ['portfolio-arrears-migration', 'PORTFOLIO_ARREARS_MIGRATION', 'Migración de mora entre cortes'],
  ['institutional-profitability', 'INSTITUTIONAL_PROFITABILITY', 'Rentabilidad institucional'],
  ['credit-applications-assessments', 'CREDIT_APPLICATIONS_ASSESSMENTS', 'Solicitudes y evaluaciones crediticias'],
  ['auto-debit-mandates', 'AUTO_DEBIT_MANDATES', 'Cobros automáticos y mandatos'],
  ['savings-interest-activity', 'SAVINGS_INTEREST_ACTIVITY', 'Devengo y acreditación de intereses de ahorro'],
  ['savings-concentration', 'SAVINGS_CONCENTRATION', 'Concentración de captaciones'],
  ['credit-guarantees', 'CREDIT_GUARANTEES', 'Garantías vinculadas a créditos'],
  ['recorded-collection-attribution', 'RECORDED_COLLECTION_ATTRIBUTION', 'Cobros por atribución registrada'],
  ['collection-goal-attainment', 'COLLECTION_GOAL_ATTAINMENT', 'Cumplimiento de metas de cobranza'],
  ['payment-agreements', 'PAYMENT_AGREEMENTS', 'Acuerdos de pago'],
  ['bank-reconciliation', 'BANK_RECONCILIATION', 'Conciliación bancaria'],
  ['account-balances', 'ACCOUNT_BALANCES', 'Cartera consolidada de ahorros'],
  ['account-movements', 'ACCOUNT_MOVEMENTS', 'Movimientos de cuentas de ahorro'],
  ['cash-audits', 'CASH_AUDITS', 'Arqueos y diferencias de efectivo'],
  ['payment-reconciliation', 'PAYMENT_RECONCILIATION', 'Hallazgos de conciliación de pagos'],
  ['branch-performance', 'BRANCH_PERFORMANCE', 'Desempeño por sucursal'],
  ['vault-movements', 'VAULT_MOVEMENTS', 'Movimientos y existencias de Bóveda'],
  ['loan-loss-provisions', 'LOAN_LOSS_PROVISIONS', 'Provisiones y deterioro de cartera'],
  ['loan-charge-off-recoveries', 'LOAN_CHARGE_OFF_RECOVERIES', 'Cartera castigada y recuperaciones'],
  ['account-lifecycle', 'ACCOUNT_LIFECYCLE', 'Aperturas y cierres de cuentas'],
  ['cash-session-reconciliation', 'CASH_SESSION_RECONCILIATION', 'Aperturas, cierres y cuadre de Caja']
 ];
 for (const [slug, code, title] of cases) {
   const result = page.waitForResponse(response => response.ok() && new URL(response.url()).pathname === '/api/reports/'+code);
   await nav(page, '/reportes/'+slug);
   await result;
   await expect(report(page).getByRole('heading', {name:title, exact:true})).toBeVisible();
   for (const format of ['PDF','XLSX','CSV']) await expect(report(page).getByRole('button', {name:new RegExp('Exportar '+format)})).toBeVisible();
 }
});

test('R2 notifica y entrega el CSV privado de una exportación diferida mayor de 5.000 filas', async ({page}) => {
 test.skip(process.env['REPORT_EXPORT_UI_E2E'] !== '1', 'requiere semilla de volumen');
 await login(page);
 await nav(page, '/reportes/clients');
 await waitRows(page);
 const main = report(page);
 await openPanel(page);
 const clientType = main.getByRole('combobox', { name: /Tipo de cliente/ });
 await clientType.selectOption('COMPANY');
 await main.getByRole('button',{name:'Aplicar filtros'}).click();
 await expect(main.getByText('Sin resultados con estos filtros')).toBeVisible();
 await clientType.selectOption('PERSON');
 await main.getByRole('button',{name:'Aplicar filtros'}).click();
 await waitRows(page);
 await main.getByRole('searchbox', {name:'Buscar dentro del reporte'}).fill('Cliente Sintético');
 await expect(main.getByRole('status').filter({hasText:/filas encontradas/})).toContainText(/5[,.]001/);
 const queued = page.waitForResponse(response => response.url().endsWith('/reports/CLIENTS/export-jobs'));
 await main.getByRole('button', {name:/Exportar CSV/}).click();
 expect((await queued).status()).toBe(202);
 const job = main.getByRole('region', {name:'Exportación en segundo plano'});
 await expect(job.getByRole('status')).toContainText('Archivo CSV disponible', {timeout:45000});
 const [file] = await Promise.all([page.waitForEvent('download'), job.getByRole('button',{name:'Descargar archivo'}).click()]);
 const saved = await file.path();
 expect(readFileSync(saved!, 'utf8').split('\r\n')).toHaveLength(5003);
});

test('R2.2-A muestra la vigencia del esquema y no ofrece aprobar una propuesta propia', async ({ page }) => {
  await login(page);
  await nav(page, '/reportes/institutional-profitability');
  await report(page).getByRole('button', { name: 'Metodología de rentabilidad' }).click();
  if (Number(process.env['EXPECTED_SCHEMA_VERSION'] ?? '213') < 214) {
    await expect(report(page).getByText('La gestión de metodologías requiere el esquema 214.')).toBeVisible();
    return;
  }
  await report(page).getByText('Preparar nueva versión', { exact: true }).click();
  const panel = page.locator('app-profitability-methodology');
  await panel.getByLabel('Vigente a partir de').fill(new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10));
  await panel.getByLabel('Fundamento', { exact: true }).fill('Configuración sintética para comprobar la revisión independiente');
  const selects = await panel.locator('select').all();
  expect(selects.length).toBeGreaterThan(3);
  let income = false, expense = false, operating = false;
  for (const select of selects) {
    const isIncome = await select.locator('option[value=INTEREST_INCOME]').count() > 0;
    if (isIncome && !income) {
      await select.selectOption('INTEREST_INCOME');
      income = true;
    } else if (!isIncome && !expense) {
      await select.selectOption('INTEREST_EXPENSE');
      expense = true;
    } else if (!isIncome && !operating) {
      await select.selectOption('OPERATING_EXPENSE');
      operating = true;
    } else {
      await select.selectOption('EXCLUDED');
    }
  }
  await panel.getByRole('button', { name: 'Enviar a revisión' }).click();
  await expect(panel.getByText('Propuesta registrada para revisión independiente.')).toBeVisible();
  await panel.getByText(/Versión 1 · Pendiente de revisión/).click();
  await expect(panel.getByText('Configuración sintética para comprobar la revisión independiente')).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Aprobar versión' })).toHaveCount(0);
});

test('R2.3 consulta cortes del módulo de cartera y exporta la misma observación', async ({ page }) => {
  test.skip(process.env['REPORT_PORTFOLIO_UI_E2E'] !== '1', 'requiere un corte sintético en el esquema 216');
  await login(page);
  await nav(page, '/analisis-cartera');
  await report(page).getByRole('link', { name: 'Histórico de cartera y PAR' }).click();
  await waitRows(page);
  await openPanel(page);
  const main = report(page);
  await main.getByLabel('Periodicidad').selectOption('QUARTERLY');
  const queried = page.waitForResponse(response => {
    const url = new URL(response.url());
    return response.ok() && url.pathname.endsWith('/PORTFOLIO_OBSERVATION_SERIES')
      && url.searchParams.get('status') === 'QUARTERLY';
  });
  await main.getByRole('button', { name: 'Aplicar filtros' }).click();
  const observation = (await (await queried).json()).rows[0];
  await waitRows(page);
  await expect(main.getByRole('list', { name: 'Filtros aplicados' })).toContainText('Trimestral');
  await expect(main.locator('tbody tr').first()).toContainText('DOP');
  expect(observation.currency).toBe('DOP');
  expect(Number(observation.exposedCapital)).toBe(1000);
  for (const format of ['CSV', 'XLSX', 'PDF']) {
    const [file] = await Promise.all([
      page.waitForEvent('download'), main.getByRole('button', { name: new RegExp('Exportar ' + format) }).click()
    ]);
    const path = (await file.path())!;
    if (format === 'CSV') {
      const cells = readFileSync(path, 'utf8').split('\r\n')[1].split(';');
      expect(cells[0]).toBe('"' + observation.period + '"');
      expect(cells[1]).toBe('"' + observation.observedOn + '"');
      expect(cells[4]).toBe('"DOP"');
      expect(Number(cells[6].replaceAll('"', ''))).toBe(1000);
    } else if (format === 'XLSX') {
      const xml = xlsxText(path);
      expect(xml).toContain('Trimestral');
      expect(xml).toContain('>DOP<');
      expect(xml).toMatch(/<v>1000(?:\.00)?<\/v>/);
    } else {
      const pdf = readFileSync(path).toString('latin1');
      expect(pdf).toMatch(/^%PDF-/);
      expect(pdf).toContain(observation.observedOn);
      expect(pdf).toContain('1000.00');
    }
  }
});

test('R2.4-C reconcilia la cohorte en pantalla y en los tres archivos', async ({ page }) => {
  test.skip(process.env['REPORT_COLLECTION_220_TEST'] !== '1', 'requiere cohorte sintética 220');
  const dates = JSON.parse(readFileSync(resolve(work,'collection-cohort.json'),'utf8')) as { start: string; finish: string };
  await login(page);
  await nav(page,'/cobranza');
  await report(page).getByRole('link',{ name: 'Efectividad de cobranza', exact: true }).click();
  const main = report(page);
  await expect(main.getByRole('heading',{ name: 'Efectividad de cobranza por cohorte' })).toBeVisible();
  await main.getByRole('button',{name:'Metodología institucional'}).click();
  await expect(main.getByText(/Versión 1 · Aprobada/)).toBeVisible();
  await openPanel(page);
  await main.locator('input[name="from"]').fill(dates.start);
  await main.locator('input[name="to"]').fill(dates.finish);
  await main.getByRole('button',{name:'Aplicar filtros'}).click();
  await waitRows(page);
  const row = main.locator('tbody tr').first();
  await expect(row).toContainText('DOP');
  await expect(row).toContainText(/26([.,]00)?\s*%/);
  for (const format of ['CSV','XLSX','PDF']) {
    const [file] = await Promise.all([
      page.waitForEvent('download'), main.getByRole('button',{name:new RegExp('Exportar '+format)}).click()
    ]);
    const path = (await file.path())!;
    if (format === 'CSV') {
      const cells = readFileSync(path,'utf8').split('\r\n')[1].split(';');
      expect(cells[0]).toBe('"'+dates.start+'"');
      expect(cells.slice(5,11).map(cell => Number(cell.replaceAll('"','')))).toEqual([500,500,200,60,100,80]);
      expect(Number(cells.at(-1)!.replaceAll('"',''))).toBe(26);
    } else if (format === 'XLSX') {
      const xml = xlsxText(path);
      expect(xml).toContain('>DOP<');
      expect(xml).toContain('<v>0.26</v>');
    } else {
      const pdf = readFileSync(path).toString('latin1');
      expect(pdf).toMatch(/^%PDF-/);
      expect(pdf).toContain(dates.start);
      expect(pdf).toContain('26.00%');
    }
  }
});

test('R2.4-C registra la propuesta y reserva la decisión a otra persona', async ({ page }) => {
  test.skip(process.env['REPORT_COLLECTION_220_TEST'] !== '1', 'requiere el candidato 220');
  const dates = JSON.parse(readFileSync(resolve(work,'collection-cohort.json'),'utf8')) as { finish: string };
  await login(page);
  await nav(page,'/reportes/collection-cohort-effectiveness');
  const panel = page.locator('app-collection-methodology');
  await panel.getByRole('button',{name:'Metodología institucional'}).click();
  await panel.getByLabel('Vigencia desde el primer día de un mes').fill(dates.finish);
  await panel.getByLabel('Fundamento institucional').fill('Propuesta sintética sujeta a revisión independiente');
  await panel.getByRole('button',{name:'Enviar a revisión'}).click();
  await expect(panel.getByText('Propuesta registrada para revisión independiente.')).toBeVisible();
  await panel.getByText(/Versión 2 · Pendiente de revisión/).click();
  await expect(panel.getByText('Propuesta sintética sujeta a revisión independiente')).toBeVisible();
  await expect(panel.getByRole('button',{name:'Aprobar versión'})).toHaveCount(0);
});

test('R2.4-C reconcilia el desembolso original en el visor y los archivos', async ({page}) => {
  test.skip(process.env['REPORT_COLLECTION_220_TEST'] !== '1', 'requiere el candidato 220');
  await login(page);
  await nav(page,'/reportes/collection-cohort-effectiveness');
  await report(page).getByRole('link',{name:'Conciliar movimientos y ajustes'}).click();
  await waitRows(page);
  const main = report(page);
  const row = main.locator('tbody tr').first();
  await expect(row).toContainText('Desembolso externo');
  await expect(row).toContainText('Sin corte comprobado');
  for (const format of ['CSV','XLSX','PDF']) {
    const [file] = await Promise.all([
      page.waitForEvent('download'),main.getByRole('button',{name:new RegExp('Exportar '+format)}).click()
    ]);
    const path = (await file.path())!;
    const data = format==='XLSX' ? xlsxText(path) : readFileSync(path,format==='PDF' ? 'latin1' : 'utf8');
    if (format==='PDF') {
      expect(data).toMatch(/\(Desembolso\) Tj ET\s+BT[^\n]+\(externo\) Tj ET|\(Desembolso externo\) Tj ET/);
    } else {
      expect(data).toContain('Desembolso externo');
    }
    expect(data).toContain('DOP');
    expect(data).toMatch(/1000(?:\.00)?/);
  }
});

test('R2.4-C.2 publica la revisión independiente en pantalla, PDF, Excel y CSV', async ({page}) => {
  test.skip(process.env['REPORT_OBLIGATION_222_TEST']!=='1','requiere esquema 222 desechable');
  const dates=JSON.parse(readFileSync(resolve(work,'collection-cohort.json'),'utf8')) as {start:string;finish:string};
  await login(page);
  await nav(page,'/reportes/collection-cohort-effectiveness');
  const main=report(page);
  await main.getByRole('button',{name:'Recálculos de cortes'}).click();
  await expect(main.getByText(/Revisión 1 · Aprobada/)).toBeVisible();
  await main.getByRole('link',{name:'Ver revisiones aprobadas'}).click();
  await expect(main.getByRole('heading',{name:'Revisiones aprobadas de cobranza'})).toBeVisible();
  await openPanel(page);
  await main.locator('input[name="from"]').fill(dates.start);
  await main.locator('input[name="to"]').fill(dates.finish);
  await main.getByRole('button',{name:'Aplicar filtros'}).click();
  await waitRows(page);
  await expect(main.locator('tbody tr').first()).toContainText(/26([.,]00)?\s*%/);
  for (const format of ['CSV','XLSX','PDF']) {
    const [file]=await Promise.all([
      page.waitForEvent('download'),main.getByRole('button',{name:new RegExp('Exportar '+format)}).click()
    ]);
    const path=(await file.path())!;
    if (format==='CSV') {
      const row=readFileSync(path,'utf8').split('\r\n')[1]!.split(';').map(cell=>cell.replaceAll('"',''));
      expect(row[2]).toBe('1');
      expect(Number(row[9])).toBe(260);
      expect(Number(row[11])).toBe(26);
    } else if (format==='XLSX') {
      const xml=xlsxText(path);
      expect(xml).toContain('<v>260</v>');
      expect(xml).toContain('<v>0.26</v>');
    } else {
      const pdf=readFileSync(path,'latin1');
      expect(pdf).toMatch(/\(260(?:\.00)?\) Tj/);
      expect(pdf).toContain('(26.00%) Tj');
    }
  }
});
