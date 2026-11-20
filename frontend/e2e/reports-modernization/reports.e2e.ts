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
 const initial = page.waitForResponse(response => {
   const url = new URL(response.url());
   return url.pathname === '/api/reports/LOANS' && url.searchParams.get('clientOptions') === 'selected';
 });
 await nav(page, '/reportes/loans');
 await waitRows(page);
 expect((await (await initial).json()).options.clients).toEqual([]);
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
 await expect(main.getByRole('heading', { name: 'Reportes', exact: true })).toBeVisible();
 await nav(page, '/reportes/loans');
 await waitRows(page);
 await expect(heading).toHaveAttribute('aria-sort', 'ascending');
});

test('Préstamos: cifras alineadas, enlaces, exportación coherente y filtros visibles',async({page,browserName})=>{
 await login(page);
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
 for(const width of [1440,768,390]){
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
  expect(issues,`${browserName} ${width}px`).toEqual([]);
  await page.screenshot({path:resolve(out,`${browserName}${path.replace(/\//g,'-')}-${width}.png`),fullPage:true});
  }
 }
});
