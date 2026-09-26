import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const root = new URL('../', import.meta.url);
const source = (path: string) =>
  readFileSync(new URL(path, root), 'utf8');
const database = (path: string) =>
  readFileSync(new URL(`../database/${path}`, root), 'utf8');
const frontend = (path: string) =>
  readFileSync(new URL(`../frontend/src/app/${path}`, root), 'utf8');

test('accounting integration posts a balanced entry per confirmed operation, decoupled from Caja', () => {
  const migration = database('algocredito_upgrade_063_accounting_integration.sql');
  const repository = source('src/modules/accounting/accounting.repository.ts');
  const ledger = source('src/modules/accounting/accounting-ledger.service.ts');
  const service = source('src/modules/accounting/accounting.service.ts');
  const permissions = source('src/core/security/permissions.ts');
  const routes = source('src/modules/accounting/accounting.routes.ts');

  // Catálogo de cuentas, mapeo, períodos y libro diario, todos configurables.
  for (const table of [
    'accounting_chart_of_accounts', 'accounting_periods',
    'accounting_operation_mappings', 'accounting_journal_entries',
    'accounting_journal_lines', 'accounting_unmapped_operations',
    'accounting_export_batches'
  ]) {
    assert.match(migration, new RegExp(`CREATE TABLE IF NOT EXISTS ${table}`));
  }

  // Cada evento contable registra tenant, sucursal, fecha operativa, moneda,
  // referencia de origen, cuentas, monto, descripción, estado, idempotencia.
  for (const column of [
    'tenant_id', 'branch_id', 'operational_date', 'currency', 'source_type',
    'source_id', 'amount', 'description', 'status', 'idempotency_key'
  ]) {
    assert.match(migration, new RegExp(`${column}[a-z_ ]*(uuid|varchar|date|char|numeric)`));
  }
  assert.match(migration, /UNIQUE \(tenant_id, idempotency_key\)/);

  // Débito = crédito, verificado en PostgreSQL con una restricción diferida.
  assert.match(migration, /CREATE CONSTRAINT TRIGGER accounting_entry_balanced_063/);
  assert.match(migration, /DEFERRABLE INITIALLY DEFERRED/);
  assert.match(migration, /ACCOUNTING_ENTRY_NOT_BALANCED/);

  // Prevención de duplicados e idempotencia natural por origen.
  assert.match(repository, /ON CONFLICT \(tenant_id, idempotency_key\) DO NOTHING/);

  // Un asiento confirmado nunca se edita ni se borra.
  assert.match(migration, /ACCOUNTING_ENTRY_IMMUTABLE/);
  assert.match(migration, /ACCOUNTING_ENTRY_CANNOT_BE_DELETED/);
  assert.match(migration, /ACCOUNTING_LINE_IMMUTABLE/);

  // Reversos mediante asientos compensatorios, nunca editando el original.
  assert.match(ledger, /export async function reverseAccountingEvent/);
  assert.match(ledger, /direction === 'DEBIT' \? 'CREDIT' : 'DEBIT'/);
  assert.match(ledger, /reversal_of_entry_id/);

  // Períodos contables abiertos y cerrados.
  assert.match(migration, /CREATE TRIGGER accounting_entry_period_open_063/);
  assert.match(migration, /ACCOUNTING_PERIOD_CLOSED/);
  // Desde la 124 el cierre y la reapertura son funciones formales de la base
  // (bloqueadores calculados para toda la empresa, actor, motivo y rastro);
  // el repositorio no escribe el estado por su cuenta ni acepta un preflight
  // del cliente.
  assert.match(repository, /export async function closePeriodInDatabase/);
  assert.match(repository, /accounting_period_close_124\(/);
  assert.match(repository, /export async function reopenPeriodInDatabase/);
  assert.match(repository, /accounting_period_reopen_124\(/);
  assert.match(repository, /accounting_period_blockers_124\(/);
  assert.match(repository, /accounting_period_for_date_124\(/);
  assert.match(repository, /accounting_entry_mark_reversed_124\(/);
  assert.doesNotMatch(repository, /SET status = 'CLOSED'/);
  assert.doesNotMatch(repository, /UPDATE accounting_journal_entries\s+SET status = 'REVERSED'/);
  assert.doesNotMatch(repository, /accounting_period_transition_12/);

  // Catálogo configurable por tenant y mapeo entre tipos de operación y
  // cuentas, resuelto por sucursal, moneda y especificidad.
  assert.match(repository, /export async function createAccount/);
  assert.match(repository, /export async function saveMapping/);
  assert.match(repository, /export async function resolveMapping/);
  assert.match(repository, /ORDER BY \((?:mapping\.)?branch_id IS NOT NULL\) DESC/);

  // Exportación para sistemas contables externos y reporte de operaciones
  // sin contabilizar.
  assert.match(repository, /export async function createExportBatch/);
  assert.match(repository, /export async function unaccountedOperations/);
  assert.match(repository, /export async function reconciliation/);

  // Precisión monetaria: nunca punto flotante.
  assert.match(ledger, /moneyToMinor/);
  assert.match(ledger, /minorToMoneyText/);
  assert.doesNotMatch(ledger, /parseFloat|Number\(input\.amount\)/);

  // Desacoplado: el motor no importa nada de Caja, Pagos ni Préstamos.
  assert.doesNotMatch(ledger, /from '\.\.\/cash\//);
  assert.doesNotMatch(ledger, /from '\.\.\/payments\//);
  assert.doesNotMatch(ledger, /from '\.\.\/loans\//);

  // Permisos propios; mapeo, períodos, cuentas y exportación son sensibles.
  assert.match(permissions, /'accounting\.view'/);
  assert.match(
    permissions,
    /OWNER_ONLY_GRANT_PERMISSIONS[\s\S]*'accounting\.accounts\.manage'[\s\S]*'accounting\.mappings\.manage'[\s\S]*'accounting\.period\.manage'/
  );

  // Rutas expuestas para catálogo, mapeo, períodos, libro diario, sin
  // contabilizar, reportes y exportación.
  assert.match(routes, /\/accounting\/accounts/);
  assert.match(routes, /\/accounting\/mappings/);
  assert.match(routes, /\/accounting\/periods\/:periodId\/close/);
  assert.match(routes, /\/accounting\/entries/);
  assert.match(routes, /\/accounting\/unmapped\/:unmappedId\/resolve/);
  assert.match(routes, /\/accounting\/reports\/reconciliation/);
  assert.match(routes, /\/accounting\/exports/);

  // El origen no se bloquea si falta el mapeo: queda en cola, no se aborta.
  assert.match(service, /resolveUnmapped/);
  assert.match(ledger, /accounting_unmapped_operations|insertUnmapped/);
});

test('every listed financial operation calls the accounting ledger from its own module', () => {
  const cashVault = source('src/modules/cash/cash-vault.service.ts');
  const cashFundDelivery = source('src/modules/cash/cash-fund-delivery.service.ts');
  const cashService = source('src/modules/cash/cash.service.ts');
  const cashTransfers = source('src/modules/cash/cash-transfers.service.ts');
  const cashDifferences = source('src/modules/cash/cash-differences.service.ts');
  const paymentRegistration = source('src/modules/payments/payment-registration.service.ts');
  const paymentVoid = source('src/modules/payments/payment-void.service.ts');
  const loanLifecycle = source('src/modules/loans/loan-lifecycle.service.ts');
  const financialOperations = source(
    'src/modules/financial-operations/financial-operations.service.ts'
  );

  // Apertura y fondeo de bóveda; retiro de bóveda.
  assert.match(cashVault, /operationType: 'VAULT_FUNDING'/);
  assert.match(cashVault, /operationType: 'VAULT_WITHDRAWAL'/);
  // Entrega de fondos al oficial; devolución del oficial a bóveda.
  assert.match(cashVault, /operationType: 'OFFICER_FUNDING'/);
  assert.match(cashVault, /operationType: 'OFFICER_FUND_RETURN'/);
  // Cierre de bóveda: constancia, no mueve dinero por sí mismo.
  assert.match(cashVault, /recordAccountingCheckpoint/);
  assert.match(cashVault, /operationType: 'VAULT_CLOSURE'/);

  // Entrega de fondos al cajero y su devolución.
  assert.match(cashFundDelivery, /'CASHIER_FUNDING'/);
  assert.match(cashFundDelivery, /'CASHIER_FUND_RETURN'/);

  // Entradas y salidas de efectivo; depósitos y retiros bancarios; reverso.
  assert.match(cashService, /'BANK_DEPOSIT'/);
  assert.match(cashService, /'BANK_WITHDRAWAL'/);
  assert.match(cashService, /accountingLedger\.recordAccountingEvent/);
  assert.match(cashService, /accountingLedger\.reverseAccountingEvent/);
  // Cierre de caja: constancia auditable.
  assert.match(cashService, /recordAccountingCheckpoint/);
  assert.match(cashService, /operationType: 'CASHIER_CLOSURE'/);

  // Transferencias, en sus seis variantes, y su reverso.
  assert.match(cashTransfers, /VAULT_TO_OFFICER: 'OFFICER_FUNDING'/);
  assert.match(cashTransfers, /VAULT_TO_VAULT: 'CASH_TRANSFER'/);
  assert.match(cashTransfers, /accountingLedger\.reverseAccountingEvent/);

  // Sobrantes y faltantes.
  assert.match(cashDifferences, /'SHORTAGE' : 'OVERAGE'/);
  assert.match(cashDifferences, /recordAccountingEvent/);

  // Pagos de préstamos y su reverso (anulación): la cuenta la decide el
  // método, nunca una cuenta fija.
  assert.match(paymentRegistration, /operationType: paymentOperationType\(data\.method\)/);
  assert.match(paymentVoid, /reverseAccountingEvent/);
  assert.match(paymentVoid, /paymentOperationType\(String\(payment\.method\)\)/);

  // Desembolsos y su reverso.
  assert.match(loanLifecycle, /operationType: disbursementOperationType\(data\.method\)/);
  assert.match(financialOperations, /reverseAccountingEvent/);
  assert.match(financialOperations, /disbursementOperationType\(String\(operation\.method\)\)/);
});

test('Angular shows the chart of accounts, mapping, periods, ledger, unmapped queue and exports', () => {
  const page = frontend('features/accounting/pages/accounting.page.html');
  const books = frontend('features/accounting/components/accounting-books.component.html');
  const facade = frontend('features/accounting/application/accounting-overview.facade.ts');
  const permissionGuardRoutes = frontend('app.routes.ts');

  // 138: Contabilidad → Plan de cuentas, en árbol, con la configuración contable.
  assert.match(page, /Plan de cuentas/);
  assert.match(page, /Configuración contable/);
  assert.match(page, /role="treegrid"/);
  assert.match(page, /Mapeo entre operaciones y cuentas/);
  assert.match(page, /Períodos contables/);
  assert.match(page, /<app-accounting-books\s*\/>/);
  assert.match(books, /Libro diario/);
  assert.match(page, /sin cuenta configurada/);
  // 122: la conciliación vive en Control (caja física por roles, cartera,
  // cobertura, balance de comprobación), no en un formulario por UUID.
  assert.match(page, /Conciliación de caja física/);
  assert.match(page, /Conciliación de cartera/);
  assert.match(page, /Balance de comprobación/);
  assert.doesNotMatch(page, /UUID de sucursal/);
  assert.match(page, /Exportación hacia sistemas contables externos/);

  // Angular solo consulta y muestra; nunca resuelve cuentas ni asienta nada.
  assert.doesNotMatch(facade, /debitAccountId.*=.*resolve|INSERT INTO|accounting_journal/);

  assert.match(permissionGuardRoutes, /'contabilidad'.*'accounting\.view'|accounting\.view.*contabilidad/);
});
