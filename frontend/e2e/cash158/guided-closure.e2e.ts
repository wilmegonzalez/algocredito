import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';

type Credentials = { username: string; password: string };
const work = process.env['ONBOARDING_E2E_WORK'];
if (!work?.startsWith('/tmp/algocredito-onboarding-e2e.')) throw new Error('Use el arnés desechable.');
const ready = JSON.parse(readFileSync(resolve(work, 'ready.json'), 'utf8')) as {
  uiOrigin: string;
  accounts: Record<string, Credentials & { tenantId: string; cash158: {
    guided: (Credentials & { name: string })[]; reader: Credentials
  } }>;
};
const historical = process.env.CASH_HISTORICAL_UI_E2E === '1';

async function seedTerminalCustody(tenantId: string) {
  const database = new URL(process.env.APP_E2E_DISPOSABLE_DATABASE_URL ?? '');
  if (database.hostname !== '127.0.0.1' || database.port === '5432' || database.pathname !== '/onboarding_e2e_test') {
    throw new Error('La custodia legada solo se siembra en el clúster desechable.');
  }
  const client = new pg.Client({ connectionString: database.href });
  await client.connect();
  try {
    const result = await client.query(`UPDATE cash_officer_custodies SET status='CLOSED', closed_at=now()
      WHERE tenant_id=$1 AND status='OPEN'`, [tenantId]);
    expect(result.rowCount).toBe(1);
  } finally {
    await client.end();
  }
}

async function login(page: Page, credentials: Credentials) {
  await page.route('**/*', route => new URL(route.request().url()).origin === ready.uiOrigin
    ? route.continue() : route.abort());
  await page.goto(ready.uiOrigin + '/acceso');
  await page.getByLabel(/Correo electrónico o usuario/i).fill(credentials.username);
  await page.locator('input[autocomplete="current-password"]').fill(credentials.password);
  await page.getByRole('button', { name: /Iniciar sesión/i }).click();
  await expect(page).not.toHaveURL(/\/acceso(?:\?|$)/);
  await page.waitForLoadState('networkidle');
}

const button = (root: Page | Locator, name: string) => root.getByRole('button', { name, exact: true });
const count = async (dialog: Locator, quantity: number) => {
  await dialog.getByRole('spinbutton', { name: /billete de.*2[,.]000/i }).fill(String(quantity));
};
const submit = async (dialog: Locator) => {
  await dialog.locator('button[type="submit"]').click();
  await expect(dialog).toBeHidden({ timeout: 6000 });
};
const refresh = async (page: Page) => {
  await button(page, 'Actualizar').click();
  await expect(button(page, 'Actualizar')).toBeEnabled();
};

