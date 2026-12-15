import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  cashConfigurationSchema,
  cashDailySummarySchema,
  openCashSessionSchema,
  submitCashSessionSchema,
  transferCashierSchema,
  vaultDayCountSchema
} from '../src/modules/cash/cash.schemas.js';
import { isPaymentSupportPath } from '../src/modules/cash/cash-module.middleware.js';

const root = new URL('../', import.meta.url);
const source = (path: string) =>
  readFileSync(new URL(path, root), 'utf8');
const database = (path: string) =>
  readFileSync(new URL(`../database/${path}`, root), 'utf8');
const frontend = (path: string) =>
  readFileSync(new URL(`../frontend/src/app/${path}`, root), 'utf8');

const methods = [
  'CASH',
  'TRANSFER',
  'BANK_DEPOSIT',
  'CARD',
  'CHECK',
  'DIRECT_DEBIT',
  'DIGITAL',
  'OTHER'
] as const;

test('vault day accepts an omitted or blank observation and explains invalid notes in Spanish', () => {
  const id = '8f14e45f-ceea-4f67-a3c9-0f5e0e1a7b11';
  const input = { branchId: id, currency: 'DOP', lines: [], idempotencyKey: id };
  for (const notes of [undefined, '', '   ']) {
    assert.equal(vaultDayCountSchema.parse({ ...input, notes }).notes, '');
  }
  assert.equal(vaultDayCountSchema.parse({ ...input, notes: '  Conteo revisado  ' }).notes, 'Conteo revisado');
  for (const [notes, message] of [['abc', /al menos 5 caracteres/], ['a'.repeat(1001), /1000 caracteres/]] as const) {
    assert.throws(() => vaultDayCountSchema.parse({ ...input, notes }), message);
  }
});

const validConfiguration = () => ({
  settings: {
    requireSessionForNonPrivileged: true,
    requireReview: true,
    latePaymentPolicy: 'POST_CLOSURE_ADJUSTMENT'
  },
  paymentMethods: methods.map((code) => ({
    code,
    name: code === 'CASH' ? 'Efectivo' : `Método ${code}`,
    requiresReference: code !== 'CASH',
    requiresEvidence: false,
    producesPhysicalCash: code === 'CASH',
    requiresBankReconciliation: code === 'TRANSFER',
    allowsDeferredConfirmation: code !== 'CASH',
    isActive: true
  })),
  reason: 'Configuración inicial segura'
});

test('ambulant mode keeps only payment support endpoints available', () => {
  assert.equal(isPaymentSupportPath('/settings'), true);
  assert.equal(isPaymentSupportPath('/cash/payment-methods'), true);
  assert.equal(isPaymentSupportPath('/sessions/eligible'), true);
  assert.equal(isPaymentSupportPath('/evidence/file-id/content'), true);
  assert.equal(isPaymentSupportPath('/sessions'), false);
  assert.equal(isPaymentSupportPath('/registers'), false);
  assert.equal(isPaymentSupportPath('/vaults'), false);
  assert.equal(isPaymentSupportPath('/reconciliation/differences'), false);
});

test('cash configuration is complete, tenant configurable and keeps cash active', () => {
  assert.equal(cashConfigurationSchema.parse(validConfiguration())
    .paymentMethods.length, 8);
  const inactiveCash = validConfiguration();
  inactiveCash.paymentMethods[0].isActive = false;
  assert.equal(cashConfigurationSchema.safeParse(inactiveCash).success, false);
  const duplicate = validConfiguration();
  duplicate.paymentMethods[7].code = 'CASH';
  assert.equal(cashConfigurationSchema.safeParse(duplicate).success, false);
});

test('cash reports accept only calendar dates and valid branch identifiers', () => {
  assert.equal(
    cashDailySummarySchema.parse({ date: '2026-07-31' }).date,
    '2026-07-31'
  );
  assert.equal(
    cashDailySummarySchema.safeParse({ date: '31/07/2026' }).success,
    false
  );
  assert.equal(
    cashDailySummarySchema.safeParse({ branchId: '' }).success,
    true
  );
});

test('cash opening and declarations reject ambiguous money and duplicate methods', () => {
  const opening = openCashSessionSchema.parse({
    cashRegisterId: 'd6ca62bb-cbf6-4fdd-970c-fdfc2e79f342',
    openingAmount: '100.25',
    idempotencyKey: 'cd6760d8-2402-407d-b202-dc4f4f8019ca'
  });
  assert.equal(opening.openingAmount, 100.25);
  assert.equal(openCashSessionSchema.safeParse({
    ...opening,
    openingAmount: 10.001
  }).success, false);
  const duplicate = submitCashSessionSchema.safeParse({
    declarations: [
      { method: 'CASH', declaredAmount: 10, evidenceUrls: [] },
      { method: 'CASH', declaredAmount: 10, evidenceUrls: [] }
    ],
    idempotencyKey: '7f177bd4-6f65-44f4-9369-b02932b8b717'
  });
  assert.equal(duplicate.success, false);
});

test('cash repository calculates from confirmed payments and compensating records', () => {
  const repository = source('src/modules/cash/cash.repository.ts');
  assert.match(repository, /payment\.status = 'CONFIRMED'/);
  assert.match(repository, /movement\.status = 'POSTED'/);
  // Reversals include open sessions, not just the post-closure subset.
  // Runtime reconciliation for both cases is in postgres-cash-p0.test.ts.
  assert.match(repository, /payment\.status = 'VOIDED'/);
  assert.match(repository, /payment\.voided_at AT TIME ZONE organization\.timezone/);
  assert.match(repository, /export async function dailyBreakdown/);
  assert.match(repository, /'BRANCH'::text AS dimension/);
  assert.match(repository, /'USER'::text AS dimension/);
  assert.match(repository, /'METHOD'::text AS dimension/);
  assert.match(repository, /'REGISTER'::text AS dimension/);
  assert.match(repository, /'CHANNEL'::text AS dimension/);
  assert.match(repository, /export async function closeOwnerSession/);
  assert.match(repository, /'CLOSED_DIRECT'/);
  assert.match(
    repository,
    /session\.operational_date::text AS operational_date/
  );
});

test('payments resolve session, branch, currency and direct-owner operation in backend', () => {
  const link = source('src/modules/cash/cash-payment-link.service.ts');
  const registration = source(
    'src/modules/payments/payment-registration.service.ts'
  );
  assert.match(link, /session\.branch_id !== input\.collectionBranchId/);
  assert.match(link, /session\.currency !== input\.currency/);
  assert.match(link, /input\.isTenantOwner === true/);
  assert.match(link, /cashLinkStatus: 'DIRECT_OWNER'/);
  assert.match(link, /cashLinkStatus: 'LATE_ADJUSTMENT'/);
  assert.match(registration, /resolvePaymentCashContext/);
  assert.match(registration, /cash_session_id/);
  assert.match(registration, /createPostClosureAdjustment/);
});

test('migration preserves legacy payments, RLS and tenant-branch foreign keys', () => {
  const migration = database('algocredito_upgrade_049_cash_reconciliation.sql');
  assert.match(migration, /'LEGACY_UNLINKED'/);
  assert.doesNotMatch(migration, /INSERT INTO cash_sessions[\s\S]*FROM payments/);
  assert.match(migration, /ALTER TABLE %I FORCE ROW LEVEL SECURITY/);
  assert.match(migration, /branch_scope_restriction_048/);
  assert.match(migration, /cash_sessions_one_active_register_048/);
  assert.match(migration, /cash_sessions_one_active_user_currency_048/);
  assert.match(migration, /UNIQUE \(tenant_id, payment_id, adjustment_type\)/);
  assert.match(migration, /numeric\(18,2\)/);
});

test('cash evidence is private, scanned and linked by immutable identifiers', () => {
  const migration = database('algocredito_upgrade_050_cash_evidence_files.sql');
  const evidence = source('src/modules/cash/cash-evidence.service.ts');
  const payment = source('src/modules/payments/payment-registration.service.ts');
  assert.match(migration, /CREATE TABLE IF NOT EXISTS cash_evidence_documents/);
  assert.match(migration, /ALTER TABLE cash_evidence_documents FORCE ROW LEVEL SECURITY/);
  assert.match(migration, /branch_scope_restriction_050/);
  assert.match(evidence, /validateSecureUpload/);
  assert.match(evidence, /storeSecureFile/);
  assert.match(evidence, /CASH_EVIDENCE_UPLOAD_DENIED/);
  assert.match(evidence, /assertAuthorizedBranch/);
  assert.match(payment, /attachPaymentEvidence/);
  assert.match(payment, /PAYMENT_EVIDENCE_INVALID/);
});

