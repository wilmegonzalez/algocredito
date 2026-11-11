import { expect, test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import pg from 'pg';
import { poolOptions, type E2ETenant } from '../seed';

/**
 * Las pantallas de las capturas del propietario, con datos que fuerzan los casos difíciles: el estado más largo,
 * un nombre largo y dos gestores. Mide lo que se rompía y guarda capturas si se pide VISUAL_REVIEW_DIR.
 */
test.describe.configure({ mode: 'serial' });
const tenant: E2ETenant = JSON.parse(readFileSync('e2e/.tenant.json', 'utf8'));
const WIDTHS = (process.env['VISUAL_WIDTHS'] ?? '360,768,1280,1440').split(',').map(Number);
const out = process.env['VISUAL_REVIEW_DIR'];
const stage = process.env['VISUAL_REVIEW_STAGE'] ?? 'actual';
let page: Page;
let pendingLoanId = '';

async function shot(name: string, target?: string) {
  if (!out) return;
  mkdirSync(out, { recursive: true });
  const path = `${out}/${stage}-${test.info().project.name}-${name}.png`;
  if (target) await page.locator(target).first().screenshot({ path, animations: 'disabled' });
  else await page.screenshot({ path, fullPage: true, animations: 'disabled' });
}
/** Elementos cuyo contenido no cabe en su caja, o que salen de la página. */
async function overflows(selector: string) {
  return page.locator(selector).evaluateAll((nodes) => nodes.flatMap((node) => {
    const element = node as HTMLElement;
    const box = element.getBoundingClientRect();
    const problems: string[] = [];
    if (element.scrollHeight - element.clientHeight > 2 && getComputedStyle(element).overflowY !== 'auto' && getComputedStyle(element).overflowY !== 'scroll') problems.push(`alto ${element.scrollHeight}>${element.clientHeight}`);
    if (element.scrollWidth - element.clientWidth > 2 && getComputedStyle(element).overflowX === 'visible') problems.push(`ancho ${element.scrollWidth}>${element.clientWidth}`);
    // Dentro de una tabla con su propio desplazamiento, salir del ancho visible es lo esperado.
    if (box.right > document.documentElement.clientWidth + 1 && !element.closest('.table-wrap, .table-wrapper')) problems.push(`sale de la página ${Math.round(box.right)}`);
    return problems.map((problem) => `${element.className || element.tagName}: ${problem}`);
  }));
}
const pageOverflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test.beforeAll(async ({ browser }) => {
  const pool = new pg.Pool({ ...poolOptions(), max: 1 });
  try {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.tenant_id',$1,true)", [tenant.tenantId]);
      const clientId = randomUUID();
      await client.query(`INSERT INTO clients (id,tenant_id,first_name,last_name,phone,status,approval_status,created_by,reviewed_by,reviewed_at,
          policy_version_id,policy_snapshot,servicing_branch_id,origin_branch_id)
        SELECT $1,$2,'Ana María','Martínez de la Altagracia Rodríguez','8095550102','ACTIVE','APPROVED',$3,$3,CURRENT_TIMESTAMP,policy_version_id,'{}'::jsonb,$4,$4
          FROM clients WHERE id=$5`, [clientId, tenant.tenantId, tenant.ownerId, tenant.branchId, tenant.clientId]);
      pendingLoanId = randomUUID();
      await client.query(`INSERT INTO loans (id,tenant_id,client_id,loan_number,currency,principal,annual_interest_rate,installment_count,frequency,
          planned_first_payment_date,total_interest,total_payable,status,created_by,approved_by,approved_at,product_id,product_snapshot,policy_version_id,
          policy_snapshot,servicing_branch_id,origin_branch_id)
        SELECT $1,$2,$3,'PRE-2026-000001','DOP',100000,24,12,'MONTHLY',CURRENT_DATE+30,24000,124000,'APPROVED_PENDING_DOCUMENTS',$4,$4,CURRENT_TIMESTAMP,
          product_id,'{}'::jsonb,policy_version_id,'{}'::jsonb,$5,$5 FROM loans WHERE id=$6`,
      [pendingLoanId, tenant.tenantId, clientId, tenant.ownerId, tenant.branchId, tenant.loanId]);
      // Un préstamo desembolsado de nombre largo: es lo que lista el formulario de cobro.
      const payableId = randomUUID();
      await client.query(`INSERT INTO loans (id,tenant_id,client_id,loan_number,currency,principal,annual_interest_rate,installment_count,frequency,
          planned_first_payment_date,total_interest,total_payable,status,created_by,product_id,product_snapshot,policy_version_id,policy_snapshot,
          servicing_branch_id,origin_branch_id,disbursement_date)
        SELECT $1,$2,$3,'PRE-2026-000002','DOP',75000,24,12,'MONTHLY',CURRENT_DATE+30,18000,93000,'DISBURSED',$4,product_id,'{}'::jsonb,
          policy_version_id,'{}'::jsonb,$5,$5,CURRENT_DATE FROM loans WHERE id=$6`,
      [payableId, tenant.tenantId, clientId, tenant.ownerId, tenant.branchId, tenant.loanId]);
      await client.query(`INSERT INTO loan_disbursements (tenant_id,loan_id,idempotency_key,request_hash,operational_date,disbursed_by,status)
        VALUES ($1,$2,$3,repeat('b',64),CURRENT_DATE,$4,'CONFIRMED')`, [tenant.tenantId, payableId, randomUUID(), tenant.ownerId]);
      await client.query(`INSERT INTO installments (tenant_id,loan_id,installment_number,due_date,principal_amount,interest_amount,total_amount,paid_amount,balance_after,status)
        SELECT $1,$2,cuota,CURRENT_DATE+(cuota*30),6250,1500,7750,0,0,'PENDING' FROM generate_series(1,12) AS cuota`, [tenant.tenantId, payableId]);
      await client.query('COMMIT');
    } finally { client.release(); }
  } finally { await pool.end(); }
  page = await (await browser.newContext({ storageState: undefined })).newPage();
  page.setDefaultTimeout(10_000);
  await page.goto('/acceso');
  await page.getByLabel(/Correo electrónico o usuario/i).fill(tenant.username);
  await page.getByLabel(/^Contraseña/i).fill(tenant.password);
  await page.getByRole('button', { name: /Entrar a mi cuenta/i }).click();
  await page.waitForURL(/\/inicio/, { timeout: 30_000 });
});

