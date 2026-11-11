import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { poolOptions, type E2ETenant } from './seed';

/**
 * Recibo de pago contra la aplicación real.
 *
 * Comprueba lo que importa al final: que la vista previa, la impresión y el
 * PDF descargado son el mismo documento. Todo se hace por la interfaz, no
 * llamando a la API a mano: las peticiones del navegador van firmadas con
 * una credencial ligada al dispositivo, y saltársela probaría otra cosa.
 *
 * Igual que el resto de la suite, las pruebas comparten una sesión viva:
 * AlgoCredito rota el token de refresco y limita los intentos de acceso.
 */

test.describe.configure({ mode: 'serial' });

const tenant: E2ETenant = JSON.parse(readFileSync('e2e/.tenant.json', 'utf8'));

let context: BrowserContext;
let page: Page;
/** Bloqueos de la política de seguridad: con las cabeceras de producción, el visor no puede tener ninguno. */
const blocked: string[] = [];

test.beforeAll(async ({ browser }) => {
  context = await browser.newContext({
    storageState: undefined,
    acceptDownloads: true
  });
  page = await context.newPage();
  page.on('console', (message) => {
    if (!/Content Security Policy|Refused to (frame|load|display)/i.test(message.text())) return;
    blocked.push(message.text());
    console.warn(`Bloqueo del navegador: ${message.text()}`);
  });
  await page.goto('/acceso');
  await page.getByLabel(/Correo electrónico o usuario/i).fill(tenant.username);
  await page.getByLabel(/^Contraseña/i).fill(tenant.password);
  await page.getByRole('button', { name: /Entrar a mi cuenta/i }).click();
  await page.waitForURL(/\/inicio/, { timeout: 30_000 });
});

test.afterAll(async () => {
  await context?.close();
});

async function openReceipt(): Promise<void> {
  await page.goto('/pagos');
  await page.getByRole('button', { name: 'Ver recibo' }).first().click();
  await expect(page.locator('iframe.receipt-frame')).toBeVisible();
}

test('la vista previa muestra el recibo tal como se imprimirá', async () => {
  await openReceipt();

  const frame = page.locator('iframe.receipt-frame');
  // `srcdoc` con sandbox vacío: la CSP de producción bloquea un `blob:` (frame-src 'self').
  await expect(frame).toHaveAttribute('sandbox', '');
  expect(await frame.getAttribute('src')).toBeNull();

  const document = page.frameLocator('iframe.receipt-frame');
  await expect(document.locator('.doc .title')).toHaveText('RECIBO DE PAGO');
  await expect(document.locator('.doc .number')).toHaveText(tenant.receiptNumber);
  await expect(document.locator('.hero .amount')).toContainText('1,240.00');
  await expect(document.getByText('Cliente E2E')).toBeVisible();
  // El desglose y los saldos vienen del comprobante, no de la pantalla.
  await expect(document.getByText('Capital aplicado')).toBeVisible();
  await expect(document.getByText('Saldo después del pago')).toBeVisible();
  // La identificación va enmascarada en el documento que se entrega.
  await expect(document.getByText('001-1234567-8')).toHaveCount(0);
  expect(blocked).toEqual([]);
  const capture = process.env['RECEIPT_CAPTURE_DIR'];
  if (capture) await page.locator('.receipt-modal').screenshot({ path: `${capture}/visor-${test.info().project.name}.png`, animations: 'disabled' });
});

test('la ventana de impresión lleva el mismo documento y ningún control', async () => {
  await openReceipt();

  const popup = await Promise.all([
    page.waitForEvent('popup'),
    page.getByRole('button', { name: /Imprimir/i }).click()
  ]).then(([opened]) => opened);

  await popup.waitForLoadState('domcontentloaded');
  const printed = await popup.content();

  expect(printed).toContain('RECIBO DE PAGO');
  expect(printed).toContain(tenant.receiptNumber);
  expect(printed).toContain('Cliente E2E');
  // Lo que sale por la impresora es el documento, no la aplicación.
  expect(printed).not.toContain('<button');
  expect(printed).not.toContain('lucide-icon');
  expect(printed).toContain('@media print');
  await popup.close();
});

test('el PDF descargado corresponde al mismo recibo', async () => {
  await openReceipt();

  const download = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: /Descargar PDF/i }).click()
  ]).then(([file]) => file);

  expect(download.suggestedFilename()).toBe(`${tenant.receiptNumber}.pdf`);
  const path = await download.path();
  expect(path).toBeTruthy();
  const bytes = readFileSync(path!);
  expect(bytes.subarray(0, 8).toString('ascii')).toBe('%PDF-1.4');
  // El mismo número de recibo que la vista previa y la impresión.
  expect(bytes.toString('latin1')).toContain(tenant.receiptNumber);
});

