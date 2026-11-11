import { expect, test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import pg from 'pg';
import { poolOptions, type E2ETenant } from '../seed';

/**
 * Expediente del préstamo en un navegador real: un préstamo activo con pagos (la semilla) y uno aprobado sin
 * desembolsar. Mide desbordes y lo que queda a la vista sin desplazarse; guarda capturas si se pide LOAN_FILE_DIR.
 * Con LOAN_FILE_STAGE=before solo captura: así se obtuvo la pantalla anterior al rediseño.
 */
test.describe.configure({ mode: 'serial' });
const tenant: E2ETenant = JSON.parse(readFileSync('e2e/.tenant.json', 'utf8'));
const WIDTHS = (process.env['VISUAL_WIDTHS'] ?? '360,768,1280,1440').split(',').map(Number);
const out = process.env['LOAN_FILE_DIR'];
const stage = process.env['LOAN_FILE_STAGE'] ?? 'after';
let page: Page;
let pendingLoanId = '';
let otherBranchName = '';

async function shot(name: string, fullPage = true) {
  if (!out) return;
  mkdirSync(out, { recursive: true });
  await page.screenshot({ path: `${out}/${stage}-${test.info().project.name}-${name}.png`, fullPage, animations: 'disabled' });
}
const pageOverflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
/** Elementos visibles que salen del ancho de la página, fuera de tablas con desplazamiento propio. */
const escaping = () => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('main *')].flatMap((element) => {
  const box = element.getBoundingClientRect();
  if (!box.width || element.closest('.table-wrap, .table-wrapper, .workspace-navigation')) return [];
  return box.right > document.documentElement.clientWidth + 1 ? [`${element.tagName}.${element.className}`.slice(0, 80)] : [];
}).slice(0, 5));
/** Lo que se ve sin desplazarse: secciones que empiezan dentro de la primera pantalla. */
const aboveFold = () => page.evaluate(() => ({
  height: document.documentElement.scrollHeight,
  headings: [...document.querySelectorAll<HTMLElement>('main h1, main h2')]
    .filter((heading) => heading.getBoundingClientRect().top < window.innerHeight && heading.offsetParent)
    .map((heading) => heading.textContent?.trim().slice(0, 40))
}));