for (const width of WIDTHS) {
  test(`${width}px: tarjetas, cobro, expediente y clientes`, async () => {
    await page.setViewportSize({ width, height: 900 });
    const problems: string[] = [];

    // 1. Tarjetas: el estado largo no estrecha el nombre ni parte el número del préstamo.
    await page.goto('/prestamos');
    await expect(page.locator('.loan-card').first()).toBeVisible();
    await page.waitForLoadState('networkidle');
    const cards = await page.locator('.loan-card').evaluateAll((nodes) => nodes.map((card) => {
      const number = card.querySelector('.cell-copy small, .cell-copy span:last-child') as HTMLElement | null;
      const name = card.querySelector('.cell-copy strong') as HTMLElement | null;
      const line = (element: HTMLElement | null) => element ? Math.round(element.getBoundingClientRect().height / parseFloat(getComputedStyle(element).lineHeight || '16')) : 0;
      return { number: number?.textContent?.trim(), numberLines: line(number), nameLines: line(name) };
    }));
    for (const card of cards) {
      if (card.numberLines > 1) problems.push(`tarjeta ${card.number}: número en ${card.numberLines} líneas`);
      if (card.nameLines > 2) problems.push(`tarjeta ${card.number}: nombre en ${card.nameLines} líneas`);
    }
    problems.push(...await overflows('.loan-card, .loan-top, .loan-meta > span'));
    const metaRows = await page.locator('.loan-meta').first().evaluate((meta) => new Set([...meta.children].map((item) => Math.round(item.getBoundingClientRect().top))).size);
    if (metaRows > 1) problems.push(`tasa, cuotas y frecuencia en ${metaRows} filas`);
    if (await pageOverflow() > 1) problems.push(`préstamos: desborde horizontal ${await pageOverflow()}px`);
    await shot(`${width}-prestamos`, '.loan-grid');

    // 2. Expediente del préstamo aprobado sin desembolsar.
    await page.goto(`/prestamos/${pendingLoanId}`);
    await expect(page.locator('main h1').first()).toBeVisible();
    await page.waitForLoadState('networkidle');
    // Desde el rediseño del expediente, favoritos va junto al título y las sucursales en «Administración».
    problems.push(...await overflows('.title-line, .overview'));
    const overview = await page.locator('.overview').innerText().catch(() => '');
    if (/Liquidado/.test(overview)) problems.push('un préstamo sin desembolsar se presenta como «Liquidado»');
    if (await pageOverflow() > 1) problems.push(`expediente: desborde horizontal ${await pageOverflow()}px`);
    await shot(`${width}-expediente`);

    // 3. Formulario de cobro: resultados de búsqueda y fecha del cobro.
    await page.goto('/pagos');
    await page.getByRole('button', { name: /Registrar pago/ }).first().click();
    const dialog = page.getByRole('dialog').first();
    await expect(dialog).toBeVisible();
    const results = dialog.locator('.loan-results');
    await dialog.locator('input[name="loanSearch"]').fill('Altagracia');
    await results.locator('button').first().waitFor({ timeout: 10_000 }).catch(() => problems.push('la búsqueda no mostró ningún préstamo'));
    if (await results.count()) {
      const box = await results.evaluate((element) => {
        const first = element.querySelector('button') as HTMLElement | null;
        return { height: element.clientHeight, first: first?.offsetHeight ?? 0 };
      });
      if (box.first && box.height < box.first) problems.push(`resultados de préstamos: caja de ${box.height}px para filas de ${box.first}px`);
      if (process.env['VISUAL_DIAGNOSE'] === '1') {
        console.log('DIAG', JSON.stringify(await results.evaluate((element) => {
          const chain = [];
          for (let node: HTMLElement | null = element as HTMLElement; node && node.tagName !== 'BODY'; node = node.parentElement) {
            const style = getComputedStyle(node);
            chain.push(`${node.tagName}.${node.className} h=${node.clientHeight} display=${style.display} rows=${style.gridTemplateRows.slice(0, 60)} flex=${style.flex} minH=${style.minHeight} maxH=${style.maxHeight} ov=${style.overflowY} contain=${style.contain} align=${style.alignContent}`);
          }
          return chain;
        })));
        const stampChain = await dialog.locator('.server-stamp').first().evaluate((element) => {
          const style = getComputedStyle(element);
          return `server-stamp h=${element.clientHeight} scroll=${element.scrollHeight} display=${style.display} rows=${style.gridTemplateRows} ov=${style.overflow} contain=${style.contain}`;
        }).catch(() => 'sin server-stamp');
        console.log('DIAG', stampChain);
      }
      await shot(`${width}-cobro-busqueda`, '.loan-results');
      await results.locator('button').first().click({ timeout: 5_000 }).catch(() => problems.push('no se pudo elegir un resultado de la búsqueda'));
    }
    const stamp = dialog.locator('.server-stamp').first();
    await stamp.waitFor({ state: 'attached', timeout: 15_000 }).catch(() => undefined);
    problems.push(...await overflows('.server-stamp, .collector-check'));
    if (await stamp.count()) {
      await stamp.scrollIntoViewIfNeeded();
      await shot(`${width}-cobro-fecha`, '.modal');
    }
    await dialog.getByRole('button', { name: 'Cerrar' }).first().click().catch(() => undefined);
    await page.getByRole('button', { name: /Salir sin guardar|Descartar/ }).first().click({ timeout: 2_000 }).catch(() => undefined);

    // 4. Clientes, vista de tabla: selector de responsable por fila.
    await page.goto('/clientes');
    await page.waitForLoadState('networkidle');
    await page.getByRole('button', { name: /Tabla/ }).first().click({ timeout: 5_000 }).catch(() => undefined);
    const select = page.locator('select.assignment-select').first();
    if (await select.count()) {
      problems.push(...await overflows('select.assignment-select'));
      if (width >= 768) {
        const nameLines = await page.locator('td[data-label="Cliente"] .cell-copy strong').first().evaluate((name) =>
          Math.round(name.getBoundingClientRect().height / parseFloat(getComputedStyle(name).lineHeight || '16')));
        // El nombre de prueba tiene seis palabras; antes ocupaba cinco líneas.
        if (nameLines > 3) problems.push(`clientes: nombre en ${nameLines} líneas`);
      }
      await shot(`${width}-clientes`, 'main');
    }
    if (await pageOverflow() > 1) problems.push(`clientes: desborde horizontal ${await pageOverflow()}px`);

    if (process.env['VISUAL_REVIEW_STRICT'] === '1') expect(problems).toEqual([]);
    else console.log(`VISUAL ${width}px: ${problems.length ? problems.join(' | ') : 'sin problemas medidos'}`);
  });
}