test('ver, imprimir y descargar no escriben nada ni cambian el cobro ni el comprobante', async () => {
  const fingerprint = async () => {
    const pool = new pg.Pool({ ...poolOptions(), max: 1 });
    try {
      const prints: Record<string, string> = {};
      for (const table of ['payments', 'payment_allocations', 'payment_receipts', 'installments', 'loans', 'accounting_events', 'accounting_journal_entries']) {
        prints[table] = (await pool.query(`SELECT count(*) || ':' || coalesce(md5(string_agg(t::text, '|' ORDER BY t::text)), '') AS print
          FROM ${table} t WHERE tenant_id = $1`, [tenant.tenantId])).rows[0].print;
      }
      return prints;
    } finally { await pool.end(); }
  };
  const before = await fingerprint();
  expect(before.payment_receipts.startsWith('0:')).toBe(false);
  const writes: string[] = [];
  const onRequest = (request: import('@playwright/test').Request) => {
    const path = new URL(request.url()).pathname;
    // Renovar la sesión es de la autenticación, no del recibo.
    if (path.startsWith('/api/') && !path.startsWith('/api/auth/') && request.method() !== 'GET') writes.push(`${request.method()} ${path}`);
  };
  page.on('request', onRequest);
  await openReceipt();
  await expect(page.frameLocator('iframe.receipt-frame').locator('.doc .number')).toHaveText(tenant.receiptNumber);
  const popup = await Promise.all([page.waitForEvent('popup'), page.getByRole('button', { name: /Imprimir/i }).click()]).then(([opened]) => opened);
  await popup.close();
  await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /Descargar PDF/i }).click()]);
  page.off('request', onRequest);
  expect(writes).toEqual([]);
  expect(await fingerprint()).toEqual(before);
  expect(blocked).toEqual([]);
  // El límite de la API es compartido por la tanda y esta prueba lo consume: si queda menos de la mitad
  // se espera a que se renueve, sin elevarlo, para que las pantallas siguientes no reciban un 429.
  const budget = (await page.request.get('/api/platform/config')).headers();
  if (Number(budget['ratelimit-remaining']) < 150 && Number(budget['ratelimit-reset']) > 0)
    await page.waitForTimeout(Number(budget['ratelimit-reset']) * 1000 + 1000);
});

test('sin sesión no se entrega ningún recibo', async ({ browser }) => {
  // La autorización vive en el backend: sin credencial no hay documento,
  // ni en HTML ni en PDF, aunque se conozca el identificador del pago.
  const stranger = await browser.newContext({ storageState: undefined });
  try {
    const guest = await stranger.newPage();
    for (const path of ['receipt', 'receipt.html', 'receipt.pdf']) {
      const response = await guest.request.get(
        `/api/payments/${tenant.paymentId}/${path}`
      );
      expect(response.status(), path).toBe(401);
    }
  } finally {
    await stranger.close();
  }
});

test('el recibo dice si el comprobante puede ir por correo al cliente', async () => {
  await openReceipt();
  const status = page.getByTestId('receipt-email');
  // El cliente de esta suite no tiene correo: aviso discreto y ningún botón inútil.
  await expect(status).toContainText('El cliente no tiene correo registrado; no se enviará notificación.');
  await expect(status.getByRole('button')).toHaveCount(0);
  await page.getByRole('button', { name: 'Cerrar' }).first().click();
});

test('Notificaciones y comunicaciones: activar un aviso y editar su plantilla, sin correo configurado', async () => {
  await page.goto('/configuracion/comunicaciones');
  await expect(page.getByTestId('outbound-warning')).toContainText('está apagado');
  const rule = page.locator('[data-event="PAYMENT_RECEIPT"]');
  const toggle = rule.getByRole('checkbox');
  await expect(toggle).not.toBeChecked();
  await toggle.check();
  await expect(page.getByText(/Solo se enviará lo que ocurra desde ahora/)).toBeVisible();
  await page.reload();
  await expect(page.locator('[data-event="PAYMENT_RECEIPT"]').getByRole('checkbox')).toBeChecked();

  const capture = process.env['CLIENT_EMAIL_CAPTURE_DIR'];
  if (capture) await page.screenshot({ path: `${capture}/avisos-automaticos.png`, fullPage: true });

  await page.locator('.communications-navigation').getByRole('button', { name: /Plantillas/ }).click();
  const body = page.locator('textarea[name="body"]');
  await expect(body).toHaveValue(/Hola \{\{clientName\}\}/);
  await body.fill('Hola {{secreto}}');
  await page.getByRole('button', { name: 'Vista previa' }).click();
  await expect(page.getByRole('alert')).toContainText('no está disponible');
  await page.getByRole('button', { name: 'Guardar plantilla' }).click();
  await expect(page.getByRole('alert')).toContainText('no está disponible');
  await body.fill('Estimado {{clientName}}, recibimos {{amount}}.');
  await page.getByRole('button', { name: 'Vista previa' }).click();
  await expect(page.getByTestId('template-preview')).toContainText('Estimado María Pérez');
  await page.getByRole('button', { name: 'Guardar plantilla' }).click();
  await expect(page.getByText('Plantilla guardada.')).toBeVisible();
  if (capture) await page.screenshot({ path: `${capture}/plantillas.png`, fullPage: true });

  await page.locator('.communications-navigation').getByRole('button', { name: /Servicio de correo/ }).click();
  const service = page.getByTestId('email-service');
  await expect(service).toContainText('La contraseña se guarda cifrada');
  await service.locator('select[name="preset"]').selectOption('google');
  await expect(service.locator('input[name="host"]')).toHaveValue('smtp.gmail.com');
  await expect(service.getByRole('button', { name: 'Probar conexión' })).toBeDisabled();
  if (capture) await page.screenshot({ path: `${capture}/servicio-correo.png`, fullPage: true });

  await page.locator('.communications-navigation').getByRole('button', { name: /Historial/ }).click();
  await expect(page.getByTestId('communications-history')).toContainText('no confirma que llegó al buzón');
  await expect(page.getByTestId('communications-history')).toContainText('No hay correos con estos filtros');
  if (capture) await page.screenshot({ path: `${capture}/historial.png`, fullPage: true });

  await page.locator('.communications-navigation').getByRole('button', { name: /Avisos automáticos/ }).click();
  await page.locator('[data-event="PAYMENT_RECEIPT"]').getByRole('checkbox').uncheck();
  await expect(page.getByText(/desactivado/).first()).toBeVisible();
});

test('un móvil ve la configuración sin desbordes', async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/configuracion/comunicaciones');
  await expect(page.locator('[data-event="PAYMENT_RECEIPT"]')).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  await page.setViewportSize({ width: 1280, height: 800 });
});
