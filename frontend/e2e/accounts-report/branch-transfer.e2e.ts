import { test, expect, type Page } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { openSidebarLink } from '../navigation';

/**
 * Transferencia entre sucursales (193) con la API real (DPoP, RLS) y PostgreSQL desechable. La semilla (BRANCH_TRANSFER_E2E=1)
 * crea «Sucursal Norte» y una segunda cuenta de la misma titular en ella. La interfaz identifica la cuenta de otra sucursal,
 * confirma ambas sucursales, ejecuta, muestra el comprobante y el Panel de cuentas no la cuenta como captación ni retiro.
 * Capturas con ACCOUNTS_REPORT_DIR.
 */
const work = process.env['ONBOARDING_E2E_WORK'];
if (!work?.startsWith('/tmp/algocredito-onboarding-e2e.')) throw new Error('Use el harness desechable.');
const ready = JSON.parse(readFileSync(resolve(work, 'ready.json'), 'utf8')) as {
  uiOrigin: string;
  accounts: Record<string, { username: string; password: string; accounts160: { integration: { accountId: string; accountNumber: string;
    branchTransfer?: { accountId: string; accountNumber: string; branchName: string };
    branchTransferOther?: { accountId: string; accountNumber: string; branchName: string } } } }>;
};
const out = process.env['ACCOUNTS_REPORT_DIR'];
let remaining = Number.POSITIVE_INFINITY, windowEndsAt = 0;
async function shot(page: Page, name: string) {
  if (!out) return;
  mkdirSync(out, { recursive: true });
  await page.screenshot({ path: `${out}/${test.info().project.name}-${name}.png`, animations: 'disabled', fullPage: true });
}
async function budget(page: Page, needed: number) {
  const probe = (await page.request.get(`${ready.uiOrigin}/api/platform/config`)).headers();
  if (Number.isFinite(Number(probe['ratelimit-remaining']))) { remaining = Number(probe['ratelimit-remaining']); windowEndsAt = Date.now() + Number(probe['ratelimit-reset']) * 1000; }
  if (remaining < needed) await page.waitForTimeout(Math.max(0, windowEndsAt - Date.now()) + 1000);
}
/** En tableta y móvil el menú lateral se cierra al navegar: se abre antes de cada visita. */
async function goAccounts(page: Page) {
  const menu = page.getByRole('button', { name: 'Abrir menú', exact: true });
  if (await menu.isVisible()) await menu.click();
  await openSidebarLink(page, /^Cuentas de clientes$/);
}
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
type Block = { period: { deposits: string; withdrawals: string }; bridge: { transfers: string }; byBranch: Array<{ name: string; balance: string }> };

