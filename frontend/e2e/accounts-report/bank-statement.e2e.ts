import { test, expect, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { openSidebarLink } from '../navigation';

/**
 * Reporte de saldos de Cuentas (2026-11-09) contra la compilación de producción, la API real (DPoP, RLS) y
 * PostgreSQL desechable, sobre la semilla integral 2H (cuentas con depósitos reales). Totales por moneda del
 * resultado filtrado, exportación CSV del mismo conjunto con nombres, el aviso de cierre en una cuenta con saldo y la
 * versión nueva de un producto desde su formulario y el reporte de movimientos del período con su CSV.
 * Capturas con ACCOUNTS_REPORT_DIR.
 */
const work = process.env['ONBOARDING_E2E_WORK'];
if (!work?.startsWith('/tmp/algocredito-onboarding-e2e.')) throw new Error('Use el harness desechable.');
const ready = JSON.parse(readFileSync(resolve(work, 'ready.json'), 'utf8')) as {
  uiOrigin: string;
  accounts: Record<string, { username: string; password: string; accounts160: { approver: { username: string; password: string };
    integration: { accountId: string; accountNumber: string } } }>;
};
const out = process.env['ACCOUNTS_REPORT_DIR'];
const parse = (csv: string) => csv.replace(/^﻿/, '').split('\n').map(line => line.split(';').map(cell => JSON.parse(cell) as string));

async function shot(page: Page, name: string) {
  if (!out) return;
  mkdirSync(out, { recursive: true });
  await page.screenshot({ path: `${out}/${test.info().project.name}-${name}.png`, animations: 'disabled', fullPage: true });
}

let remainingApiRequests = Number.POSITIVE_INFINITY, apiWindowEndsAt = 0;
function trackBudget(target: Page) {
  target.on('response', response => {
    const path = new URL(response.url()).pathname;
    if (!path.startsWith('/api/') || path.startsWith('/api/auth/')) return;
    const remaining = Number(response.headers()['ratelimit-remaining']), reset = Number(response.headers()['ratelimit-reset']);
    if (Number.isFinite(remaining) && Number.isFinite(reset)) { remainingApiRequests = remaining; apiWindowEndsAt = Date.now() + reset * 1000; }
  });
}
async function probeBudget(target: Page) {
  const probe = (await target.request.get(`${ready.uiOrigin}/api/platform/config`)).headers();
  if (Number.isFinite(Number(probe['ratelimit-remaining']))) {
    remainingApiRequests = Number(probe['ratelimit-remaining']); apiWindowEndsAt = Date.now() + Number(probe['ratelimit-reset']) * 1000;
  }
}
async function ensureBudget(target: Page, needed: number) {
  if (remainingApiRequests >= needed) return;
  await target.waitForTimeout(Math.max(0, apiWindowEndsAt - Date.now()) + 1000);
  remainingApiRequests = Number.POSITIVE_INFINITY;
}

test('190 extracto persistente: sugerencia, confirmación independiente y crédito único', async ({ page, browser }) => {
  test.setTimeout(120_000);
  trackBudget(page);
  // El presupuesto real lo dice el servidor: la prueba anterior del archivo ya consumió parte.
  await probeBudget(page);
  const account = ready.accounts[test.info().project.name]!;
  const { integration, approver } = account.accounts160;
  const login = async (target: Page, credentials: { username: string; password: string }) => {
    await target.goto(`${ready.uiOrigin}/acceso`);
    await target.getByLabel(/Correo electrónico o usuario/i).fill(credentials.username);
    await target.locator('input[name="password"][autocomplete="current-password"]').fill(credentials.password);
    await target.getByRole('button', { name: /Iniciar sesión/i }).click();
    await expect(target).not.toHaveURL(/\/acceso(?:\?|$)/);
  };
  // Navegación dentro de la aplicación: cada carga completa renueva la sesión y el límite de autenticación es por dirección.
  const toAccounts = async (target: Page) => {
    const menu = target.getByRole('button', { name: 'Abrir menú', exact: true });
    if (await menu.isVisible()) await menu.click();
    await openSidebarLink(target, /^Cuentas de clientes$/);
  };
  const openAccount = async (target: Page) => {
    await toAccounts(target);
    await target.locator('#accounts-tab-accounts').click();
    await target.getByTestId('accounts-table').locator(`a[href="/cuentas/${integration.accountId}"]`).click();
    await expect(target.getByTestId('account-number')).toContainText(integration.accountNumber);
  };
  await ensureBudget(page, 120);
  await login(page, account);
  const balanceBefore = page.waitForResponse(r => new URL(r.url()).pathname === `/api/accounts/${integration.accountId}` && r.request().method() === 'GET')
    .then(r => r.json());
  await openAccount(page);
  const before = await balanceBefore as { ledgerBalance: string };

  // Registrar no acredita: queda en tránsito, fuera del saldo, y quien lo registró no lo confirma.
  const section = page.getByTestId('account-bank-deposits');
  const context = page.waitForResponse(r => new URL(r.url()).pathname.endsWith('/bank-deposits/context'));
  await section.getByTestId('bank-deposit-new-transfer').click();
  await context;
  const form = section.getByTestId('bank-deposit-form');
  await form.getByTestId('bank-deposit-amount').fill('350.00');
  await form.getByTestId('bank-deposit-reference').fill(`E2E-${test.info().project.name}-${Date.now()}`);
  await form.getByTestId('bank-deposit-payer').fill('Lucía Ahorro');
  expect(await section.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await shot(page, 'deposito-bancario-registro');
  const registered = page.waitForResponse(r => new URL(r.url()).pathname === `/api/accounts/${integration.accountId}/bank-deposits`
    && r.request().method() === 'POST').then(r => r.json());
  await form.getByTestId('bank-deposit-submit').click();
  const registeredBody = await registered as { id: string; status: string; bankAccountId:string; valueDate:string; bankReference:string };
  expect(registeredBody.status).toBe('RECEIVED');
  await expect(section.getByTestId('bank-deposits-in-transit')).toContainText('350.00');
  const row = section.getByTestId('bank-deposit-row').first();
  await expect(row).toContainText('En tránsito: por confirmar');
  await expect(row).toContainText('Lo registraste: lo confirma otra persona.');
  await expect(row.getByTestId('bank-deposit-confirm')).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText(/RECEIVED|BANK_TRANSFER_IN/);
  await shot(page, 'deposito-bancario-transito');


  //192: optional evidence is persisted independently; it never confirms or credits the deposit.
  const attachEvidence=async(target:Page,opener:ReturnType<Page['getByRole']>,title:string)=>{
    await opener.click();const dialog=target.getByRole('dialog',{name:'Evidencias bancarias'});
    await dialog.getByLabel('Título',{exact:true}).fill(title);
    const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII=','base64');
    await dialog.getByLabel('Documento (PDF, PNG o JPEG)',{exact:true}).setInputFiles({name:'comprobante.png',mimeType:'image/png',buffer:png});
    const saved=target.waitForResponse(r=>/\/api\/accounts\/bank-documents\/[^/]+\/[^/]+$/.test(new URL(r.url()).pathname)&&r.request().method()==='POST');
    await dialog.getByRole('button',{name:'Adjuntar documento',exact:true}).click();expect((await saved).status()).toBe(201);
    await expect(dialog).toContainText(title);await expect(dialog).toContainText('La operación financiera no ha cambiado');
    const downloaded=target.waitForEvent('download');await dialog.getByRole('button',{name:'Descargar',exact:true}).first().click();expect((await downloaded).suggestedFilename()).toBe('comprobante.png');
    const popupPromise=target.context().waitForEvent('page');await dialog.getByRole('button',{name:'Visualizar',exact:true}).first().click();const popup=await popupPromise;await popup.waitForLoadState();await expect(popup.locator('img')).toBeVisible();await popup.close();
    for(const theme of ['light','dark'])for(const width of [375,768,1440]){
      await target.setViewportSize({width,height:960});await target.evaluate(t=>document.documentElement.setAttribute('data-theme',t),theme);
      expect(await dialog.evaluate(el=>{const r=el.getBoundingClientRect();return r.left>=0&&r.right<=document.documentElement.clientWidth+1&&el.scrollWidth<=el.clientWidth+1;})).toBe(true);
      if(process.env['ACCOUNTS_REPORT_DIR']&&(width===375||width===1440))await dialog.screenshot({path:resolve(process.env['ACCOUNTS_REPORT_DIR'],`${test.info().project.name}-evidencia192-${theme}-${width}.png`)});
    }
    await target.setViewportSize(test.info().project.use.viewport!);
    await dialog.getByRole('button',{name:'Archivar',exact:true}).first().click();const confirm=target.getByRole('alertdialog');await confirm.locator('textarea').fill('Copia conservada para prueba local');await confirm.getByRole('button',{name:'Archivar',exact:true}).click();await expect(dialog).toContainText('Copia conservada para prueba local');
    await dialog.getByRole('button',{name:'Cerrar documentos',exact:true}).click();
  };
  await attachEvidence(page,row.getByTestId('bank-evidence-open'),'Comprobante sintético192');
  await expect(row).toContainText('En tránsito: por confirmar');
  // La aprobadora lo confirma desde la bandeja con la evidencia del banco; se acredita y emite el comprobante.
  const { viewport, hasTouch } = test.info().project.use;
  const approverContext = await browser.newContext({ viewport, hasTouch });
  const approverPage = await approverContext.newPage();
  trackBudget(approverPage);
  await ensureBudget(page, 80);
  await login(approverPage, approver);
  const inbox = approverPage.waitForResponse(r => new URL(r.url()).pathname === '/api/accounts/bank-deposits/pending');
  await toAccounts(approverPage);
  expect((await inbox).status()).toBe(200);
  await approverPage.getByRole('tab', { name: /Solicitudes/ }).click();
  const pending = approverPage.getByTestId('pending-bank-deposits-table');
  const pendingRow = pending.getByTestId('pending-bank-deposit-row').filter({ hasText: integration.accountNumber }).first();
  await expect(pendingRow).toContainText('350.00');
  await pendingRow.getByTestId('bank-evidence-open').click();
  const reviewDocs=approverPage.getByRole('dialog',{name:'Evidencias bancarias'});await expect(reviewDocs).toContainText('Comprobante sintético192');
  await approverPage.keyboard.press('Escape');await expect(reviewDocs).toHaveCount(0);await expect(pendingRow.getByTestId('bank-evidence-open')).toBeFocused();
  const confirmed = approverPage.waitForResponse(r => /\/api\/accounts\/bank-deposits\/[^/]+\/confirm$/.test(new URL(r.url()).pathname))
    .then(async r => ({ status: r.status(), body: await r.json() as { status: string; voucherNumber: string } }));
  const review=approverPage.locator('app-bank-statement-review');
  await review.getByLabel('Banco receptor').selectOption(registeredBody.bankAccountId);
  await review.getByLabel('Extracto CSV').setInputFiles({name:'synthetic.csv',mimeType:'text/csv',buffer:Buffer.from(`transaction_id,date,currency,amount,reference\nTX-${test.info().project.name},${registeredBody.valueDate},DOP,350.00,${registeredBody.bankReference}`)});
  await review.getByRole('button',{name:'Importar y revisar',exact:true}).click();
  await expect(review).toContainText('Coincidencia exacta');
  await expect(review).toContainText('No se acreditó ningún depósito');
  await attachEvidence(approverPage,review.getByTestId('bank-evidence-open'),'Respaldo del extracto192');
  await review.getByLabel('Evidencia de verificación bancaria').fill('Extracto del banco, línea 12');
  await shot(approverPage,'extracto190-coincidencia');
  await review.getByRole('button',{name:'Revisar y confirmar depósito',exact:true}).click();
  await approverPage.getByRole('alertdialog').getByRole('button',{name:'Confirmar depósito',exact:true}).click();
  const confirmedResponse = await confirmed;
  expect(confirmedResponse.status).toBe(200);
  const credited = confirmedResponse.body;
  expect(credited.status).toBe('CREDITED');
  expect(credited.voucherNumber).toMatch(/MOV-\d{4}-\d{6}/);
  await approverContext.close();

  // De vuelta en la ficha: acreditado, con su comprobante, y el saldo subió exactamente el importe.
  const balanceAfter = page.waitForResponse(r => new URL(r.url()).pathname === `/api/accounts/${integration.accountId}` && r.request().method() === 'GET')
    .then(r => r.json());
  await openAccount(page);
  const after = await balanceAfter as { ledgerBalance: string };
  const cents = (v: string) => BigInt(v.replace('.', ''));
  expect(cents(after.ledgerBalance) - cents(before.ledgerBalance)).toBe(35000n);
  const creditedRow = page.getByTestId('account-bank-deposits').getByTestId('bank-deposit-row').first();
  await expect(creditedRow).toContainText('Acreditado');
  await creditedRow.getByTestId('bank-deposit-voucher-open').click();
  await expect(page.getByTestId('bank-deposit-voucher')).toContainText(credited.voucherNumber);
  await expect(page.getByTestId('bank-deposit-voucher')).toContainText('Extracto del banco, línea 12');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  await shot(page, 'deposito-bancario-acreditado');
});

test('R2.4-D importa, concilia, revisa, exporta y revierte una partida', async ({ page, browser }) => {
  test.skip(process.env['BANK_STATEMENT_221_TEST'] !== '1', 'requiere 221 y semilla desechable');
  const credentials = ready.accounts[test.info().project.name]!;
  await page.goto(ready.uiOrigin + '/acceso');
  await page.getByLabel(/Correo electrónico o usuario/i).fill(credentials.username);
  await page.locator('input[name="password"]').fill(credentials.password);
  await page.getByRole('button', { name: /Iniciar sesión/i }).click();
  await page.waitForURL(url => !url.pathname.startsWith('/acceso'));
  await page.evaluate(() => {
    history.pushState(null, '', '/contabilidad?grupo=registros&tab=OPERACIONES');
    dispatchEvent(new PopStateEvent('popstate'));
  });
  const statements = page.getByRole('region', { name: 'Extractos bancarios', exact: true });
  await statements.getByText('Importar extracto', { exact: true }).click();
  const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Santo_Domingo' }).format();
  await statements.getByLabel('Desde', { exact: true }).fill(day);
  await statements.getByLabel('Hasta', { exact: true }).fill(day);
  await statements.getByLabel('Saldo inicial', { exact: true }).fill('100.00');
  await statements.getByLabel('Saldo final', { exact: true }).fill('109.00');
  for (const [label, header] of Object.entries({
    identificador: 'ID', fecha: 'Día', moneda: 'Moneda', referencia: 'Concepto',
    débito: 'Salida', crédito: 'Entrada'
  })) {
    await statements.getByLabel('Columna de ' + label, { exact: true }).fill(header);
  }
  const csv = [
    'ID,Día,Moneda,Concepto,Salida,Entrada',
    `X221,${day},DOP,Transferencia sintética,,10.00`,
    `Y221,${day},DOP,Comisión sintética,1.00,`
  ].join('\n');
  await statements.getByLabel('Archivo CSV/TSV').setInputFiles({
    name: 'sintetico.csv', mimeType: 'text/csv', buffer: Buffer.from(csv)
  });
  await statements.getByRole('button', { name: 'Validar e importar' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Extracto importado.' })).toBeVisible();
  await expect(statements.getByRole('row').filter({ hasText: '109.00' })).toHaveCount(1);
  await statements.getByRole('button', { name: 'Validar e importar' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Este extracto ya estaba registrado.' })).toBeVisible();
  await statements.getByRole('button', { name: 'Conciliar extracto' }).click();
  const workspace = page.getByRole('region', { name: 'Cruces del extracto', exact: true });
  await workspace.getByLabel('Motivo de la operación').fill('Cruce de comisión sintética');
  await workspace.getByRole('checkbox', { name: /Y221/ }).check();
  await workspace.getByRole('checkbox', { name: /-1\.00 · operational_expense/ }).check();
  await workspace.getByRole('button', { name: 'Proponer cruce manual' }).click();
  const pending = page.getByRole('listitem').filter({ hasText: /Manual · Y221.*Pendiente de aprobación/ });
  await expect(pending).toBeVisible();
  await expect(workspace.getByRole('button', { name: 'Aprobar cruce' })).toHaveCount(0);

  const reviewContext = await browser.newContext();
  const reviewer = await reviewContext.newPage();
  try {
    await reviewer.goto(ready.uiOrigin + '/acceso');
    await reviewer.getByLabel(/Correo electrónico o usuario/i).fill(credentials.accounts160.approver.username);
    await reviewer.locator('input[name="password"]').fill(credentials.accounts160.approver.password);
    await reviewer.getByRole('button', { name: /Iniciar sesión/i }).click();
    await reviewer.waitForURL(url => !url.pathname.startsWith('/acceso'));
    await reviewer.evaluate(() => {
      history.pushState(null, '', '/contabilidad?grupo=registros&tab=OPERACIONES');
      dispatchEvent(new PopStateEvent('popstate'));
    });
    await reviewer.getByRole('button', { name: 'Conciliar extracto' }).click();
    await reviewer.getByLabel('Motivo de la operación').fill('Aprobación independiente sintética');
    await reviewer.getByRole('button', { name: 'Aprobar cruce' }).click();
    await expect(reviewer.getByRole('button', { name: 'Revertir cruce' })).toBeVisible();
    await statements.getByRole('link', { name: /Ver reporte de conciliación bancaria/ }).click();
    const approvedRow = page.getByRole('row').filter({ hasText: 'Y221' });
    await expect(approvedRow).toContainText('Conciliada');
    await expect(approvedRow).toContainText('DOP');
    await expect(approvedRow.getByRole('cell', { name: 'Comisión sintética', exact: true })).toBeVisible();
    for (const format of ['PDF', 'XLSX', 'CSV']) {
      const [file] = await Promise.all([
        page.waitForEvent('download'), page.getByRole('button', { name: `Exportar ${format}` }).click()
      ]);
      expect(file.suggestedFilename().toLowerCase()).toMatch(new RegExp(`\\.${format.toLowerCase()}$`));
      const artifact = await file.path();
      if (format === 'CSV') {
        const row = readFileSync(artifact, 'utf8').split(/\r?\n/).find(line => line.includes('"Y221"'));
        expect(row).toContain('"Conciliada"');
        expect(row).toContain('"DOP"');
        expect(row).toContain('"-1.00"');
      } else if (format === 'XLSX') {
        const sheet = execFileSync('unzip', ['-p', artifact, 'xl/worksheets/sheet1.xml'], { encoding: 'utf8' });
        const row = sheet.match(/<row\b[^>]*>.*?<\/row>/gs)?.find(line => line.includes('Y221'));
        expect(row).toContain('Conciliada');
        expect(row).toContain('DOP');
        expect(row).toContain('<v>-1</v>');
      } else {
        const pdf = readFileSync(artifact, 'latin1');
        expect(pdf).toMatch(/^%PDF-/);
        expect(pdf).toContain('(Y221)');
        expect(pdf).toContain('(Conciliada)');
      }
    }
    await reviewer.getByLabel('Motivo de la operación').fill('Reverso independiente sintético');
    await reviewer.getByRole('button', { name: 'Revertir cruce' }).click();
    await expect(reviewer.getByRole('listitem').filter({ hasText: /Manual · Y221.*Revertida/ })).toBeVisible();
  } finally {
    await reviewContext.close();
  }
});