test.beforeAll(async ({ browser }) => {
  const pool = new pg.Pool({ ...poolOptions(), max: 1 });
  try {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.tenant_id',$1,true)", [tenant.tenantId]);
      pendingLoanId = randomUUID();
      await client.query(`INSERT INTO loans (id,tenant_id,client_id,loan_number,currency,principal,annual_interest_rate,installment_count,frequency,
          planned_first_payment_date,total_interest,total_payable,status,created_by,approved_by,approved_at,product_id,product_snapshot,policy_version_id,
          policy_snapshot,servicing_branch_id,origin_branch_id)
        SELECT $1,$2,client_id,'PRE-2026-000101','DOP',100000,24,12,'MONTHLY',CURRENT_DATE+30,24000,124000,'APPROVED_PENDING_DOCUMENTS',$3,$3,
          CURRENT_TIMESTAMP,product_id,'{}'::jsonb,policy_version_id,'{}'::jsonb,$4,$4 FROM loans WHERE id=$5`,
      [pendingLoanId, tenant.tenantId, tenant.ownerId, tenant.branchId, tenant.loanId]);
      otherBranchName = `Sucursal Norte ${randomUUID().slice(0, 4)}`;
      await client.query(`INSERT INTO branches (tenant_id, code, name, currency, timezone, is_main, status)
        SELECT tenant_id, 'NORTE', $2, currency, timezone, false, 'ACTIVE' FROM branches WHERE id = $1`, [tenant.branchId, otherBranchName]);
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

async function open(loanId: string) {
  await page.goto(`/prestamos/${loanId}`);
  await expect(page.locator('main h1').first()).toBeVisible();
  await page.waitForLoadState('networkidle');
}

for (const width of WIDTHS) {
  test(`${width}px: expediente activo y sin desembolsar`, async () => {
    await page.setViewportSize({ width, height: 900 });
    const problems: string[] = [];
    for (const [name, loanId] of [['activo', tenant.loanId], ['pendiente', pendingLoanId]] as const) {
      await open(loanId);
      if (await pageOverflow() > 1) problems.push(`${name}: desborde horizontal ${await pageOverflow()}px ${(await escaping()).join(', ')}`);
      const fold = await aboveFold();
      console.log(`LOAN-FILE ${stage} ${width}px ${name}: alto ${fold.height}px · a la vista: ${fold.headings.join(' / ')}`);
      await shot(`${width}-${name}-pantalla`, false);
      await shot(`${width}-${name}-completo`);
      if (stage !== 'before' && (width === 360 || width === 1440)) {
        await page.emulateMedia({ colorScheme: 'dark' });
        await shot(`${width}-${name}-oscuro`, false);
        await page.emulateMedia({ colorScheme: 'light' });
      }
      if (stage === 'before') continue;
      const summary = await page.locator('.overview').innerText();
      if (name === 'pendiente' && /Liquidado|SALDO PENDIENTE/.test(summary)) problems.push('pendiente: el resumen presenta saldo o «Liquidado» antes de desembolsar');
      if (await page.locator('.branch-transfer select').isVisible().catch(() => false)) problems.push(`${name}: el formulario de traslado está a la vista sin pedirlo`);
    }
    if (process.env['VISUAL_REVIEW_STRICT'] === '1') expect(problems).toEqual([]);
    else console.log(`LOAN-FILE ${width}px: ${problems.length ? problems.join(' | ') : 'sin problemas medidos'}`);
  });
}

test('pestañas: teclado, URL y acciones rápidas que llevan a su sección', async () => {
  test.skip(stage === 'before', 'Solo después del rediseño.');
  await page.setViewportSize({ width: 1280, height: 900 });
  await open(tenant.loanId);
  const tabs = page.getByRole('tablist', { name: 'Secciones del préstamo' });
  await expect(tabs.getByRole('tab')).toHaveText([/Resumen/, /Pagos/, /Cronograma/, /Documentos/, /Actividad/, /Administración/]);
  await expect(tabs.getByRole('tab', { name: /Resumen/ })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('heading', { name: 'Condiciones del crédito' })).toBeVisible();

  // Teclado: flechas, Fin e Inicio mueven la selección y el foco, y la URL lo recuerda.
  await tabs.getByRole('tab', { name: /Resumen/ }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(tabs.getByRole('tab', { name: /Pagos/ })).toBeFocused();
  await expect(page).toHaveURL(/vista=pagos/);
  await expect(page.getByRole('tabpanel')).toContainText('Pagos del préstamo');
  await expect(page.getByRole('tabpanel')).toContainText('Pago de cuota');
  await page.keyboard.press('End');
  await expect(tabs.getByRole('tab', { name: /Administración/ })).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Home');
  await expect(tabs.getByRole('tab', { name: /Resumen/ })).toHaveAttribute('aria-selected', 'true');
  await expect(page).not.toHaveURL(/vista=/);

  // «Ver amortización» y «Contrato» antes recargaban la misma ficha; ahora abren su pestaña.
  const quick = page.getByRole('navigation', { name: 'Acciones rápidas del préstamo' });
  await quick.getByText('Ver amortización').click();
  await expect(tabs.getByRole('tab', { name: /Cronograma/ })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tabpanel').locator('app-amortization-schedule')).toBeVisible();
  await quick.getByText('Contrato').click();
  await expect(tabs.getByRole('tab', { name: /Documentos/ })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tabpanel').locator('app-loan-documents')).toBeVisible();

  // Un enlace directo a una vista la abre al cargar, con la auditoría del préstamo.
  await page.goto(`/prestamos/${tenant.loanId}?vista=actividad`);
  await expect(tabs.getByRole('tab', { name: /Actividad/ })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tabpanel').locator('app-entity-timeline')).toBeVisible();
  await expect(page.getByRole('tabpanel').locator('app-loan-audit')).toBeVisible();

  // Cobrar: un solo «Registrar pago» en la ficha, y lleva al cobro de este préstamo.
  await expect(page.getByRole('main').getByRole('link', { name: 'Registrar pago' })).toHaveCount(1);
  await expect(page.getByRole('main').getByRole('link', { name: 'Registrar pago' })).toHaveAttribute('href', new RegExp(`loanId=${tenant.loanId}`));
});

test('sin desembolsar: requisitos, decisiones y traslado de sucursal desde Administración', async () => {
  test.skip(stage === 'before', 'Solo después del rediseño.');
  await page.setViewportSize({ width: 768, height: 900 });
  await open(pendingLoanId);
  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { name: 'Requisitos para desembolsar' })).toBeVisible();
  await expect(page.locator('.overview')).toContainText('MONTO A DESEMBOLSAR');
  await expect(main.getByRole('button', { name: /Modificar/ })).toBeVisible();
  await expect(main.getByRole('button', { name: 'Rechazar' })).toBeVisible();
  await expect(main.getByRole('link', { name: 'Registrar pago' })).toHaveCount(0);
  // El estado se nombra una sola vez, junto al título.
  await expect(main.locator('app-status-badge')).toHaveCount(1);

  await page.getByRole('tab', { name: /Administración/ }).click();
  const transfer = main.getByRole('button', { name: 'Transferir a otra sucursal' });
  await transfer.click();
  const dialog = page.getByRole('dialog', { name: 'Transferir a otra sucursal' });
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(transfer).toBeFocused();

  await transfer.click();
  await dialog.locator('select[name="branchId"]').selectOption({ label: otherBranchName });
  await dialog.locator('textarea[name="reason"]').fill('Cambio de zona del cliente');
  await dialog.getByRole('button', { name: 'Transferir' }).click();
  const confirm = page.getByRole('alertdialog').or(page.getByRole('dialog')).filter({ hasText: 'La administración de este préstamo pasará' });
  await confirm.getByRole('button', { name: 'Transferir' }).click();
  await expect(page.getByText('Préstamo transferido correctamente.')).toBeVisible();
  await expect(main.locator('.facts')).toContainText(`Administra ${otherBranchName}`);
  await expect(page.getByRole('tab', { name: /Administración/ })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tabpanel')).toContainText(otherBranchName);
  await shot('768-pendiente-traslado', false);
});

test('un anexo elegido sobrevive al cambio de pestaña y no se pierde al salir sin confirmar', async () => {
  test.skip(stage === 'before', 'Solo después del rediseño.');
  await page.setViewportSize({ width: 1280, height: 900 });
  await open(tenant.loanId);
  // Con la semilla coherente, la franja y el saldo del servidor dicen lo mismo: 12 cuotas de 1,240, una pagada.
  await expect(page.locator('.overview')).toContainText('13,640.00');
  await expect(page.locator('.overview')).toContainText('1 / 12');

  const tabs = page.getByRole('tablist', { name: 'Secciones del préstamo' });
  await tabs.getByRole('tab', { name: /Documentos/ }).click();
  const panel = page.getByRole('tabpanel');
  const title = `Anexo E2E ${randomUUID().slice(0, 6)}`;
  await panel.getByPlaceholder('Ej. Anexo de garantía').fill(title);
  await panel.locator('.support-upload input[type="file"]').setInputFiles({
    name: 'anexo-e2e.pdf', mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n')
  });
  await expect(panel.getByTestId('pending-attachment')).toContainText('anexo-e2e.pdf');

  // Otra pestaña y vuelta: el archivo, el título y el aviso siguen; la pestaña avisa desde fuera.
  await tabs.getByRole('tab', { name: /Resumen/ }).click();
  await expect(tabs.getByRole('tab', { name: /Documentos/ })).toContainText('Anexo sin adjuntar');
  await tabs.getByRole('tab', { name: /Documentos/ }).click();
  await expect(panel.getByTestId('pending-attachment')).toContainText('anexo-e2e.pdf');
  await expect(panel.getByPlaceholder('Ej. Anexo de garantía')).toHaveValue(title);

  // Salir de la ficha pregunta antes; «Continuar editando» se queda con todo intacto.
  await page.getByRole('link', { name: 'Volver a préstamos' }).click();
  const confirm = page.getByRole('alertdialog').or(page.getByRole('dialog')).filter({ hasText: 'Tienes cambios sin guardar.' });
  await expect(confirm).toBeVisible();
  await confirm.getByRole('button', { name: 'Continuar editando' }).click();
  await expect(page).toHaveURL(new RegExp(`/prestamos/${tenant.loanId}`));
  await expect(panel.getByTestId('pending-attachment')).toContainText('anexo-e2e.pdf');

  // Se adjunta de verdad: el documento aparece y ya no hay nada pendiente ni pregunta al salir.
  const uploaded = page.waitForResponse((r) => /\/api\/loans\/[^/]+\/documents$/.test(new URL(r.url()).pathname) && r.request().method() === 'POST');
  await panel.getByRole('button', { name: 'Adjuntar' }).click();
  expect((await uploaded).status()).toBeLessThan(300);
  await expect(page.getByRole('tabpanel')).toContainText(title);
  await expect(page.getByTestId('pending-attachment')).toHaveCount(0);
  await expect(tabs.getByRole('tab', { name: /Documentos/ })).not.toContainText('Anexo sin adjuntar');
  await page.getByRole('link', { name: 'Volver a préstamos' }).click();
  await expect(page).toHaveURL(/\/prestamos$/);
});

test('«Quitar» descarta el anexo elegido y salir ya no pregunta', async () => {
  test.skip(stage === 'before', 'Solo después del rediseño.');
  await open(`${tenant.loanId}?vista=contrato`);
  const panel = page.getByRole('tabpanel');
  await panel.locator('.support-upload input[type="file"]').setInputFiles({
    name: 'descartar.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%%EOF\n')
  });
  await panel.getByTestId('pending-attachment').getByRole('button', { name: 'Quitar' }).click();
  await expect(panel.getByTestId('pending-attachment')).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Adjuntar' })).toBeDisabled();
  await page.getByRole('link', { name: 'Volver a préstamos' }).click();
  await expect(page).toHaveURL(/\/prestamos$/);
});