test('Angular exposes caja, secure evidence, declarations and explanations', () => {
  const page = [
    'features/cash/pages/cash.page.ts',
    'features/cash/pages/cash.page.html',
    'features/cash/components/cash-overview.component.html',
    'features/cash/components/cash-session-detail-dialog.component.html',
    'features/cash/components/cash-movement-dialog.component.html',
    'features/cash/components/cash-settings-dialog.component.html',
    'features/cash/domain/cash-page.logic.ts',
    'features/cash/application/cash-overview.facade.ts',
    'features/cash/application/cash-session-workflow.facade.ts'
  ].map(frontend).join('\n');
  const payments = [
    'features/payments/pages/payments.page.ts',
    'features/payments/components/payment-form-dialog.component.html',
    'features/payments/domain/payments-page.logic.ts'
  ].map(frontend).join('\n');
  assert.match(page, /Operación directa (?:del propietario|habilitada)/);
  assert.match(page, /Cerrar jornada directamente/);
  assert.match(page, /Cerrado directamente por el propietario/);
  assert.match(page, /Declaración de cierre/);
  assert.match(page, /Registrar movimiento/);
  assert.match(page, /Configuración de caja/);
  assert.match(page, /No se utiliza para corregir pagos/);
  assert.match(page, /Por persona(?: que cobró)?/);
  assert.match(page, /type="date"/);
  assert.match(page, /uploadClosureEvidence/);
  assert.match(page, /Evidencias protegidas/);
  assert.match(payments, /uploadPaymentEvidence/);
  assert.match(payments, /Evidencia validada y protegida/);
  assert.match(payments, /Debes abrir una jornada de caja/);
  assert.match(payments, /cashSessionId: form\.cashSessionId \|\| null/);
});

test('sensitive cash permissions remain backend owned', () => {
  const permissions = source('src/core/security/permissions.ts');
  const routes = source('src/modules/cash/cash.routes.ts');
  assert.match(permissions, /'cash\.reconciliation\.bypass'/);
  assert.match(permissions, /OWNER_ONLY_GRANT_PERMISSIONS/);
  assert.match(routes, /allowPermission\('cash\.sessions\.approve'\)/);
  assert.match(routes, /allowPermission\('cash\.movements\.reverse'\)/);
  assert.match(routes, /allowPermission\('cash\.registers\.manage'\)/);
  assert.match(routes, /\/cash\/reports\.csv/);
  assert.match(routes, /\/cash\/evidence/);
});

test('cashier and cash officer are distinct backend-owned profiles', () => {
  const permissions = source('src/core/security/permissions.ts');
  assert.match(permissions, /'cash\.cashiers\.manage'/);
  assert.match(permissions, /'cash\.sessions\.fund'/);
  assert.match(permissions, /code: 'CASHIER'/);
  assert.match(permissions, /code: 'CASH_OFFICER'/);
  assert.match(
    permissions,
    /OWNER_ONLY_GRANT_PERMISSIONS[\s\S]*'cash\.cashiers\.manage'/
  );
  assert.match(
    permissions,
    /OWNER_ONLY_GRANT_PERMISSIONS[\s\S]*'cash\.sessions\.fund'/
  );
});

test('the cash officer delivers the initial and additional funds, never the cashier alone', () => {
  const service = source('src/modules/cash/cash.service.ts');
  const deliveryService = source('src/modules/cash/cash-fund-delivery.service.ts');
  // Una caja con cajero habilitado nunca se abre ni se refuerza con un monto
  // global: siempre pasa por una entrega con denominaciones y doble control
  // (POST /cash/fund-deliveries), reforzado en cash.service.ts.
  assert.match(service, /assignedCashierForRegister/);
  assert.match(service, /CASH_REGISTER_REQUIRES_FUND_DELIVERY/);
  assert.match(service, /CASH_ADDITIONAL_FUND_REQUIRES_DELIVERY/);
  assert.match(service, /CASH_ADDITIONAL_FUND_REQUIRES_OFFICER/);
  assert.match(deliveryService, /CASH_FUNDING_REQUIRES_OFFICER/);
  assert.match(deliveryService, /assignedCashierId !== data\.cashierUserId/);
});

test('cashier assignment is scoped to the officer branch and never deleted', () => {
  const service = source('src/modules/cash/cash-cashiers.service.ts');
  const repository = source('src/modules/cash/cash-cashiers.repository.ts');
  const routes = source('src/modules/cash/cash.routes.ts');
  assert.match(service, /assertAuthorizedBranch/);
  assert.match(service, /CASH_CASHIER_BRANCH_MISMATCH/);
  assert.match(service, /CASH_REGISTER_ALREADY_ASSIGNED/);
  assert.match(service, /CASH_CASHIER_ALREADY_ASSIGNED/);
  assert.match(service, /CASH_CASHIER_SELF_ASSIGNMENT_DENIED/);
  assert.match(service, /CASH_CASHIER_ASSIGNMENT_HAS_ACTIVE_SESSION/);
  assert.doesNotMatch(repository, /DELETE FROM cash_register_assignments/);
  assert.match(routes, /allowPermission\('cash\.cashiers\.manage'\)/);
});

test('cash_register_assignments impide dos cajas activas por caja o por cajero bajo RLS', () => {
  const migration = database('algocredito_upgrade_052_cash_cashier_assignments.sql');
  const lifecycle = database('algocredito_upgrade_125_cashier_assignment_lifecycle.sql');
  assert.match(migration, /cash_register_assignments_one_active_register_052/);
  assert.match(migration, /cash_register_assignments_one_active_cashier_052/);
  assert.match(migration, /ALTER TABLE cash_register_assignments FORCE ROW LEVEL SECURITY/);
  assert.match(migration, /branch_scope_allows_043\(branch_id\)/);
  assert.match(migration, /cash_sessions_session_code_unique_052/);
  assert.match(migration, /'CASHIER'/);
  assert.match(migration, /'CASH_OFFICER'/);
  assert.match(lifecycle, /\(tenant_id, cashier_user_id\)/);
  assert.doesNotMatch(lifecycle, /\(tenant_id, cashier_user_id, currency\)/);
  assert.match(lifecycle, /WHERE status = 'ACTIVE'/);
});

test('una asignación finalizada queda histórica y una nueva asignación no mueve dinero', () => {
  const service = source('src/modules/cash/cash-cashiers.service.ts');
  const repository = source('src/modules/cash/cash-cashiers.repository.ts');
  const cashRepository = source('src/modules/cash/cash.repository.ts');
  assert.doesNotMatch(repository, /reenableAssignment/);
  assert.match(service, /no puede reactivarse\. Crea una asignación nueva/);
  const createBody = repository.slice(
    repository.indexOf('export async function createAssignment'),
    repository.indexOf('export async function pendingDeliveriesForCashier')
  );
  assert.doesNotMatch(createBody, /cash_sessions|cash_movements|denomination|accounting/);
  assert.match(service, /status: data\.status \?\? 'ACTIVE'/);
  assert.match(source('src/modules/cash/cash.schemas.ts'), /action: z\.literal\('DISABLE'\)/);
  assert.match(cashRepository, /assignment\.status = 'ACTIVE'[\s\S]*"hasActiveCashierAssignment"/);
});

test('the owner closes their own session directly without self-approval', () => {
  const service = source('src/modules/cash/cash.service.ts');
  assert.match(service, /CASH_SESSION_OWNER_DIRECT_CLOSED/);
  assert.match(service, /CASH_OWNER_DIRECT_CLOSE_REQUIRED/);
  assert.match(service, /directOwnerClose = isOwner\(req\)/);
  assert.doesNotMatch(service, /settings\.allowOwnerSelfApproval/);
});