for (const kind of ['own','other'] as const) test(`transferencia entre sucursales (${kind}): identificación, confirmación, comprobante y panel`, async ({ page }) => {
  test.setTimeout(240_000);
  await budget(page, 110);
  const account = ready.accounts[test.info().project.name]!;
  const { integration } = account.accounts160, remote = (kind==='own'?integration.branchTransfer:integration.branchTransferOther)!;
  expect(remote, 'la semilla debe crear la cuenta de la otra sucursal (BRANCH_TRANSFER_E2E=1)').toBeTruthy();
  await page.goto(`${ready.uiOrigin}/acceso`);
  await page.getByLabel(/Correo electrónico o usuario/i).fill(account.username);
  await page.locator('input[name="password"][autocomplete="current-password"]').fill(account.password);
  await page.getByRole('button', { name: /Entrar a mi cuenta/i }).click();
  await expect(page).not.toHaveURL(/\/acceso(?:\?|$)/);

  // Panel antes: el saldo por sucursal y la captación del período.
  const dashboardBefore = page.waitForResponse(r => new URL(r.url()).pathname === '/api/accounts/dashboard');
  await goAccounts(page);
  await page.getByTestId('accounts-tab-dashboard').click();
  const before = ((await (await dashboardBefore).json()) as { blocks: Block[] }).blocks[0]!;
  expect(before.byBranch.length, 'dos sucursales con cuentas').toBe(2);

  // Cuenta de origen → transferencia a la cuenta del mismo titular en la otra sucursal.
  await page.getByRole('tab', { name: /^Cuentas/ }).click();
  await page.getByText(integration.accountNumber).first().click();
  await expect(page.getByTestId('account-number')).toContainText(integration.accountNumber);
  await page.getByTestId('transfer-new').click();
  await expect(page.getByTestId('transfer-form')).toBeVisible();
  const availableBefore = (await page.getByTestId('transfer-available').textContent())!;
  await page.getByTestId('transfer-destination').fill(remote.accountNumber);
  const looked = page.waitForResponse(r => /\/transfers\/destination\?/.test(r.url()));
  await page.getByTestId('transfer-lookup').click();
  expect((await looked).status()).toBe(200);
  const card = page.getByTestId('transfer-destination-card');
  await expect(card).toContainText(remote.accountNumber);
  await expect(page.getByTestId('transfer-destination-branch')).toContainText(remote.branchName);
  await expect(page.getByTestId('transfer-destination-branch')).toContainText('Otra sucursal');
  await expect(page.getByTestId('transfer-destination-holder')).toContainText(kind==='own'?'mismo titular':'otro titular');
  await page.getByTestId('transfer-amount').fill('50');
  await page.getByTestId('transfer-concept').fill('Entre sucursales');
  expect(await overflow(page)).toBeLessThanOrEqual(1);
  await shot(page, kind+'-'+'transferencia-sucursales-formulario');
  await expect(page.getByTestId('account-transfers')).not.toContainText('solo a cuentas del mismo titular');
  if(out)await page.getByTestId('account-transfers').screenshot({path:`${out}/${test.info().project.name}-${kind}-transfer-component.png`,animations:'disabled'});
  await page.getByTestId('transfer-review').click();
  await expect(page.getByTestId('transfer-summary')).toContainText('50.00');
  await expect(page.getByTestId('transfer-summary-destination-branch')).toContainText(remote.branchName);
  const sent = page.waitForResponse(r => /\/api\/accounts\/[^/]+\/transfers$/.test(r.url()) && r.request().method() === 'POST');
  await page.getByTestId('transfer-submit').click();
  const result = await sent;
  expect(result.status()).toBe(201);
  const body = await result.json() as { destinationBranchName: string; status: string };
  expect([body.status, body.destinationBranchName]).toEqual(['EXECUTED', remote.branchName]);
  await expect(page.getByTestId('transfer-voucher')).toContainText(/MOV-\d{4}-\d{6}/);
  await expect(page.getByTestId('transfer-voucher')).toContainText(remote.branchName);
  await expect(page.getByTestId('transfer-voucher-amount')).toContainText('50.00');
  await shot(page, kind+'-'+'transferencia-sucursales-comprobante');

  // La transferencia aparece también desde la cuenta de destino (otra sucursal) y su saldo la refleja.
  await goAccounts(page);
  await page.getByRole('tab', { name: /^Cuentas/ }).click();
  await page.getByText(remote.accountNumber).first().click();
  await expect(page.getByTestId('account-number')).toContainText(remote.accountNumber);
  await expect(page.getByTestId('account-balance')).toContainText('50.00 DOP');
  await expect(page.getByTestId('transfers-table')).toContainText('Recibida');

  // Panel después: las transferencias internas no son captación ni retiro y el saldo se movió entre sucursales.
  const dashboardAfter = page.waitForResponse(r => new URL(r.url()).pathname === '/api/accounts/dashboard');
  await goAccounts(page);
  await page.getByTestId('accounts-tab-dashboard').click();
  const after = ((await (await dashboardAfter).json()) as { blocks: Block[] }).blocks[0]!;
  expect(after.period.deposits).toBe(before.period.deposits);
  expect(after.period.withdrawals).toBe(before.period.withdrawals);
  expect(after.bridge.transfers).toBe('0.00');
  const cents = (value: string) => Math.round(Number(value) * 100);
  const move = (name: string) => cents(after.byBranch.find(b => b.name === name)!.balance) - cents(before.byBranch.find(b => b.name === name)!.balance);
  expect(move(remote.branchName)).toBe(5000);
  expect(move(before.byBranch.find(b => b.name !== remote.branchName)!.name)).toBe(-5000);
  await expect(page.getByTestId('kpi-balance')).toBeVisible();
  expect(await overflow(page)).toBeLessThanOrEqual(1);
  await shot(page, kind+'-'+'panel-tras-transferencia');
  void availableBefore;
});