test(historical ? 'Recuperación de efectivo con custodia original terminal y aprobación independiente'
  : 'Cierre guiado de dos cajeros, devolución cancelada y recuento independiente', async ({ page: officer }, info) => {
  const account = ready.accounts[info.project.name];
  const [first, second] = account.cash158.guided;
  const errors: string[] = [];
  const observe = (page: Page) => page.on('pageerror', error => errors.push(error.message));
  observe(officer);
  const drawer = async (actor: Credentials) => {
    const isolated = await officer.context().browser()!.newContext({
      viewport: info.project.use.viewport,
      isMobile: info.project.use.isMobile,
      hasTouch: info.project.use.hasTouch
    });
    const page = await isolated.newPage();
    observe(page);
    await login(page, actor);
    await page.goto(ready.uiOrigin + '/caja');
    return page;
  };
  const confirmCount = async (page: Page, title: string) => {
    const dialog = page.getByRole('dialog', { name: title, exact: true });
    await expect(dialog.getByRole('spinbutton', { name: /billete de.*2[,.]000/i })).toHaveValue('0');
    await count(dialog, 1);
    await submit(dialog);
  };

  await login(officer, account);
  await officer.goto(ready.uiOrigin + '/caja?grupo=boveda&vista=cash');
  const vault = officer.locator('app-cash-vault-panel');
  await expect(vault.getByText(/Está pendiente el día.*Termina sus cajas y custodia/)).toBeVisible();
  await expect(button(vault, 'Fondear')).toBeDisabled();
  await expect(button(vault, 'Abrir día')).toBeDisabled();
  await button(vault, 'Cerrar día').press('Enter');
  await submit(officer.getByRole('dialog'));
  await expect(button(vault, 'Abrir día')).toBeEnabled();
  await button(vault, 'Abrir día').focus();
  await button(vault, 'Abrir día').press('Enter');
  await submit(officer.getByRole('dialog'));
  await expect(vault.getByText('Día abierto', { exact: true })).toBeVisible();
  await button(vault, 'Fondear').click();
  let dialog = officer.getByRole('dialog');
  await dialog.getByLabel('Monto *').fill('20000');
  await dialog.getByLabel('Motivo *').fill('Fondo inicial de la prueba');
  await count(dialog, 10);
  await submit(dialog);
  await expect(vault.getByText(/20,000\.00/)).toBeVisible();
  await button(vault, 'Abrir mi custodia').press('Enter');
  dialog = officer.getByRole('dialog');
  await count(dialog, 2);
  await submit(dialog);

  const drawers = [await drawer(first), await drawer(second)];
  try {
    for (const [index, actor] of [first, second].entries()) {
      const cashier = drawers[index];
      await expect(cashier.getByText(/registra la entrega del fondo inicial/)).toBeVisible();
      const assignment = vault.locator('.delivery-row').filter({ hasText: actor.name });
      await button(assignment, 'Entregar fondo inicial').click();
      dialog = officer.getByRole('dialog');
      await dialog.getByLabel('Motivo *').fill('Entrega inicial de la jornada');
      await count(dialog, 1);
      await submit(dialog);
      await refresh(cashier);
      await button(cashier, 'Abrir caja: confirmar fondo').click();
      await confirmCount(cashier, 'Confirmar recepción de fondo');
      await expect(button(cashier, 'Transferir')).toHaveCount(0);
    }

    await button(officer, 'Nueva transferencia').click();
    const transfer = officer.getByRole('dialog', { name: 'Nueva transferencia de efectivo' });
    await transfer.getByLabel('Flujo *').selectOption('OFFICER_TO_CASHIER');
    const receivers = transfer.getByLabel('Quién recibe *').locator('option');
    await expect(receivers).toHaveText([
      'Selecciona personal de caja asignado', /Cajero de jornada [12] · Gaveta [12]/, /Cajero de jornada [12] · Gaveta [12]/
    ]);
    await transfer.getByLabel('Quién recibe *').selectOption({ label: 'Cajero de jornada 1 · Gaveta 1' });
    await expect(transfer.getByLabel('Caja involucrada *').locator('option:checked')).toContainText('Gaveta 1');
    await transfer.getByLabel('Flujo *').selectOption('VAULT_TO_VAULT');
    await transfer.getByLabel('Sucursal de destino *').selectOption({ label: 'Sucursal Norte (DOP)' });
    await expect(transfer.getByLabel('Quién recibe *')).toHaveCount(0);
    await expect(transfer.getByLabel('Caja involucrada *')).toHaveCount(0);
    await button(transfer, 'Cancelar').click();

    for (const [index, actor] of [first, second].entries()) {
      const cashier = drawers[index];
      await button(cashier, 'Cerrar caja').click();
      const ownDetail = cashier.getByRole('dialog', { name: /Jornada del/ });
      await count(ownDetail, 1);
      await button(ownDetail, 'Enviar cierre a revisión').click();
      const confirmation = cashier.getByRole('alertdialog', { name: 'Enviar el cierre a revisión' });
      await expect(confirmation.getByText('Sin diferencia', { exact: true })).toBeVisible();
      const submitted = cashier.waitForResponse(response =>
        response.request().method() === 'POST' && /\/cash\/sessions\/[^/]+\/submit$/.test(response.url()));
      await button(confirmation, 'Enviar a revisión').click();
      expect((await submitted).ok()).toBe(true);
      await expect(ownDetail.getByRole('button', { name: 'Aprobar cierre', exact: true })).toHaveCount(0);

      await refresh(officer);
      const blocker = vault.locator('.delivery-row').filter({ hasText: actor.name })
        .filter({ has: button(officer, 'Ver jornada') });
      await button(blocker, 'Ver jornada').click();
      const review = officer.getByRole('dialog', { name: /Jornada del/ });
      await button(review, 'Aprobar cierre').click();
      let action = officer.getByRole('dialog', { name: 'Aprobar cierre', exact: true });
      await action.getByLabel('Motivo *').fill('Conteo conciliado por el revisor');
      await submit(action);
      await expect(button(review, 'Cierre definitivo')).toBeDisabled();

      if (historical) {
        // Los dos fondos ya están confirmados y la custodia original tiene
        // saldo físico cero. Se reproduce el estado admitido por el legado.
        await seedTerminalCustody(account.tenantId);
        await button(review, 'Cerrar detalle').click();
        await refresh(officer);
        await button(vault, 'Abrir mi custodia').click();
        const custodyDialog = officer.getByRole('dialog', { name: 'Abrir mi custodia' });
        await count(custodyDialog, 1);
        await submit(custodyDialog);
        await button(blocker, 'Ver jornada').click();
        await button(review, 'Solicitar recuperación de efectivo').click();
        const recovery = officer.getByRole('dialog', { name: 'Recuperación de efectivo' });
        await expect(recovery.getByLabel('Monto *')).toHaveValue('2000');
        await recovery.getByLabel('Motivo *', { exact: true }).fill('Recuperación de la jornada legada');
        await recovery.getByLabel('Justificación de la excepción *').fill('La custodia original terminó con sus billetes entregados');
        await submit(recovery);
        const transferRow = (page: Page) => page.getByRole('row').filter({ hasText: 'Recuperación de la jornada legada' });
        await expect(button(transferRow(officer), 'Aprobar')).toHaveCount(0);
        const reviewerContext = await officer.context().browser()!.newContext({
          viewport: info.project.use.viewport, isMobile: info.project.use.isMobile, hasTouch: info.project.use.hasTouch
        });
        try {
          const reviewer = await reviewerContext.newPage();
          await login(reviewer, account.cash158.reader);
          await reviewer.goto(ready.uiOrigin + '/caja?grupo=boveda&vista=cash');
          await button(transferRow(reviewer), 'Aprobar').click();
          await reviewer.getByLabel(/Motivo \(mínimo/).fill('Recuento y origen revisados de manera independiente');
          await button(reviewer, 'Confirmar decisión').click();
          await expect(transferRow(reviewer).getByText('Aprobado', { exact: true })).toBeVisible();
          await button(ownDetail, 'Cerrar detalle').click();
          await cashier.goto(ready.uiOrigin + '/caja?grupo=boveda&vista=cash');
          await button(transferRow(cashier), 'Despachar').click();
          const dispatch = cashier.getByRole('dialog', { name: /^Despachar / });
          await count(dispatch, 1);
          await button(dispatch, 'Despachar efectivo').click();
          await expect(dispatch).toBeHidden();
          await refresh(officer);
          await button(transferRow(officer), 'Confirmar recepción').click();
          const receipt = officer.getByRole('dialog', { name: /^Confirmar recepción de / });
          await count(receipt, 1);
          await button(receipt, 'Confirmar recepción').click();
          await expect(receipt).toBeHidden();
          await refresh(reviewer);
          await button(transferRow(reviewer), 'Conciliar').click();
          await expect(transferRow(reviewer).getByText('Conciliada', { exact: true })).toBeVisible();
          await refresh(officer);
          await button(blocker, 'Ver jornada').click();
          await button(review, 'Cierre definitivo').click();
          const close = officer.getByRole('dialog', { name: 'Cerrar definitivamente', exact: true });
          await close.getByLabel('Motivo *').fill('Recuperación histórica conciliada');
          await submit(close);
          await expect(review.getByText('Cerrada', { exact: true }).first()).toBeVisible();
        } finally {
          await reviewerContext.close();
        }
        return;
      }

      await button(ownDetail, 'Cerrar detalle').click();
      await refresh(cashier);
      await button(cashier, 'Continuar cierre de caja').click();
      const recordReturn = async () => {
        await button(ownDetail, 'Devolver efectivo al oficial').click();
        await count(ownDetail, 1);
        await ownDetail.getByRole('textbox', { name: 'Motivo', exact: true }).fill('Devolución de fondo de apertura');
        await button(ownDetail, 'Registrar devolución').click();
        await expect(ownDetail.getByText(/pendiente de confirmación por quien recibe/)).toBeVisible();
      };
      await recordReturn();
      if (index === 0) {
        await button(ownDetail, 'Cancelar devolución pendiente').click();
        const cancel = cashier.getByRole('alertdialog', { name: 'Cancelar entrega pendiente' })
          .or(cashier.getByRole('dialog', { name: 'Cancelar entrega pendiente', exact: true }));
        await cancel.getByLabel('Motivo de cancelación').fill('Corregir el registro antes de la entrega');
        await button(cancel, 'Cancelar entrega').click();
        await expect(button(ownDetail, 'Devolver efectivo al oficial')).toBeVisible();
        await recordReturn();
      }
      await button(review, 'Actualizar estado de entrega').click();
      await button(review, 'Contar y confirmar recepción').click();
      await confirmCount(officer, 'Confirmar devolución del cajero');
      await button(ownDetail, 'Actualizar estado de entrega').click();
      await expect(button(ownDetail, 'Cancelar devolución pendiente')).toHaveCount(0);
      await expect(ownDetail.getByText(/Efectivo entregado o sin saldo pendiente/)).toBeVisible();

      await button(review, 'Cierre definitivo').click();
      action = officer.getByRole('dialog', { name: 'Cerrar definitivamente', exact: true });
      await action.getByLabel('Motivo *').fill('Jornada sin efectivo pendiente');
      await submit(action);
      await expect(review.getByText('Cerrada', { exact: true }).first()).toBeVisible();
      await button(review, 'Cerrar detalle').click();
      await refresh(officer);
      if (index === 0) {
        await expect(vault.getByText(/Jornadas pendientes: 1/)).toBeVisible();
        await expect(button(vault, 'Declarar cuadre')).toBeDisabled();
        await expect(button(drawers[1], 'Cerrar caja')).toBeEnabled();
      }
    }
    await button(vault, 'Declarar cuadre').click();
    dialog = officer.getByRole('dialog');
    await count(dialog, 2);
    await submit(dialog);
    await button(vault, 'Cerrar custodia').click();
    dialog = officer.getByRole('dialog');
    await dialog.getByLabel('Motivo *').fill('Bóveda recibe el efectivo contado');
    await submit(dialog);
    await expect(button(vault, 'Reabrir custodia para completar pendientes')).toHaveCount(0);
    await button(vault, 'Cerrar día').click();
    dialog = officer.getByRole('dialog');
    await dialog.getByRole('spinbutton', { name: /cantidad contada de.*2[,.]000/i }).fill('10');
    const closedDay = officer.waitForResponse(response =>
      response.request().method() === 'POST' && response.url().endsWith('/cash/vaults/day/close'));
    await submit(dialog);
    expect(await (await closedDay).json()).toMatchObject({ balanced: true, closingDeclared: 20000 });
    await expect(vault.getByText('Día cerrado', { exact: true })).toBeVisible();
    await expect(button(vault, 'Fondear')).toBeDisabled();
    for (const page of [officer, ...drawers]) {
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    }
    expect(errors).toEqual([]);
  } catch (error) {
    for (const [index, page] of drawers.entries()) {
      await info.attach(`gaveta-${index + 1}-diálogos.txt`, {
        body: await page.locator('[role="dialog"]').evaluateAll(nodes => nodes.map(node => ({
          title: node.querySelector('h2')?.textContent,
          labels: [...node.querySelectorAll('input')].map(input => input.getAttribute('aria-label')),
          hidden: !!node.closest('[aria-hidden="true"]')
        })).map(node => JSON.stringify(node)).join('\n')), contentType: 'text/plain'
      });
    }
    throw error;
  } finally {
    await Promise.all(drawers.map(page => page.context().close()));
  }
});