test('branch vault and custody policy stay independent per branch with an auditable percentage', () => {
  const migration = database('algocredito_upgrade_053_branch_vault_and_custody.sql');
  const vaultService = source('src/modules/cash/cash-vault.service.ts');
  assert.match(migration, /CREATE TABLE IF NOT EXISTS cash_branch_vaults/);
  assert.match(migration, /UNIQUE \(tenant_id, branch_id, currency\)/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS cash_custody_policy_versions/);
  assert.match(migration, /officer_allocation_percent > 0 AND officer_allocation_percent <= 100/);
  assert.match(migration, /60\.00/);
  assert.match(migration, /cash_officer_custodies_one_active_vault_053/);
  assert.match(migration, /cash_officer_custodies_one_active_officer_053/);
  assert.match(migration, /branch_scope_allows_043\(branch_id\)/);
  assert.match(vaultService, /function applyPercent/);
  assert.match(vaultService, /CASH_VAULT_INSUFFICIENT_BALANCE/);
  assert.match(vaultService, /CASH_VAULT_EMPTY/);
  assert.match(vaultService, /CASH_CUSTODY_ALREADY_OPEN/);
});

test('officer custody never self-approves and cannot close with cashiers or deliveries pending', () => {
  const vaultService = source('src/modules/cash/cash-vault.service.ts');
  assert.match(vaultService, /CASH_CUSTODY_SELF_REVIEW_DENIED/);
  assert.match(vaultService, /CASH_CUSTODY_SELF_APPROVAL_DENIED/);
  assert.match(vaultService, /CASH_CUSTODY_OWNER_DIRECT_CLOSE_REQUIRED/);
  assert.match(vaultService, /CASH_CUSTODY_CASHIERS_PENDING/);
  assert.match(vaultService, /CASH_CUSTODY_DELIVERIES_PENDING/);
  assert.match(vaultService, /returnRemainderToVault/);
  assert.match(vaultService, /RETURN_FROM_OFFICER/);
});

test('fund deliveries require exact double confirmation and a rejected delivery is terminal', () => {
  const deliveryService = source('src/modules/cash/cash-fund-delivery.service.ts');
  const migration = database('algocredito_upgrade_054_fund_deliveries_and_denominations.sql');
  assert.match(deliveryService, /function linesMatch/);
  assert.match(deliveryService, /amountMatches \|\| !denominationsMatch/);
  assert.match(deliveryService, /CASH_DELIVERY_CONFIRM_DENIED/);
  assert.match(deliveryService, /CASH_CUSTODY_INSUFFICIENT_FUNDS/);
  assert.match(deliveryService, /CASH_DENOMINATION_SUM_MISMATCH/);
  assert.match(deliveryService, /CASH_DENOMINATION_INSUFFICIENT_INVENTORY/);
  assert.doesNotMatch(deliveryService, /UPDATE cash_fund_deliveries[\s\S]*status = 'PENDING_CONFIRMATION'[\s\S]*WHERE[\s\S]*status = 'REJECTED'/);
  assert.match(migration, /cash_fund_deliveries_state_054/);
  assert.match(migration, /status = 'REJECTED'[\s\S]*length\(btrim\(rejection_reason\)\) >= 5/);
  assert.match(migration, /PENDING_FUNDING/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS cash_denomination_movements/);
});

test('a cashier cannot self-fund; only the officer delivers and confirms funds', () => {
  const service = source('src/modules/cash/cash.service.ts');
  const deliveryService = source('src/modules/cash/cash-fund-delivery.service.ts');
  assert.match(service, /CASH_REGISTER_REQUIRES_FUND_DELIVERY/);
  assert.match(service, /CASH_ADDITIONAL_FUND_REQUIRES_DELIVERY/);
  assert.match(deliveryService, /CASH_FUNDING_REQUIRES_OFFICER/);
  assert.match(deliveryService, /assignedCashierId !== data\.cashierUserId/);
});

test('cash denominations validate the exact sum, currency and available inventory', () => {
  const service = source('src/modules/cash/cash.service.ts');
  const paymentService = source('src/modules/payments/payment-registration.service.ts');
  const migration = database('algocredito_upgrade_054_fund_deliveries_and_denominations.sql');
  assert.match(service, /CASH_DENOMINATION_SUM_MISMATCH/);
  assert.match(service, /CASH_DENOMINATION_INSUFFICIENT_INVENTORY/);
  assert.match(service, /CASH_DENOMINATION_REQUIRED/);
  assert.match(paymentService, /CASH_DENOMINATION_REQUIRED/);
  assert.match(paymentService, /CASH_DENOMINATION_INSUFFICIENT_INVENTORY/);
  assert.match(paymentService, /receivedTotal - changeTotal !== moneyToMinor/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS payment_denomination_lines/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS cash_movement_denomination_lines/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS cash_session_closure_denomination_lines/);
});

test('the cashier condition is an explicit assignment, independent from any role; CJ/EG are company-wide series', () => {
  const cashiersService = source('src/modules/cash/cash-cashiers.service.ts');
  const deliveryService = source('src/modules/cash/cash-fund-delivery.service.ts');
  const denominationRepository = source('src/modules/cash/cash-denomination.repository.ts');
  const migration = database('algocredito_upgrade_053_branch_vault_and_custody.sql');
  const globalSequences = database('algocredito_upgrade_158_cashier_identity_global_cash_sequences.sql');
  assert.match(cashiersService, /isCashier: assignments\.some/);
  // 158: el cajero tiene un código propio y ya no configura secuencias.
  assert.match(cashiersService, /updateCashierCode/);
  assert.match(cashiersService, /CASH_CASHIER_SEQUENCE_RETIRED/);
  assert.doesNotMatch(cashiersService, /setCashierSequence|cashierSequenceProfile/);
  // Ingresos y egresos salen del motor de numeraciones, una serie por empresa.
  assert.match(denominationRepository, /allocateCommercialNumber/);
  assert.match(denominationRepository, /input\.kind === 'INCOME' \? 'CASH_INCOME' : 'CASH_EGRESS'/);
  assert.doesNotMatch(denominationRepository, /cash_cashier_sequences\.\$\{column\} \+ 1/);
  assert.match(deliveryService, /nextCashOperationCode/);
  assert.doesNotMatch(deliveryService, /nextCashierSequence/);
  // La tabla por cajero se conserva como evidencia y sus códigos se congelan.
  assert.match(migration, /CREATE TABLE IF NOT EXISTS cash_cashier_sequences/);
  assert.match(globalSequences, /CREATE TABLE IF NOT EXISTS cash_sequence_legacy_codes/);
});

test('the cashier operational profile is separate from role/permissions, scoped to its branch vault and its own validity window', () => {
  const cashiersService = source('src/modules/cash/cash-cashiers.service.ts');
  const cashiersRepository = source('src/modules/cash/cash-cashiers.repository.ts');
  const migration = database('algocredito_upgrade_055_cashier_operational_profile.sql');

  // isCashier nunca lee req.role/permissions: solo la asignación vigente.
  assert.doesNotMatch(cashiersService, /isCashier[\s\S]{0,80}role\s*===/);
  assert.match(cashiersService, /row\.effectiveFrom <= operationalDate/);
  assert.match(cashiersService, /row\.effectiveUntil >= operationalDate/);

  // La caja/entrega/apertura eligible se resuelve por asignación vigente,
  // nunca por rol: assignedCashierForRegister exige status y ventana.
  assert.match(
    cashiersRepository,
    /assignedCashierForRegister[\s\S]{0,400}status = 'ACTIVE'[\s\S]{0,200}effective_from/
  );

  // Perfil operativo completo: bóveda, secuencia y ventana de vigencia.
  assert.match(migration, /ADD COLUMN IF NOT EXISTS vault_id uuid/);
  assert.match(migration, /ADD COLUMN IF NOT EXISTS effective_from date/);
  assert.match(migration, /ADD COLUMN IF NOT EXISTS effective_until date/);
  assert.match(migration, /cash_register_assignments_vault_fk_055/);

  // Desactivar o trasladar exige cierre operativo previo.
  assert.match(cashiersService, /async function assertNoPendingOperationalState/);
  assert.match(cashiersService, /CASH_CASHIER_ASSIGNMENT_HAS_PENDING_DELIVERY/);
  assert.match(cashiersService, /CASH_CASHIER_ASSIGNMENT_HAS_UNRESOLVED_DIFFERENCE/);
  assert.match(
    cashiersService,
    /export async function changeAssignmentStatus[\s\S]*assertNoPendingOperationalState/
  );
  // 158: ya no existe cambio de secuencia por cajero; la ruta responde 410.
  assert.doesNotMatch(cashiersService, /updateCashierSequencePrefix/);

  // La asignación queda ligada a la bóveda de su propia sucursal+moneda, con
  // el mismo patrón de creación perezosa que fondeo y custodia.
  assert.match(cashiersService, /vaultRepository\.ensureVault/);
});

test('cash operational limits are enforced in the financial transaction and never self-approved', () => {
  const limitsService = source('src/modules/cash/cash-limits.service.ts');
  const limitsRepository = source('src/modules/cash/cash-limits.repository.ts');
  const cashService = source('src/modules/cash/cash.service.ts');
  const vaultService = source('src/modules/cash/cash-vault.service.ts');
  const deliveryService = source('src/modules/cash/cash-fund-delivery.service.ts');
  const paymentService = source('src/modules/payments/payment-registration.service.ts');
  const permissions = source('src/core/security/permissions.ts');
  const migration = database('algocredito_upgrade_057_cash_operational_limits.sql');

  // Los topes viven en políticas versionadas por alcance, moneda y operación.
  assert.match(migration, /CREATE TABLE IF NOT EXISTS cash_limit_policies/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS cash_limit_exception_requests/);
  assert.match(migration, /max_single_amount numeric\(18,2\)/);
  assert.match(migration, /max_daily_total numeric\(18,2\)/);
  assert.match(migration, /max_custody_cash numeric\(18,2\)/);
  assert.match(migration, /scope_type IN \('TENANT', 'BRANCH', 'VAULT', 'OFFICER', 'CASHIER'\)/);

  // La resolución del límite y el total diario ocurren en PostgreSQL.
  assert.match(migration, /CREATE OR REPLACE FUNCTION cash_effective_limit_057/);
  assert.match(migration, /CREATE OR REPLACE FUNCTION cash_daily_operation_total_057/);
  // Gana el tope más restrictivo, no el más específico.
  assert.match(migration, /ORDER BY amount\.value ASC/);

  // La prohibición de autoaprobación es una restricción de base de datos.
  assert.match(migration, /cash_limit_exception_no_self_approval_057 CHECK \(\s*decided_by IS NULL/);
  assert.match(migration, /decided_by <> requested_by AND decided_by <> subject_user_id/);
  // Y también se valida en el servicio, con motivo y reautenticación.
  assert.match(limitsService, /CASH_LIMIT_EXCEPTION_SELF_APPROVAL_DENIED/);
  assert.match(limitsService, /reauthenticateForSensitiveAction/);

  // Diferencia consistente y excepción consumible una sola vez.
  assert.match(migration, /difference_amount = requested_amount - limit_amount/);
  assert.match(migration, /cash_limit_exception_one_consumption_057/);
  assert.match(limitsRepository, /status = 'CONSUMED'[\s\S]*status = 'APPROVED'/);

  // Exceder un tope nunca aprueba solo: informa límite, monto y diferencia.
  assert.match(limitsService, /CASH_LIMIT_EXCEEDED/);
  assert.match(limitsService, /limitAmount: limit\.limitAmount/);
  assert.match(limitsService, /differenceAmount: minorToMoneyText\(differenceMinor\)/);
  // Comparaciones en unidades mínimas: el dinero nunca pasa por punto flotante.
  assert.match(limitsService, /moneyToMinor/);
  assert.doesNotMatch(limitsService, /parseFloat|Number\(.*amount.*\)\s*[<>]/);

  // Cada camino financiero verifica y consume dentro de su propia transacción.
  for (const service of [
    cashService, vaultService, deliveryService, paymentService
  ]) {
    assert.match(service, /limitsService\.assertWithinLimits|cashLimitsService\.assertWithinLimits/);
    assert.match(service, /limitsService\.consumeException|cashLimitsService\.consumeException/);
  }
  // Cada operación de caja declara su propio tipo de límite.
  assert.match(cashService, /'CASH_INFLOW' : 'CASH_OUTFLOW'/);
  assert.match(vaultService, /operationType: 'VAULT_FUND'/);
  assert.match(vaultService, /operationType: 'VAULT_WITHDRAWAL'/);
  assert.match(vaultService, /operationType: 'CUSTODY_OPEN'/);
  assert.match(deliveryService, /operationType: 'FUND_DELIVERY'/);
  assert.match(deliveryService, /operationType: 'FUND_RETURN'/);
  assert.match(paymentService, /operationType: 'PAYMENT'/);
  // El tope de efectivo bajo custodia se contrasta al abrir la custodia.
  assert.match(vaultService, /custodyCashAfter/);

  // Permisos propios y sensibles (solo el propietario puede otorgarlos).
  assert.match(permissions, /'cash\.limits\.manage'/);
  assert.match(permissions, /'cash\.limits\.approve-exception'/);
  assert.match(
    permissions,
    /OWNER_ONLY_GRANT_PERMISSIONS[\s\S]*'cash\.limits\.manage'[\s\S]*'cash\.limits\.approve-exception'/
  );
});

test('Angular only displays limits, warnings and the approval flow', () => {
  const limitsUi = [
    'features/cash/components/cash-limits.component.html',
    'features/cash/components/cash-limit-policy-dialog.component.html',
    'features/cash/components/cash-limit-exception-dialog.component.html'
  ].map(frontend).join('\n');
  const logic = frontend('features/cash/domain/cash-page.logic.ts');
  const facade = frontend('features/cash/application/cash-overview.facade.ts');

  // Los tres importes del incumplimiento se muestran explícitos.
  assert.match(limitsUi, /Límite configurado/);
  assert.match(limitsUi, /Monto solicitado/);
  assert.match(limitsUi, /Diferencia/);
  // Autorizar exige motivo y reautenticación, y se advierte la prohibición.
  assert.match(limitsUi, /Motivo de la decisión/);
  assert.match(limitsUi, /type="password"/);
  assert.match(limitsUi, /No puedes autorizar/);
  assert.match(limitsUi, /No puedes autorizar tu propia solicitud|solicitud tuya/);
  // Los topes se capturan como texto decimal exacto, nunca type="number".
  assert.match(limitsUi, /inputmode="decimal"/);
  assert.doesNotMatch(limitsUi, /name="maxSingleAmount"[^>]*type="number"/);

  // El detalle del incumplimiento lo calcula el backend: Angular solo lo lee.
  assert.match(logic, /export function cashLimitExceededDetails/);
  assert.match(logic, /body\['code'\] !== 'CASH_LIMIT_EXCEEDED'/);
  // La excepción aprobada se reenvía como limitExceptionId.
  assert.match(facade, /limitExceptionId/);
  assert.match(facade, /'cash\.limits\.manage'/);
  assert.match(facade, /'cash\.limits\.approve-exception'/);
});

test('a user can hold several roles at once, always separate from the operational profile', () => {
  const migration = database('algocredito_upgrade_058_membership_multiple_roles.sql');
  const usersService = source('src/modules/users/users.service.ts');
  const usersRepository = source('src/modules/users/users.repository.ts');
  const authMiddleware = source('src/core/security/auth.middleware.ts');
  const teamPage = [
    'features/security/pages/users.page.html',
    'features/security/pages/users.page.ts'
  ].map(frontend).join('\n');

  // La relación usuario-rol es muchos-a-muchos, con un solo rol principal.
  assert.match(migration, /CREATE TABLE IF NOT EXISTS membership_roles/);
  assert.match(migration, /membership_roles_unique_058\s*\n?\s*UNIQUE \(tenant_id, membership_id, role_id\)/);
  assert.match(migration, /membership_roles_one_primary_058/);
  // Los permisos efectivos son la unión, resuelta en PostgreSQL.
  assert.match(migration, /CREATE OR REPLACE FUNCTION membership_effective_permissions_058/);
  assert.match(authMiddleware, /membership_effective_permissions_058/);
  // El respaldo conserva el rol actual de cada membresía.
  assert.match(migration, /INSERT INTO membership_roles[\s\S]*FROM memberships/);

  // La edición valida cada rol adicional igual que el principal.
  assert.match(usersService, /additionalRoleIds/);
  assert.match(usersService, /ROLE_ESCALATION/);
  assert.match(usersRepository, /export async function replaceAdditionalRoles/);
  assert.match(usersRepository, /AND role_id <> \$4/);

  // El censo muestra funciones operativas, roles, sucursales y estado en
  // Caja en columnas distintas, y la función nunca se deduce del rol.
  //
  // Los títulos se acortaron y las columnas pasaron a aparecer solo cuando
  // le dicen algo a alguien del equipo: un cajero no maneja cartera, y esa
  // columna repetía «No recibe cartera» en cada fila. Lo que se comprueba
  // aquí es que cada dato conserva su columna propia, no su título antiguo.
  assert.match(teamPage, /FUNCIONES OPERATIVAS/);
  assert.match(teamPage, /<th>ROLES<\/th>/);
  assert.match(teamPage, /ESTADO EN CAJA/);
  assert.match(teamPage, /<th>SUCURSAL<\/th>/);
  assert.match(teamPage, /OTRAS SUCURSALES/);
  assert.match(teamPage, /<th>CARTERA<\/th>/);
  // Y que su aparición depende del listado, no de una lista fija.
  assert.match(teamPage, /columns\.portfolioStatus/);
  assert.match(teamPage, /columns\.cashStatus/);
  assert.match(teamPage, /1\. Lugar de trabajo y funciones/);
  assert.match(teamPage, /2\. Roles y permisos/);
  // Desde la 158 el usuario solo cambia el código del cajero; los números de
  // ingreso (CJ) y egreso (EG) son series de la empresa en Numeraciones.
  assert.match(teamPage, /cashierCodeDraft/);
  assert.match(teamPage, /Guardar código/);
  assert.match(teamPage, /Numeraciones y secuencias/);
  assert.doesNotMatch(teamPage, /sequenceEditors|sequenceStatus|Secuencias del cajero/);
  // La sucursal principal es el único selector de lugar de trabajo. Caja y
  // bóveda la heredan; no mantienen selectores duplicados por perfil.
  assert.equal((teamPage.match(/name="primaryMemberBranch"/g) ?? []).length, 1);
  assert.doesNotMatch(teamPage, /name="(?:cashier|officer)BranchId"/);
  assert.doesNotMatch(teamPage, /Selecciona una caja/);
  // Angular nunca calcula ni muestra un consecutivo por cajero.
  assert.doesNotMatch(teamPage, /nextIncomeValue|nextEgressValue/);
});

test('cash transfers use end-to-end double control and never release money before confirmation', () => {
  const migration = database('algocredito_upgrade_060_cash_transfers.sql');
  const service = source('src/modules/cash/cash-transfers.service.ts');
  const repositorySource = source('src/modules/cash/cash-transfers.repository.ts');
  const permissions = source('src/core/security/permissions.ts');
  const routes = source('src/modules/cash/cash.routes.ts');
  const transfersUi = [
    'features/cash/components/cash-transfers.component.html',
    'features/cash/components/cash-transfer-dialog.component.html',
    'features/cash/components/cash-transfer-count-dialog.component.html'
  ].map(frontend).join('\n');

  // Los seis flujos y el registro completo del hecho económico.
  assert.match(migration, /CREATE TABLE IF NOT EXISTS cash_transfers/);
  for (const flow of [
    'VAULT_TO_OFFICER', 'OFFICER_TO_CASHIER', 'CASHIER_TO_OFFICER',
    'OFFICER_TO_VAULT', 'VAULT_TO_VAULT', 'EXTRAORDINARY'
  ]) {
    assert.match(migration, new RegExp(flow));
  }
  for (const column of [
    'source_branch_id', 'destination_branch_id', 'source_vault_id',
    'destination_vault_id', 'sender_user_id', 'receiver_user_id',
    'cash_register_id', 'cash_session_id', 'currency', 'amount',
    'operational_date', 'sequence_code', 'reason', 'evidence_urls', 'status'
  ]) {
    assert.match(migration, new RegExp(column));
  }
  assert.match(migration, /CREATE TABLE IF NOT EXISTS cash_transfer_denomination_lines/);

  // Los cinco pasos del circuito existen como operaciones propias.
  for (const step of [
    'requestTransfer', 'approveTransfer', 'dispatchTransfer',
    'receiveTransfer', 'reconcileTransfer'
  ]) {
    assert.match(service, new RegExp(`export async function ${step}`));
  }

  // El dinero solo entra en la disponibilidad de quien recibe al confirmar:
  // los movimientos de destino se escriben dentro de receiveTransfer.
  assert.match(
    service,
    /export async function receiveTransfer[\s\S]*movementType: 'FUND_IN'/
  );
  assert.match(service, /CASH_TRANSFER_RECEIPT_MISMATCH/);
  assert.match(repositorySource, /export async function inTransitForReceiver/);
  assert.match(repositorySource, /status = 'DISPATCHED'/);

  // Idempotencia, bloqueo concurrente y reverso compensatorio.
  assert.match(migration, /cash_transfers_idempotency_unique_060/);
  assert.match(migration, /cash_transfers_one_reversal_060/);
  assert.match(service, /transferById\(\s*\n?\s*client, auth\.tenantId, transferId, true/);
  assert.match(service, /export async function reverseTransfer/);
  assert.match(repositorySource, /export async function markReversed/);

  // Estados y hechos económicos protegidos en PostgreSQL.
  assert.match(migration, /CASH_TRANSFER_INVALID_TRANSITION/);
  assert.match(migration, /CASH_TRANSFER_IMMUTABLE/);
  // Cajero a cajero solo como extraordinaria autorizada.
  assert.match(migration, /CASH_TRANSFER_CASHIER_TO_CASHIER_DENIED/);
  assert.match(migration, /IF NEW\.is_extraordinary THEN\s*\n\s*RETURN NEW;/);

  // Restricción por sucursal y aislamiento por tenant.
  assert.match(migration, /branch_scope_restriction_060/);
  assert.match(migration, /FORCE ROW LEVEL SECURITY/);

  // Permisos propios; aprobar y autorizar extraordinarias son sensibles.
  assert.match(permissions, /'cash\.transfers\.request'/);
  assert.match(permissions, /'cash\.transfers\.approve'/);
  assert.match(permissions, /'cash\.transfers\.extraordinary'/);
  assert.match(
    permissions,
    /OWNER_ONLY_GRANT_PERMISSIONS[\s\S]*'cash\.transfers\.approve'[\s\S]*'cash\.transfers\.extraordinary'/
  );
  assert.match(routes, /\/cash\/transfers\/:transferId\/dispatch/);
  assert.match(routes, /\/cash\/transfers\/:transferId\/receive/);

  // El frontend explica el circuito y que el dinero no está disponible aún.
  assert.match(transfersUi, /Transferencias de efectivo/);
  assert.match(transfersUi, /Confirmar recepción/);
  assert.match(transfersUi, /tránsito/);
  assert.match(transfersUi, /Extraordinaria/);
});

test('surprise cash audits lock operations, keep the count immutable and route differences', () => {
  const migration = database('algocredito_upgrade_061_cash_surprise_audits.sql');
  const service = source('src/modules/cash/cash-audits.service.ts');
  const repositorySource = source('src/modules/cash/cash-audits.repository.ts');
  const cashService = source('src/modules/cash/cash.service.ts');
  const vaultService = source('src/modules/cash/cash-vault.service.ts');
  const deliveryService = source('src/modules/cash/cash-fund-delivery.service.ts');
  const permissions = source('src/core/security/permissions.ts');
  const auditsUi = [
    'features/cash/components/cash-audits.component.html',
    'features/cash/components/cash-audit-dialog.component.html',
    'features/cash/components/cash-audit-count-dialog.component.html',
    'features/cash/components/cash-audit-resolution-dialog.component.html'
  ].map(frontend).join('\n');

  // Los tres objetivos y el registro completo del conteo.
  assert.match(migration, /CREATE TABLE IF NOT EXISTS cash_audits/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS cash_audit_denomination_lines/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS cash_audit_participants/);
  assert.match(migration, /audit_type IN \('CASHIER', 'OFFICER', 'VAULT'\)/);
  for (const column of [
    'branch_id', 'vault_id', 'cash_register_id', 'cash_session_id',
    'custodian_user_id', 'currency', 'operational_date', 'started_at',
    'expected_amount', 'declared_amount', 'difference_amount',
    'observations', 'evidence_urls', 'result'
  ]) {
    assert.match(migration, new RegExp(column));
  }

  // La hora la fija el backend, no el cliente.
  assert.match(migration, /started_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP/);

  // Bloqueo temporal aplicado en cada camino que mueve efectivo.
  assert.match(migration, /CREATE OR REPLACE FUNCTION cash_audit_lock_active_061/);
  assert.match(service, /export async function assertNoOpenAudit/);
  assert.match(service, /CASH_AUDIT_IN_PROGRESS/);
  for (const financialPath of [cashService, vaultService, deliveryService]) {
    assert.match(financialPath, /auditsService\.assertNoOpenAudit/);
  }

  // El conteo declarado no se edita para hacerlo cuadrar.
  assert.match(migration, /CASH_AUDIT_COUNT_IMMUTABLE/);
  assert.match(migration, /CASH_AUDIT_LINES_IMMUTABLE/);
  assert.match(migration, /CASH_AUDIT_INVALID_TRANSITION/);

  // El esperado se deriva de los libros, nunca lo escribe el supervisor.
  assert.match(service, /expectedInventoryBySession|vaultBalance/);
  assert.match(service, /async function expectedInventory/);

  // Separación de funciones y reautenticación.
  assert.match(migration, /cash_audits_separation_of_duties_061/);
  assert.match(service, /CASH_AUDIT_SELF_AUDIT_DENIED/);
  assert.match(service, /CASH_AUDIT_SELF_RESOLUTION_DENIED/);
  assert.match(service, /reauthenticateForSensitiveAction/);

  // Diferencias al flujo de sobrantes y faltantes, nunca corregidas. El arqueo
  // delega la apertura del expediente en el módulo de sobrantes y faltantes.
  assert.match(migration, /cash_audits_difference_routed_061/);
  assert.match(migration, /cash_reconciliation_origin_valid_061/);
  assert.match(service, /differencesService\.openDifference/);
  assert.match(service, /origin: 'SURPRISE_AUDIT'/);
  assert.match(
    source('src/modules/cash/cash-differences.service.ts'),
    /differenceMinor < 0n \? 'SHORTAGE' : 'OVERAGE'/
  );

  // Idempotencia, un arqueo abierto por objetivo, RLS y sucursal.
  assert.match(migration, /cash_audits_idempotency_unique_061/);
  assert.match(migration, /cash_audits_one_open_register_061/);
  assert.match(migration, /branch_scope_restriction_061/);
  assert.match(migration, /FORCE ROW LEVEL SECURITY/);

  // Permisos propios; solicitar y resolver son sensibles.
  assert.match(permissions, /'cash\.audits\.request'/);
  assert.match(permissions, /'cash\.audits\.resolve'/);
  assert.match(
    permissions,
    /OWNER_ONLY_GRANT_PERMISSIONS[\s\S]*'cash\.audits\.request'[\s\S]*'cash\.audits\.resolve'/
  );

  // El frontend explica el bloqueo, la firma y el destino de la diferencia.
  assert.match(auditsUi, /Arqueos sorpresa/);
  assert.match(auditsUi, /Operaciones bloqueadas/);
  assert.match(auditsUi, /sobrantes y faltantes/);
  assert.match(auditsUi, /No puedes arquearte a ti mismo/);
  assert.match(auditsUi, /type="password"/);
});

test('cash overages and shortages are resolved by workflow, never by editing movements', () => {
  const migration = database('algocredito_upgrade_062_cash_difference_workflow.sql');
  const service = source('src/modules/cash/cash-differences.service.ts');
  const repositorySource = source('src/modules/cash/cash-differences.repository.ts');
  const cashRepositorySource = source('src/modules/cash/cash.repository.ts');
  const auditsService = source('src/modules/cash/cash-audits.service.ts');
  const vaultService = source('src/modules/cash/cash-vault.service.ts');
  const transfersService = source('src/modules/cash/cash-transfers.service.ts');
  const schemasSource = source('src/modules/cash/cash.schemas.ts');
  // Solo el esquema del conteo de bóveda: el cierre del cajero sí compara
  // cantidades esperadas, porque esas sí las calcula el servidor.
  const vaultCountSchemaSource = schemasSource
    .slice(schemasSource.indexOf('export const cashVaultCountSchema'))
    .split('export const')[1] ?? '';
  const permissions = source('src/core/security/permissions.ts');
  const routes = source('src/modules/cash/cash.routes.ts');
  const differencesUi = [
    'features/cash/components/cash-differences.component.html',
    'features/cash/components/cash-difference-dialog.component.html'
  ].map(frontend).join('\n');

  // Registro completo de la incidencia y su desglose por denominación.
  assert.match(migration, /CREATE TABLE IF NOT EXISTS cash_difference_denomination_lines/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS cash_difference_tolerance_policies/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS cash_difference_events/);
  for (const column of [
    'origin', 'vault_id', 'cash_register_id', 'cash_session_id', 'transfer_id',
    'currency', 'expected_amount', 'declared_amount', 'classification',
    'operational_date', 'reviewer_user_id', 'decision', 'accounting_account_code'
  ]) {
    assert.match(migration, new RegExp(`ADD COLUMN IF NOT EXISTS ${column}`));
  }

  // Los seis orígenes, cada uno con la referencia que lo hace rastreable.
  for (const origin of [
    'CASHIER_CLOSURE', 'OFFICER_CLOSURE', 'VAULT_CLOSURE',
    'SURPRISE_AUDIT', 'CASH_TRANSFER', 'DENOMINATION_COUNT'
  ]) {
    assert.match(migration, new RegExp(`'${origin}'`));
  }
  assert.match(migration, /cash_reconciliation_origin_valid_061 CHECK \(\s*CASE origin/);
  assert.match(cashRepositorySource, /'CASHIER_CLOSURE'/);
  assert.match(vaultService, /origin: 'OFFICER_CLOSURE'/);
  assert.match(vaultService, /origin: 'VAULT_CLOSURE'/);
  /*
   * El conteo de bóveda vuelve a abrir expediente por denominación, esta vez
   * contra algo real.
   *
   * Lo abría comparando lo declarado contra una cantidad esperada que llegaba
   * en la misma petición: quien contaba enviaba las dos caras y el control
   * cuadraba por construcción. Se retiró por eso y vuelve ahora que la bóveda
   * lleva inventario propio, calculado por el servidor. Lo que no vuelve es
   * que el cliente pueda decir qué esperaba encontrar.
   */
  assert.match(vaultService, /origin: 'DENOMINATION_COUNT'/);
  assert.match(vaultService, /repository\.vaultInventory\(/);
  assert.match(vaultService, /CASH_DENOMINATION_SUM_MISMATCH/);
  assert.doesNotMatch(
    vaultCountSchemaSource, /expectedQuantity/,
    'El conteo de bóveda no puede recibir del cliente la cantidad esperada.'
  );
  assert.match(auditsService, /origin: 'SURPRISE_AUDIT'/);
  assert.match(transfersService, /origin: 'CASH_TRANSFER'/);

  // Los siete estados del circuito.
  for (const status of [
    'PENDING_EXPLANATION', 'UNDER_REVIEW', 'JUSTIFIED', 'APPROVED',
    'REJECTED', 'ESCALATED', 'CLOSED'
  ]) {
    assert.match(migration, new RegExp(`'${status}'`));
  }

  // La diferencia no desaparece: ni se borra, ni se edita en lo esencial.
  assert.match(migration, /CASH_DIFFERENCE_CANNOT_BE_DELETED/);
  assert.match(migration, /CASH_DIFFERENCE_IMMUTABLE/);
  assert.match(migration, /CASH_DIFFERENCE_ALREADY_CLOSED/);
  assert.match(migration, /CASH_DIFFERENCE_EVENT_IMMUTABLE/);

  // Se resuelve con un registro compensatorio, nunca tocando el original.
  assert.match(service, /movementType: 'FORMAL_ADJUSTMENT'/);
  assert.match(service, /'SHORTAGE' \? 'OUTFLOW' : 'INFLOW'/);
  assert.match(repositorySource, /compensation_vault_movement_id/);

  // Separación de funciones en los tres pasos.
  assert.match(migration, /cash_difference_reviewer_not_responsible_062/);
  assert.match(service, /CASH_DIFFERENCE_SELF_REVIEW_DENIED/);
  assert.match(service, /CASH_DIFFERENCE_ADDITIONAL_APPROVAL_DENIED/);

  // Tolerancia, aprobación adicional por monto y reincidencias.
  assert.match(migration, /CREATE OR REPLACE FUNCTION cash_difference_tolerance_062/);
  assert.match(migration, /CREATE OR REPLACE FUNCTION cash_difference_recurrence_062/);
  assert.match(migration, /cash_difference_additional_approval_062/);
  assert.match(service, /requiresAdditionalApproval/);
  assert.match(service, /ALERT_RAISED/);
  assert.match(repositorySource, /shortage_account_code/);
  assert.match(repositorySource, /overage_account_code/);

  // Precisión monetaria en unidades mínimas, nunca punto flotante.
  assert.match(service, /moneyToMinor/);
  assert.match(service, /minorToMoneyText/);

  // RLS, aislamiento por tenant y alcance por sucursal.
  assert.match(migration, /FORCE ROW LEVEL SECURITY/);
  assert.match(migration, /branch_scope_restriction_062/);
  assert.match(service, /assertAuthorizedBranch/);

  // Permisos propios; aprobar, cerrar y tolerar son sensibles.
  assert.match(permissions, /'cash\.differences\.review'/);
  assert.match(
    permissions,
    /OWNER_ONLY_GRANT_PERMISSIONS[\s\S]*'cash\.differences\.approve'[\s\S]*'cash\.differences\.close'[\s\S]*'cash\.differences\.tolerance\.manage'/
  );
  assert.match(routes, /\/cash\/differences\/:differenceId\/closure/);
  assert.match(service, /CASH_DIFFERENCE_OWNER_DIRECT_CLOSURE_PREPARED/);
  assert.match(service, /ownerDirectClosure/);
  assert.match(repositorySource, /prepareOwnerDirectClosure/);
  assert.match(routes, /\/cash\/differences\/report/);

  // El frontend muestra el expediente y no ofrece editar ni borrar.
  assert.match(differencesUi, /Sobrantes y faltantes/);
  assert.match(differencesUi, /compensatorio/);
  assert.doesNotMatch(differencesUi, />\s*Eliminar\s*</);
});

/**
 * Traslado de un cajero a otra caja o sucursal.
 *
 * La caja es la posición física; el cajero es quien la ocupa. Cambiar de
 * ventanilla no debe exigir sacar a la persona de Caja y volver a meterla.
 */
test('el cambio de caja exige la caja de destino y un motivo', () => {
  assert.throws(
    () => transferCashierSchema.parse({ reason: 'Reorganización del mostrador' })
  );
  const parsed = transferCashierSchema.parse({
    cashRegisterId: '22222222-2222-4222-8222-222222222222',
    reason: 'Pasa a la ventanilla 2'
  });
  assert.equal(parsed.cashRegisterId, '22222222-2222-4222-8222-222222222222');
});

/**
 * Cambiar de caja y cambiar de sucursal no son la misma decisión. Si el
 * cambio de caja aceptara una sucursal, un oficial autorizado en dos
 * sucursales podría mover personal de una a otra sin que nadie lo aprobara.
 */
test('el cambio de caja no admite sucursal: eso se decide en Usuarios', () => {
  assert.throws(() => transferCashierSchema.parse({
    branchId: '11111111-1111-4111-8111-111111111111',
    cashRegisterId: '22222222-2222-4222-8222-222222222222',
    reason: 'Se traslada a otra sucursal'
  }));
});

test('un motivo corto no basta: el cambio queda en la auditoría', () => {
  assert.throws(() => transferCashierSchema.parse({
    cashRegisterId: '22222222-2222-4222-8222-222222222222',
    reason: 'x'
  }));
});

test('el cambio de caja no acepta campos ajenos', () => {
  assert.throws(() => transferCashierSchema.parse({
    cashRegisterId: '22222222-2222-4222-8222-222222222222',
    reason: 'Pasa a la ventanilla 2',
    cashierUserId: '33333333-3333-4333-8333-333333333333'
  }));
});

/** El servicio rechaza una caja de otra sucursal aunque el rol la alcance. */
test('el servicio bloquea el cambio a una caja de otra sucursal', () => {
  const source = readFileSync(
    new URL('../src/modules/cash/cash-cashiers.service.ts', import.meta.url),
    'utf8'
  );
  const transfer = source.slice(source.indexOf('export async function transferCashier'));
  const body = transfer.slice(0, transfer.indexOf('\nexport async function'));
  assert.match(body, /CASH_CASHIER_TRANSFER_CROSS_BRANCH/);
  assert.match(body, /target\.branch_id !== previous\.branch_id/);
});

/**
 * El traslado se hace en una transacción: si la creación de la nueva
 * asignación fallara después de deshabilitar la anterior, el cajero quedaría
 * fuera de Caja sin que nadie lo pidiera.
 */
test('el servicio deshabilita y reasigna dentro del mismo withTenant', () => {
  const source = readFileSync(
    new URL('../src/modules/cash/cash-cashiers.service.ts', import.meta.url),
    'utf8'
  );
  const transfer = source.slice(source.indexOf('export async function transferCashier'));
  const body = transfer.slice(0, transfer.indexOf('\nexport async function'));
  assert.match(body, /withTenant/);
  assert.match(body, /disableAssignment/);
  assert.match(body, /createAssignment/);
  // Mismas exigencias que retirar al cajero: sin efectivo en su poder.
  assert.match(body, /forWithdrawal: true/);
});

/**
 * La cadena de custodia tiene que cerrarse: el efectivo vuelve a bóveda.
 *
 * Cuadrar es declarar cuánto hay; entregarlo es otra cosa. Sin esta regla un
 * cajero podía cuadrar al céntimo, quedarse con el dinero y dejar la jornada
 * CLOSED: el oficial cerraba su custodia devolviendo solo lo suyo y el
 * faltante aparecía a nombre de quien ya no tenía ese efectivo.
 */
test('una jornada con cajero asignado no cierra con efectivo en la gaveta', () => {
  const service = source('src/modules/cash/cash.service.ts');
  const close = service.slice(service.indexOf('export async function close('));
  const body = close.slice(0, close.indexOf('\nexport async function'));

  assert.match(body, /assignedCashierForRegister/);
  assert.match(body, /CASH_SESSION_HANDOFF_PENDING/);
  // Lo que queda debe compensar exactamente la diferencia ya declarada: un
  // faltante reconocido no puede convertir la jornada en incerrable.
  assert.match(body, /cashHandoffRemaining/);
  assert.match(body, /remaining !== 0n/);
  const handoff = source('src/modules/cash/cash-handoff.ts');
  assert.match(handoff, /moneyToMinor\(expected\) \+ moneyToMinor/);
  // Solo cuenta la diferencia que aún no tiene compensatorio en la jornada.
  assert.match(handoff, /compensation_movement_id IS NULL/);
});

/**
 * Y el traspaso de vuelta tiene que ser posible cuando toca hacerlo.
 *
 * El conteo a ciegas va primero: si el cajero entregara el efectivo antes de
 * declararlo, no quedaría nada que contar y un faltante pasaría inadvertido.
 * Por eso la devolución al oficial admite la jornada ya enviada o aprobada,
 * la ventana en la que el dinero está contado y todavía en la gaveta.
 */
test('la devolución al oficial se admite con la jornada ya enviada', () => {
  const service = source('src/modules/cash/cash-transfers.service.ts');
  const request = service.slice(service.indexOf('export async function requestTransfer'));
  const body = request.slice(0, request.indexOf('\nexport async function'));

  assert.match(body, /const devolucion = data\.transferType === 'CASHIER_TO_OFFICER'/);
  assert.match(body, /'SUBMITTED','UNDER_REVIEW','APPROVED'/);
  // Reponer una caja que ya cuadró sigue exigiendo jornada abierta.
  assert.match(body, /\$3::boolean/);
});

/**
 * El esperado de la jornada cuenta el efectivo que de verdad pasó por la
 * gaveta, no solo el fondo inicial y los pagos.
 *
 * Las entregas adicionales, las devoluciones y las transferencias con el
 * oficial ya movían el inventario esperado por denominación. Mientras no
 * movieran también el monto, el cuadre se contradecía solo: las
 * denominaciones cuadraban y el total declaraba un sobrante o un faltante
 * que nadie tenía en la mano.
 */
test('el esperado de caja incluye entregas, devoluciones y transferencias', () => {
  const repository = source('src/modules/cash/cash.repository.ts');
  const summary = repository.slice(repository.indexOf('export async function sessionSummary'));
  const body = summary.slice(0, summary.indexOf('\nexport async function'));

  assert.match(body, /delivery_totals AS \(/);
  assert.match(body, /transfer_totals AS \(/);
  // La entrega de apertura no se suma dos veces.
  assert.match(body, /delivery\.delivery_type <> 'OPENING'/);
  // Cada sentido se cuenta cuando el billete cambió de manos, no antes.
  assert.match(body, /'RECEIVED', 'RECONCILED', 'REVERSED'/);
  assert.match(body, /'DISPATCHED', 'RECEIVED', 'RECONCILED', 'REJECTED', 'REVERSED'/);
  assert.match(body, /\+ delivery\.amount \+ transfer\.amount/);
});

/**
 * La bóveda custodia billetes, no solo un número.
 *
 * Mientras el fondeo, el retiro y la asignación al oficial se registraran solo
 * por monto, un arqueo podía cuadrar en total y estar mal compuesto sin que
 * nada lo detectara, y el conteo por denominación no tenía con qué
 * contrastarse: por eso el arqueo llegó a recibir del cliente la cantidad que
 * decía esperar.
 */
test('todo movimiento de bóveda declara sus billetes y el servidor los suma', () => {
  const migration = database('algocredito_upgrade_114_vault_denomination_inventory.sql');
  const vaultService = source('src/modules/cash/cash-vault.service.ts');
  const helper = source('src/modules/cash/cash-vault-denominations.service.ts');
  const schemas = source('src/modules/cash/cash.schemas.ts');

  assert.match(migration, /CREATE TABLE IF NOT EXISTS cash_vault_denomination_movements/);
  assert.match(migration, /cash_vault_denomination_quantity_114 CHECK \(quantity > 0\)/);
  assert.match(migration, /ALTER TABLE cash_vault_denomination_movements FORCE ROW LEVEL SECURITY/);
  // Diferida: el movimiento se escribe antes que sus líneas.
  assert.match(migration, /CREATE CONSTRAINT TRIGGER cash_vault_movement_denomination_sum_114[\s\S]{0,120}DEFERRABLE INITIALLY DEFERRED/);
  assert.match(migration, /CASH_VAULT_DENOMINATION_SUM_MISMATCH/);

  // Los cuatro caminos que mueven la bóveda declaran de dónde viene el hecho.
  for (const origen of [
    'VAULT_FUNDING', 'VAULT_WITHDRAWAL', 'OFFICER_ALLOCATION', 'OFFICER_RETURN'
  ]) {
    assert.match(vaultService, new RegExp(`sourceType: '${origen}'`));
  }
  assert.match(helper, /CASH_VAULT_DENOMINATION_INSUFFICIENT/);
  assert.match(vaultService, /assertVaultHasDenominations\(/);

  // El desglose entra por el esquema; el total lo vuelve a sumar el servidor.
  assert.match(schemas, /vaultFundInSchema[\s\S]{0,400}lines: z\.array\(denominationLineSchema\)/);
  assert.match(schemas, /vaultWithdrawalSchema[\s\S]{0,400}lines: z\.array\(denominationLineSchema\)/);
  assert.match(schemas, /openCustodySchema[\s\S]{0,600}lines: z\.array\(denominationLineSchema\)/);
});

/**
 * El día de la bóveda encadena: lo aceptado al cerrar es lo esperado al abrir.
 */
test('la bóveda abre y cierra el día contando, y el cierre encadena', () => {
  const migration = database('algocredito_upgrade_115_vault_business_day.sql');
  const service = source('src/modules/cash/cash-vault-day.service.ts');
  const repository = source('src/modules/cash/cash-vault-day.repository.ts');

  assert.match(migration, /CREATE TABLE IF NOT EXISTS cash_vault_days/);
  assert.match(migration, /cash_vault_days_one_open_115/);
  assert.match(migration, /CASH_VAULT_DAY_ALREADY_CLOSED/);
  assert.match(migration, /ALTER TABLE cash_vault_days FORCE ROW LEVEL SECURITY/);

  // Quien cuenta declara; el servidor calcula lo esperado y la diferencia.
  assert.match(service, /CASH_VAULT_CARRY_FORWARD_UNRESOLVED/);
  assert.match(service, /vaultRepository\.vaultInventory\(/);
  assert.doesNotMatch(
    service, /declared\.expectedQuantity|data\.lines[\s\S]{0,40}expectedQuantity/,
    'El conteo a ciegas no puede recibir la cantidad esperada.'
  );

  // Y no cierra mientras el efectivo todavía se pueda mover.
  for (const bloqueo of [
    'openSessions', 'openCustodies', 'pendingDeliveries', 'pendingTransfers',
    'openDifferences'
  ]) {
    assert.match(repository, new RegExp(bloqueo));
  }
  assert.match(service, /CASH_VAULT_DAY_HAS_PENDING_WORK/);
  // Ninguna operación mueve la bóveda sin el día abierto.
  assert.match(service, /CASH_VAULT_DAY_NOT_OPEN/);
  assert.match(
    source('src/modules/cash/cash-vault.service.ts'),
    /assertVaultDayOpen\(client/
  );
});

/**
 * Un préstamo no queda desembolsado por un dinero que nadie entregó.
 */
test('el desembolso en efectivo y su salida de caja se exigen mutuamente', () => {
  const migration = database('algocredito_upgrade_116_cash_loan_disbursement.sql');
  const service = source('src/modules/cash/cash-disbursement.service.ts');
  const lifecycle = source('src/modules/loans/loan-lifecycle.service.ts');
  const schemas = source('src/modules/loans/loans.schemas.ts');

  assert.match(migration, /'LOAN_DISBURSEMENT'/);
  assert.match(migration, /cash_movements_disbursement_link_116/);
  // Una sola salida por desembolso: el doble clic no paga dos veces.
  assert.match(migration, /cash_movements_one_per_source_116/);
  assert.match(migration, /CREATE CONSTRAINT TRIGGER loan_disbursement_cash_complete_116[\s\S]{0,120}DEFERRABLE INITIALLY DEFERRED/);
  assert.match(migration, /LOAN_DISBURSEMENT_CASH_MOVEMENT_MISSING/);

  // Los controles de caja, antes de mover un billete.
  for (const control of [
    'CASH_DISBURSEMENT_SESSION_REQUIRED',
    'CASH_DISBURSEMENT_BRANCH_MISMATCH',
    'CASH_DISBURSEMENT_CURRENCY_MISMATCH',
    'CASH_DISBURSEMENT_NOT_RESPONSIBLE',
    'CASH_DISBURSEMENT_INSUFFICIENT_FUNDS',
    'CASH_DENOMINATION_SUM_MISMATCH',
    'CASH_DENOMINATION_INSUFFICIENT_INVENTORY'
  ]) {
    assert.match(service, new RegExp(control));
  }
  // La jornada se bloquea: dos desembolsos a la vez no vacían la caja dos veces.
  assert.match(service, /sessionById\(\s*client, input\.tenantId, sessionId, true\s*\)/);
  assert.match(service, /assertNoOpenAudit/);
  assert.match(service, /operationType: 'CASH_OUTFLOW'/);

  // El desembolso se corrige con un reverso, nunca editando la salida.
  assert.match(service, /loan_disbursement_reversal/);
  assert.doesNotMatch(service, /UPDATE cash_movements/);

  // Y el préstamo llama a caja dentro de su misma transacción.
  assert.match(lifecycle, /if \(data\.method === 'CASH'\)[\s\S]{0,200}disburseCash\(client/);
  assert.match(schemas, /method: z\.enum\(\['CASH', 'TRANSFER', 'CHECK'\]\)/);
});
