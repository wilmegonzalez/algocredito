import { createHash, randomUUID } from 'node:crypto';
import { AUTODEBIT_EXECUTOR_ID } from '../../shared/system-actors.js';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { accountsRepository as repository } from './accounts.repository.js';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { ACCOUNT_IN_PORTFOLIO_SQL } from './account-portfolio-scope.js';
import { assignedPortfolioOnly, authOf } from '../../shared/http/request-helpers.js';
import { isLiveLoanStatus } from '../../shared/loan-status.js';
import { audit } from '../../shared/utils.js';
import { operationalBranchId } from '../branches/branch-access.service.js';
import { allocateCommercialNumber, formatBarrier } from '../numbering/numbering.engine.js';
import * as accountingRepository from '../accounting/accounting.repository.js';
import { paymentFailure, registerPayment, type PaymentData, type PaymentFundingSource } from '../payments/payment-registration.service.js';
import { paymentRequestFingerprint } from '../payments/payment-idempotency.service.js';
import { computePaymentPreview } from '../payments/payment-preview.service.js';
import { assertCommercialAccess, classAuthorized, fail, resolveCommercialAccess } from './account-gates.js';
import { assertDecisionAllowed } from './accounts.service.js';
import { authorize, companyHolder } from '../business-savings/business-savings-operations.js';
import { postMovement, releaseReserve, reserveFunds } from './account-ledger.service.js';
import { maskAccountNumber } from './account-transfer.rules.js';
import {
  documentLast4, loanMovementType, loanPaymentContextSchema, loanPaymentCreateSchema, loanPaymentDecisionSchema,
  loanPaymentFingerprint, loanPaymentListSchema, loanPaymentRejectSchema, type LoanPaymentCreate
} from './account-loan-payment.rules.js';
import { clientDisplayName } from '../../shared/client-display-name.js';

/**
 * Pagos de préstamos desde cuentas de clientes (170).
 *
 * No hay un segundo motor de pagos: la operación invoca el cobro canónico de
 * Préstamos (`registerPayment`, el mismo que usa POST /payments) dentro de su
 * transacción, con la cuenta como fuente de fondos. El motor reparte, emite el
 * recibo REC, contabiliza con el pasivo de depósitos como rol de control y, con
 * el hecho asentado, la fuente debita la cuenta con ese mismo hecho y emite el
 * comprobante MOV. Cualquier fallo revierte todo; la base comprueba al COMMIT
 * que las piezas existen juntas.
 *
 * Desde el umbral de aprobación del producto, la operación es una solicitud que
 * reserva los fondos; otra persona la aprueba y la aprobación ejecuta el cobro
 * consumiendo la reserva una sola vez. Quien solicita no decide (sin excepción
 * OWNER). La anulación canónica del cobro revierte también el débito.
 *
 * Orden de bloqueos: solicitud → préstamo (motor) → período (motor) → cuenta
 * (guarda del subledger) → reserva. Igual que transferencias y retiros, la cuenta
 * se bloquea después del período contable.
 */

interface AccountRow {
  id: string; account_number: string; status: string; restriction: string; currency: string;
  branch_id: string; branch_name: string; regulatory_class: string; product_name: string;
  loan_payments_enabled: boolean; loan_payment_approval_threshold: string | null;
  holder_client_id: string | null; holder_first_name: string | null; holder_last_name: string | null;
  holder_document_type: string | null; holder_document_number: string | null;
}

interface LoanRow { id: string; client_id: string; currency: string; status: string; loan_number: string; assigned_to: string | null }

interface RequestRow {
  id: string; account_id: string; loan_id: string; client_id: string; branch_id: string; collection_branch_id: string;
  currency: string; amount: string; payment_type: 'INSTALLMENT' | 'PRINCIPAL'; principal_strategy: 'REDUCE_TERM' | 'REDUCE_PAYMENT' | null;
  notes: string | null; authorization_method: string; authorization_reference: string; authorization_notes: string | null;
  request_fingerprint: string; status: string; requires_approval: boolean; hold_id: string | null;
  requested_by: string; version: number; expired: boolean; payment_id: string | null; account_movement_id: string | null;
  accounting_event_id: string | null; voucher_number: string | null; receipt_number: string | null;
}

function minor(text: string) {
  const [whole, fraction = ''] = text.split('.');
  return BigInt(whole || '0') * 100n + BigInt(fraction.padEnd(2, '0').slice(0, 2));
}

async function readAccount(client: PoolClient, tenantId: string, accountId: string): Promise<AccountRow> {
  const result = await client.query<AccountRow>(`SELECT a.id, a.account_number, a.status, a.restriction, a.currency,
        a.branch_id, b.name AS branch_name, t.regulatory_class, v.name AS product_name, v.loan_payments_enabled,
        v.loan_payment_approval_threshold::text AS loan_payment_approval_threshold, holder.client_id AS holder_client_id,
        c.first_name AS holder_first_name, c.last_name AS holder_last_name, c.document_type::text AS holder_document_type,
        c.document_number AS holder_document_number
      FROM customer_accounts a
      JOIN account_product_types t ON t.code=a.product_type
      JOIN account_product_versions v ON v.tenant_id=a.tenant_id AND v.id=a.product_version_id
      JOIN branches b ON b.tenant_id=a.tenant_id AND b.id=a.branch_id
      LEFT JOIN customer_account_parties holder ON holder.tenant_id=a.tenant_id AND holder.account_id=a.id
        AND holder.role='PRIMARY_HOLDER' AND holder.valid_until IS NULL
      LEFT JOIN clients c ON c.tenant_id=a.tenant_id AND c.id=holder.client_id
     WHERE a.tenant_id=$1 AND a.id=$2`, [tenantId, accountId]);
  const row = result.rows[0];
  if (!row) fail(404, 'ACCOUNT_NOT_FOUND', 'Cuenta no encontrada.');
  return row;
}

/** El préstamo, dentro de la cartera y sucursal autorizadas de quien opera. */
async function readLoan(client: PoolClient, tenantId: string, loanId: string, assignedOnly: boolean, userId: string): Promise<LoanRow> {
  const result = await client.query<LoanRow>(`SELECT l.id, l.client_id, l.currency, l.status::text AS status, l.loan_number,
        l.assigned_to FROM loans l WHERE l.tenant_id=$1 AND l.id=$2 AND ($3::boolean = false OR l.assigned_to = $4)`,
  [tenantId, loanId, assignedOnly, userId]);
  const row = result.rows[0];
  if (!row) fail(404, 'LOAN_NOT_FOUND', 'Préstamo no encontrado o fuera de tu cartera autorizada.');
  return row;
}

export async function holderIdentified(client: PoolClient, tenantId: string, clientId: string) {
  const result = await client.query<{ ok: boolean }>(`SELECT (approval_status='APPROVED' AND NOT is_archived AND NOT is_anonymized
      AND document_number IS NOT NULL) AS ok FROM clients WHERE tenant_id=$1 AND id=$2`, [tenantId, clientId]);
  return result.rows[0]?.ok === true;
}

export async function availableFor(client: PoolClient, tenantId: string, accountId: string, excludedHold: string | null) {
  const result = await client.query<{ available: string }>(`SELECT (customer_account_ledger_balance_162($1,$2)
      - customer_account_held_balance_162($1,$2,$3) - customer_account_minimum_balance_162($1,$2))::numeric(20,2)::text AS available`,
  [tenantId, accountId, excludedHold]);
  return result.rows[0]!.available;
}

export async function liabilityConfigured(client: PoolClient, tenantId: string, branchId: string, currency: string) {
  return Boolean(await accountingRepository.resolveRole(client, { tenantId, branchId, role: 'CUSTOMER_DEPOSITS_LIABILITY', currency }));
}

/** Lo que vale al solicitar y al ejecutar; la base y el motor de cobros lo vuelven a exigir. */
async function assertPayable(client: PoolClient, tenantId: string, account: AccountRow, loan: LoanRow) {
  // Primer alcance: la cuenta es del mismo cliente que figura como prestatario (identificadores internos).
  if (!account.holder_client_id || account.holder_client_id !== loan.client_id) {
    fail(422, 'ACCOUNT_LOAN_PAYMENT_NOT_HOLDER', 'La cuenta debe ser del mismo cliente que figura como prestatario del préstamo.');
  }
  if (!await holderIdentified(client, tenantId, loan.client_id)) {
    fail(422, 'ACCOUNT_LOAN_PAYMENT_HOLDER_INVALID', 'El titular debe ser un cliente aprobado, vigente e identificado con documento.');
  }
  if (!isLiveLoanStatus(loan.status)) {
    fail(409, 'LOAN_NOT_ACTIVE', 'El préstamo no admite pagos en su estado actual.');
  }
  if (account.status !== 'ACTIVE') fail(409, 'ACCOUNT_NOT_OPERABLE', 'La cuenta no admite débitos en su estado actual.');
  if (account.restriction === 'NO_DEBITS' || account.restriction === 'TOTAL') {
    fail(409, 'ACCOUNT_RESTRICTED', 'La restricción vigente de la cuenta no permite débitos.');
  }
  if (account.currency !== loan.currency) {
    fail(422, 'ACCOUNT_LOAN_PAYMENT_CURRENCY_MISMATCH', 'La cuenta y el préstamo deben estar en la misma moneda.');
  }
  if (!account.loan_payments_enabled) {
    fail(409, 'ACCOUNT_LOAN_PAYMENT_NOT_ENABLED', 'El producto de la cuenta no admite pagos de préstamos.');
  }
  if (!await classAuthorized(client, tenantId, account.regulatory_class)) {
    fail(409, 'ACCOUNT_AUTHORIZATION_REQUIRED',
      'La empresa no tiene una autorización legal vigente para esta clase de producto. La registra la plataforma.');
  }
  if (!await liabilityConfigured(client, tenantId, account.branch_id, account.currency)) {
    fail(409, 'ACCOUNT_LOAN_PAYMENT_ACCOUNTING_NOT_CONFIGURED',
      'Contabilidad no tiene configurada la cuenta de pasivo de depósitos de clientes para esta sucursal y moneda.');
  }
}

/**
 * Bloqueos del cobro en el orden de toda la plataforma: préstamo → período
 * contable (compartido) → cuenta. Así dos pagos de la misma cuenta se
 * serializan sin interbloqueo (la clave foránea de la operación solo tomaría un
 * bloqueo compartido de la cuenta) y una anulación, que también bloquea préstamo,
 * período y cuenta en ese orden, no se cruza con un pago nuevo.
 */
export async function lockForPayment(client: PoolClient, tenantId: string, loanId: string, accountId: string) {
  await client.query('SELECT id FROM loans WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [tenantId, loanId]);
  const today = await client.query<{ today: string }>(
    'SELECT (CURRENT_TIMESTAMP AT TIME ZONE timezone)::date::text AS today FROM financial_organizations_177 WHERE id=$1', [tenantId]);
  const period = await accountingRepository.periodForDate(client, tenantId, today.rows[0]!.today);
  if (!period || !['OPEN', 'REOPENED'].includes(period.status)) {
    fail(409, 'ACCOUNTING_PERIOD_CLOSED', 'El período contable de hoy no admite operaciones: no se puede registrar el pago.');
  }
  // 3A-01: loan -> period -> MOV barrier -> account; no voucher allocation here.
  await formatBarrier(client, tenantId, 'ACCOUNT_VOUCHER', true);
  await client.query('SELECT id FROM customer_accounts WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [tenantId, accountId]);
}

function requiresApproval(account: AccountRow, amount: string) {
  return account.loan_payment_approval_threshold !== null && minor(amount) >= minor(account.loan_payment_approval_threshold);
}

async function assertAvailable(client: PoolClient, tenantId: string, accountId: string, amount: string, excludedHold: string | null) {
  if (minor(await availableFor(client, tenantId, accountId, excludedHold)) < minor(amount)) {
    fail(422, 'ACCOUNT_INSUFFICIENT_FUNDS', 'La cuenta no tiene fondos disponibles suficientes para este pago.');
  }
}

async function expireDue(tenantId: string) {
  await repository.withTenant(tenantId, client =>
    client.query('SELECT customer_account_loan_payments_expire_170($1, 100)', [tenantId]));
}

/** Vencimientos de solicitudes; lo usa también el worker de cuentas. */
export async function expireAccountLoanPayments(tenantId: string) {
  return repository.withTenant(tenantId, async client =>
    Number((await client.query('SELECT customer_account_loan_payments_expire_170($1, 100) AS count', [tenantId])).rows[0].count));
}

const requestColumns = `r.id, r.account_id AS "accountId", a.account_number AS "accountNumber", r.loan_id AS "loanId",
  l.loan_number AS "loanNumber", r.client_id AS "clientId", c.first_name AS "holderFirstName", c.last_name AS "holderLastName",
  r.branch_id AS "branchId", b.name AS "branchName", r.currency, r.amount::text AS amount, r.payment_type AS "paymentType",
  r.principal_strategy AS "principalStrategy", r.notes, r.authorization_method AS "authorizationMethod",
  r.authorization_reference AS "authorizationReference", r.authorization_notes AS "authorizationNotes",
  r.identity_document_type AS "identityDocumentType", r.identity_document_last4 AS "identityDocumentLast4",
  r.status, CASE WHEN r.status IN ('PENDING','APPROVED') AND r.expires_at <= CURRENT_TIMESTAMP THEN 'EXPIRED'
    ELSE r.status END AS "effectiveStatus",
  r.requires_approval AS "requiresApproval", r.approval_threshold::text AS "approvalThreshold", r.hold_id AS "holdId",
  r.expires_at AS "expiresAt", r.requested_by AS "requestedBy", ru.name AS "requestedByName", r.requested_at AS "requestedAt",
  r.decided_by AS "decidedBy", du.name AS "decidedByName", r.decided_at AS "decidedAt", r.decision_reason AS "decisionReason",
  r.closed_by AS "closedBy", cu.name AS "closedByName", r.closed_at AS "closedAt", r.close_reason AS "closeReason",
  r.executed_by AS "executedBy", eu.name AS "executedByName", r.executed_at AS "executedAt",
  r.operational_date::text AS "operationalDate", r.payment_id AS "paymentId", r.receipt_number AS "receiptNumber",
  r.voucher_number AS "voucherNumber", r.reversed_by AS "reversedBy", vu.name AS "reversedByName", r.reversed_at AS "reversedAt",
  r.reversal_reason AS "reversalReason", r.reversal_voucher_number AS "reversalVoucherNumber", r.version,
  r.origin, r.mandate_id AS "mandateId", r.execution_id AS "executionId"`;
const requestJoins = `FROM customer_account_loan_payments r
  JOIN customer_accounts a ON a.tenant_id=r.tenant_id AND a.id=r.account_id
  JOIN loans l ON l.tenant_id=r.tenant_id AND l.id=r.loan_id
  JOIN clients c ON c.tenant_id=r.tenant_id AND c.id=r.client_id
  JOIN branches b ON b.tenant_id=r.tenant_id AND b.id=r.branch_id
  LEFT JOIN users ru ON ru.id=r.requested_by
  LEFT JOIN users du ON du.id=r.decided_by
  LEFT JOIN users cu ON cu.id=r.closed_by
  LEFT JOIN users eu ON eu.id=r.executed_by
  LEFT JOIN users vu ON vu.id=r.reversed_by`;

/** Acciones que la pantalla puede ofrecer; el servidor y la base vuelven a decidir. */
function present(row: Record<string, unknown>, auth: ReturnType<typeof authOf>) {
  const effective = row.effectiveStatus, self = auth.userId;
  return {
    ...row,
    capabilities: {
      canApprove: effective === 'PENDING' && row.requestedBy !== self && hasPermission(auth, 'accounts.loan-payments.approve'),
      canReject: effective === 'PENDING' && row.requestedBy !== self && hasPermission(auth, 'accounts.loan-payments.approve'),
      canCancel: effective === 'PENDING' && row.requestedBy === self && hasPermission(auth, 'accounts.loan-payments.create'),
      selfApprovalBlocked: effective === 'PENDING' && row.requestedBy === self
    }
  };
}

async function requestById(client: PoolClient, auth: ReturnType<typeof authOf>, id: string) {
  // La cuenta respeta su alcance de sucursal: una operación ajena responde 404.
  const result = await client.query(`SELECT ${requestColumns} ${requestJoins} WHERE r.tenant_id=$1 AND r.id=$2`, [auth.tenantId, id]);
  if (!result.rows[0]) fail(404, 'ACCOUNT_LOAN_PAYMENT_NOT_FOUND', 'Pago desde cuenta no encontrado.');
  return present(result.rows[0], auth);
}

async function lockedRequest(client: PoolClient, tenantId: string, id: string): Promise<RequestRow> {
  const result = await client.query<RequestRow>(`SELECT r.id, r.account_id, r.loan_id, r.client_id, r.branch_id,
      r.collection_branch_id, r.currency, r.amount::text AS amount, r.payment_type, r.principal_strategy, r.notes,
      r.authorization_method, r.authorization_reference, r.authorization_notes, r.request_fingerprint,
      r.status, r.requires_approval, r.hold_id, r.requested_by, r.version,
      (r.expires_at IS NOT NULL AND r.expires_at <= CURRENT_TIMESTAMP) AS expired, r.payment_id, r.account_movement_id,
      r.accounting_event_id, r.voucher_number, r.receipt_number
    FROM customer_account_loan_payments r
    JOIN customer_accounts a ON a.tenant_id=r.tenant_id AND a.id=r.account_id
    WHERE r.tenant_id=$1 AND r.id=$2 FOR UPDATE OF r`, [tenantId, id]);
  const row = result.rows[0];
  if (!row) fail(404, 'ACCOUNT_LOAN_PAYMENT_NOT_FOUND', 'Pago desde cuenta no encontrado.');
  return row;
}

async function requestAccountId(tenantId: string, id: string) {
  return repository.withTenant(tenantId, async client => {
    const result = await client.query<{ account_id: string }>(`SELECT r.account_id FROM customer_account_loan_payments r
        JOIN customer_accounts a ON a.tenant_id=r.tenant_id AND a.id=r.account_id WHERE r.tenant_id=$1 AND r.id=$2`, [tenantId, id]);
    if (!result.rows[0]) fail(404, 'ACCOUNT_LOAN_PAYMENT_NOT_FOUND', 'Pago desde cuenta no encontrado.');
    return result.rows[0].account_id;
  });
}

async function lockedRequestKey(client: PoolClient, tenantId: string, key: string) {
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 170))', [`${tenantId}:loan-payment:${key}`]);
  const existing = await client.query<{ id: string; request_fingerprint: string; account_id: string }>(
    'SELECT id, request_fingerprint, account_id FROM customer_account_loan_payments WHERE tenant_id=$1 AND idempotency_key=$2',
    [tenantId, key]);
  return existing.rows[0];
}

function assertSameRequest(existing: { request_fingerprint: string; account_id: string }, print: string, accountId: string) {
  if (existing.request_fingerprint !== print || existing.account_id !== accountId) {
    fail(409, 'IDEMPOTENCY_CONFLICT', 'Esa clave ya se usó para otro pago desde cuenta.');
  }
}

/** El comprobante MOV muestra lo que se copió una vez y nunca se reconstruye. */
async function issueVoucher(client: PoolClient, input: {
  tenantId: string; requestId: string; documentType: 'ACCOUNT_LOAN_PAYMENT' | 'ACCOUNT_LOAN_PAYMENT_REVERSAL';
  voucherNumber: string; account: AccountRow; actorId: string; operationalDate: string; reason?: string | null;
  originalVoucherNumber?: string | null;
}) {
  const context = await client.query<{
    company: string | null; tax_id: string | null; tax_id_type: string | null; operator: string | null;
    recorded_at: string; amount: string; currency: string; payment_type: string; principal_strategy: string | null;
    receipt_number: string; loan_number: string; requires_approval: boolean; requested_by: string | null;
    requested_at: string | null; approved_by: string | null; approved_at: string | null; authorization_method: string;
    authorization_reference: string; identity_document_type: string | null; identity_document_last4: string | null;
    collection_branch: string | null; balance_after: string; principal: string; interest: string; late_fee: string;
    charges: string; other: string; entry_number: string | null; origin: string; mandate_reference: string | null;
    execution_id: string | null;
  }>(`SELECT coalesce(o.legal_name, o.name) AS company, o.tax_id, o.tax_id_type,
        (SELECT name FROM users WHERE id=$3) AS operator,
        to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS recorded_at,
        r.amount::text AS amount, r.currency, r.payment_type, r.principal_strategy, r.receipt_number, l.loan_number,
        r.requires_approval, ru.name AS requested_by,
        to_char(r.requested_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS requested_at,
        du.name AS approved_by, to_char(r.decided_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS approved_at,
        r.authorization_method, r.authorization_reference, r.identity_document_type, r.identity_document_last4,
        r.origin, md.consent_reference AS mandate_reference, r.execution_id, cb.name AS collection_branch, customer_account_ledger_balance_162($1, r.account_id)::text AS balance_after,
        coalesce(sum(pa.principal_amount), 0)::text AS principal, coalesce(sum(pa.interest_amount), 0)::text AS interest,
        coalesce(sum(pa.late_fee_amount), 0)::text AS late_fee, coalesce(sum(pa.charges_amount), 0)::text AS charges,
        coalesce(sum(pa.other_amount), 0)::text AS other,
        (SELECT j.entry_number::text FROM accounting_events e JOIN accounting_journal_entries j
            ON j.tenant_id=e.tenant_id AND j.id=e.journal_entry_id
          WHERE e.tenant_id=$1 AND e.id=CASE WHEN $4 THEN r.reversal_event_id ELSE r.accounting_event_id END) AS entry_number
      FROM financial_organizations_177 o
      JOIN customer_account_loan_payments r ON r.tenant_id=o.id AND r.id=$2
      JOIN loans l ON l.tenant_id=r.tenant_id AND l.id=r.loan_id
      LEFT JOIN branches cb ON cb.tenant_id=r.tenant_id AND cb.id=r.collection_branch_id
      LEFT JOIN payment_allocations pa ON pa.tenant_id=r.tenant_id AND pa.payment_id=r.payment_id
      LEFT JOIN users ru ON ru.id=r.requested_by LEFT JOIN users du ON du.id=r.decided_by
      LEFT JOIN customer_account_autodebit_mandates md ON md.tenant_id=r.tenant_id AND md.id=r.mandate_id
     WHERE o.id=$1
     GROUP BY o.id,o.legal_name,o.name,o.tax_id,o.tax_id_type, r.id, l.id, ru.name, du.name, cb.name, md.consent_reference`,
  [input.tenantId, input.requestId, input.actorId, input.documentType === 'ACCOUNT_LOAN_PAYMENT_REVERSAL']);
  const row = context.rows[0]!;
  const snapshot = {
    documentType: input.documentType,
    voucherNumber: input.voucherNumber,
    loanPaymentId: input.requestId,
    originalVoucherNumber: input.originalVoucherNumber ?? null,
    journalEntryNumber: row.entry_number,
    company: { name: row.company, taxIdType: row.tax_id_type, taxId: row.tax_id },
    branch: { name: input.account.branch_name },
    collectionBranch: { name: row.collection_branch },
    operator: { name: row.operator },
    account: { accountNumber: input.account.account_number, productName: input.account.product_name,
      holderName: clientDisplayName({ firstName: input.account.holder_first_name, lastName: input.account.holder_last_name }),
      ledgerBalanceAfter: row.balance_after },
    loan: { number: row.loan_number, receiptNumber: row.receipt_number,
      paymentType: row.payment_type, principalStrategy: row.principal_strategy },
    allocation: { capital: row.principal, interest: row.interest, lateFee: row.late_fee, charges: row.charges, other: row.other },
    authorization: { method: row.authorization_method, reference: row.authorization_reference,
      identityDocumentType: row.identity_document_type, identityDocumentLast4: row.identity_document_last4 },
    amount: row.amount,
    currency: row.currency,
    reason: input.reason ?? null,
    status: input.documentType === 'ACCOUNT_LOAN_PAYMENT_REVERSAL' ? 'REVERSED' : 'EXECUTED',
    approval: row.requires_approval
      ? { required: true, reference: input.requestId, requestedBy: row.requested_by, requestedAt: row.requested_at,
        approvedBy: row.approved_by, approvedAt: row.approved_at }
      : { required: false },
    operationalDate: input.operationalDate,
    recordedAt: row.recorded_at,
    // 171: origen del cobro; el débito automático identifica su mandato y su ejecución.
    origin: row.origin,
    ...(row.origin === 'AUTO_DEBIT' ? { mandate: { reference: row.mandate_reference, executionId: row.execution_id } } : {})
  };
  await client.query(`INSERT INTO customer_account_loan_payment_vouchers(tenant_id,loan_payment_id,document_type,voucher_number,
      snapshot,snapshot_sha256,issued_by) VALUES($1,$2,$3,$4,$5::jsonb,repeat('0',64),$6)`,
  [input.tenantId, input.requestId, input.documentType, input.voucherNumber, JSON.stringify(snapshot), input.actorId]);
}

/**
 * Ejecuta el cobro canónico con la cuenta como fuente de fondos, dentro de la
 * transacción del llamador, y marca la operación ejecutada con sus piezas.
 */
async function execute(client: PoolClient, input: {
  auth: ReturnType<typeof authOf>; assignedOnly: boolean; request: Pick<RequestRow, 'id' | 'loan_id' | 'collection_branch_id'
    | 'amount' | 'currency' | 'payment_type' | 'principal_strategy' | 'notes' | 'authorization_reference' | 'hold_id'>;
  account: AccountRow;
  /** 171: cobro iniciado por un mandato vigente (débito automático), no por una persona. */
  automatic?: { mandateId: string; consentReference: string; executionId: string };
  /** Cierre 2H: intención confirmada; el motor la exige en todo cobro presencial desde cuenta. */
  expectedIntent?: string;
}) {
  const { auth, request, account, automatic } = input;
  let debit: { accountNumber: string; voucherNumber: string; movementId: string; eventId: string; mandateReference?: string } | null = null;
  const funding: PaymentFundingSource = {
    accountingBranchId: account.branch_id,
    automatic: Boolean(automatic),
    settle: async (txn, piece) => {
      const voucherNumber = await allocateCommercialNumber(txn, auth.tenantId, 'ACCOUNT_VOUCHER', piece.operationalDate);
      const movement = await postMovement(txn, {
        tenantId: auth.tenantId, accountId: account.id, movementType: loanMovementType(piece.paymentType), direction: 'DEBIT',
        amount: piece.amount, currency: piece.currency, operationalDate: piece.operationalDate, actorId: auth.userId,
        sourceModule: 'payments', sourceType: 'payment', sourceId: piece.paymentId, idempotencyKey: request.id,
        description: automatic ? `Débito automático del préstamo ${piece.loanNumber}`
          : piece.paymentType === 'PRINCIPAL'
            ? `Abono a capital del préstamo ${piece.loanNumber}` : `Pago del préstamo ${piece.loanNumber}`,
        correlationId: request.id, accountingEventId: piece.accountingEventId,
        documentReferences: [{ kind: 'ACCOUNT_VOUCHER', reference: voucherNumber },
          { kind: 'LOAN_RECEIPT', reference: piece.receiptNumber }, { kind: 'LOAN_NUMBER', reference: piece.loanNumber },
          ...(automatic ? [{ kind: 'AUTODEBIT_MANDATE', reference: automatic.consentReference }] : [])],
        consumedHoldId: request.hold_id
      });
      debit = { accountNumber: maskAccountNumber(account.account_number), voucherNumber, movementId: movement.id,
        eventId: piece.accountingEventId, ...(automatic ? { mandateReference: automatic.consentReference } : {}) };
      return debit;
    }
  };
  const data: PaymentData = {
    loanId: request.loan_id, amount: Number(request.amount), method: 'CUSTOMER_ACCOUNT', paymentType: request.payment_type,
    principalStrategy: request.principal_strategy, reference: request.authorization_reference, notes: request.notes,
    collectedByUserId: null, collectorIsRecorder: false, idempotencyKey: request.id, deviceId: null, latitude: null,
    longitude: null, evidenceUrls: [], evidenceIds: [], cashSessionId: null, receivedDenominationLines: [],
    changeDenominationLines: []
  };
  const result = await registerPayment(client, {
    actor: { tenantId: auth.tenantId, userId: auth.userId, role: auth.role, permissions: auth.permissions },
    collectionBranchId: request.collection_branch_id, assignedOnly: input.assignedOnly, data,
    idempotencyKey: request.id,
    requestFingerprint: paymentRequestFingerprint({ actorUserId: auth.userId, collectionBranchId: request.collection_branch_id,
      loanId: request.loan_id, amount: data.amount, method: data.method, paymentType: data.paymentType,
      principalStrategy: data.principalStrategy, reference: data.reference, notes: data.notes }),
    funding, expectedIntent: input.expectedIntent ?? null
  });
  if ('error' in result) {
    const failure = paymentFailure(result);
    throw Object.assign(new Error(failure.message), { status: failure.status, code: failure.code,
      ...(failure.details ? { details: failure.details } : {}) });
  }
  const settled = debit as { accountNumber: string; voucherNumber: string; movementId: string; eventId: string } | null;
  if (result.idempotentReplay || !settled) {
    fail(409, 'ACCOUNT_LOAN_PAYMENT_INCOMPLETE', 'El pago desde la cuenta no se completó; no se registró.');
  }
  await client.query(`UPDATE customer_account_loan_payments SET status='EXECUTED', executed_by=$3, operational_date=$4::date,
      payment_id=$5, receipt_number=$6, accounting_event_id=$7, account_movement_id=$8, voucher_number=$9, version=version+1
    WHERE tenant_id=$1 AND id=$2`,
  [auth.tenantId, request.id, auth.userId, result.operationalDate, result.id, result.receiptNumber, settled.eventId,
    settled.movementId, settled.voucherNumber]);
  await issueVoucher(client, { tenantId: auth.tenantId, requestId: request.id, documentType: 'ACCOUNT_LOAN_PAYMENT',
    voucherNumber: settled.voucherNumber, account, actorId: auth.userId, operationalDate: String(result.operationalDate) });
  await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_LOAN_PAYMENT_EXECUTED', 'customer-account', account.id, {
    loanPaymentId: request.id, loanId: request.loan_id, paymentId: result.id, receiptNumber: result.receiptNumber,
    voucherNumber: settled.voucherNumber, amount: request.amount, currency: request.currency, paymentType: request.payment_type,
    accountMovementId: settled.movementId, accountingEventId: settled.eventId, holdId: request.hold_id,
    ...(automatic ? { origin: 'AUTO_DEBIT', mandateId: automatic.mandateId, executionId: automatic.executionId } : {})
  });
  return { paymentId: String(result.id), receiptNumber: String(result.receiptNumber), voucherNumber: settled.voucherNumber };
}

/**
 * Registrar un pago desde cuenta. Bajo el umbral del producto se ejecuta en la
 * misma operación; desde el umbral se reservan los fondos y queda pendiente de
 * aprobación por otra persona.
 */
export async function createLoanPayment(req: Request) {
  const auth = authOf(req), data = loanPaymentCreateSchema.parse(req.body), accountId = String(req.params.accountId);
  const collectionBranchId = operationalBranchId(req), assignedOnly = assignedPortfolioOnly(req);
  const print = loanPaymentFingerprint(accountId, auth.userId, data);
  // Un reintento tras un timeout o un doble clic devuelve la misma operación.
  const replay = await repository.withTenant(auth.tenantId, async client => {
    const existing = await lockedRequestKey(client, auth.tenantId, data.idempotencyKey);
    if (!existing) return null;
    assertSameRequest(existing, print, accountId);
    return existing.id;
  });
  if (replay) return { replayed: true, ...await repository.withTenant(auth.tenantId, client => requestById(client, auth, replay)) };
  if (!hasPermission(auth, 'accounts.loan-payments.create') || !hasPermission(auth, 'payments.create')) {
    fail(403, 'ACCOUNT_LOAN_PAYMENT_FORBIDDEN', 'Registrar pagos de préstamos desde cuentas requiere los permisos de cobro y de pagos desde cuentas.');
  }
  await assertDecisionAllowed(req, accountId, 'LOAN_PAYMENT');
  const outcome = await repository.withTenant(auth.tenantId, async client => {
    const existing = await lockedRequestKey(client, auth.tenantId, data.idempotencyKey);
    if (existing) { assertSameRequest(existing, print, accountId); return { id: existing.id, replayed: true }; }
    await assertCommercialAccess(client, auth.tenantId);
    const account = await readAccount(client, auth.tenantId, accountId);
    const loan = await readLoan(client, auth.tenantId, data.loanId, assignedOnly, auth.userId);
    if (await companyHolder(client, auth.tenantId, account.id)) {
      fail(409, 'BUSINESS_SAVINGS_LOAN_PAYMENT_MANDATE_ONLY',
        'Una cuenta de empresa paga préstamos solo mediante un mandato autorizado por sus firmantes.');
    }
    await assertPayable(client, auth.tenantId, account, loan);
    // Una autorización presencial respalda una sola operación de la cuenta.
    const reused = await client.query('SELECT 1 FROM customer_account_loan_payments WHERE tenant_id=$1 AND account_id=$2 AND authorization_reference=$3',
      [auth.tenantId, account.id, data.authorization.reference]);
    if (reused.rowCount) {
      fail(409, 'ACCOUNT_LOAN_PAYMENT_AUTHORIZATION_REUSED',
        'Esa autorización del titular ya respaldó otra operación de esta cuenta: registra una autorización nueva.');
    }
    await assertAvailable(client, auth.tenantId, account.id, data.amount, null);
    const requestId = randomUUID();
    if (requiresApproval(account, data.amount)) {
      return { id: await requestApproval(client, auth, account, loan, data, requestId, print, collectionBranchId), replayed: false };
    }
    await lockForPayment(client, auth.tenantId, loan.id, account.id);
    await assertAvailable(client, auth.tenantId, account.id, data.amount, null);
    await insertRequest(client, auth, account, loan, data, requestId, print, collectionBranchId, null);
    // El motor recalcula el reparto con el préstamo bloqueado y lo compara con lo confirmado.
    await execute(client, { auth, assignedOnly, account, expectedIntent: data.expectedIntent, request: { id: requestId, loan_id: loan.id,
      collection_branch_id: collectionBranchId, amount: data.amount, currency: account.currency, payment_type: data.paymentType,
      principal_strategy: data.principalStrategy, notes: data.notes, authorization_reference: data.authorization.reference,
      hold_id: null } });
    return { id: requestId, replayed: false };
  });
  // El segundo clic que esperó el cerrojo de la clave es un replay del primero.
  return { replayed: outcome.replayed, ...await repository.withTenant(auth.tenantId, client => requestById(client, auth, outcome.id)) };
}

async function insertRequest(client: PoolClient, auth: ReturnType<typeof authOf>, account: AccountRow, loan: LoanRow,
  data: LoanPaymentCreate, requestId: string, print: string, collectionBranchId: string,
  approval: { holdId: string; expiresAt: string; threshold: string } | null) {
  await client.query(`INSERT INTO customer_account_loan_payments(id,tenant_id,account_id,loan_id,client_id,branch_id,
      collection_branch_id,currency,amount,payment_type,principal_strategy,notes,authorization_method,authorization_reference,
      authorization_notes,identity_document_type,identity_document_last4,requires_approval,approval_threshold,status,hold_id,
      expires_at,requested_by,idempotency_key,request_fingerprint)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::numeric,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19::numeric,$20,$21,$22::timestamptz,$23,$24,$25)`,
  [requestId, auth.tenantId, account.id, loan.id, loan.client_id, account.branch_id, collectionBranchId, account.currency,
    data.amount, data.paymentType, data.principalStrategy, data.notes, data.authorization.method, data.authorization.reference,
    data.authorization.notes, account.holder_document_type, documentLast4(account.holder_document_number), approval !== null,
    approval?.threshold ?? null, approval ? 'PENDING' : 'PROCESSING', approval?.holdId ?? null, approval?.expiresAt ?? null,
    auth.userId, data.idempotencyKey, print]);
  await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_LOAN_PAYMENT_AUTHORIZED', 'customer-account', account.id, {
    loanPaymentId: requestId, loanId: loan.id, amount: data.amount, currency: account.currency, paymentType: data.paymentType,
    authorizationMethod: data.authorization.method, authorizationReference: data.authorization.reference,
    identityVerified: true, requiresApproval: approval !== null
  });
}

async function requestApproval(client: PoolClient, auth: ReturnType<typeof authOf>, account: AccountRow, loan: LoanRow,
  data: LoanPaymentCreate, requestId: string, print: string, collectionBranchId: string) {
  // Cierre 2H: la solicitud nace atada a un reparto vigente (préstamo antes que cuenta).
  await client.query('SELECT id FROM loans WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [auth.tenantId, loan.id]);
  await assertIntentCurrent(client, auth.tenantId, auth.userId, { loanId: loan.id, amount: data.amount,
    paymentType: data.paymentType }, token => token === data.expectedIntent);
  await client.query('SELECT id FROM customer_accounts WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [auth.tenantId, account.id]);
  await assertAvailable(client, auth.tenantId, account.id, data.amount, null);
  // La aprobación vale para el día operativo de la empresa, como máximo 8 horas.
  const expiry = await client.query<{ expires_at: string }>(`SELECT to_char(least(CURRENT_TIMESTAMP + interval '8 hours',
        ((CURRENT_TIMESTAMP AT TIME ZONE o.timezone)::date + 1)::timestamp AT TIME ZONE o.timezone) AT TIME ZONE 'UTC',
        'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS expires_at FROM financial_organizations_177 o WHERE o.id=$1`, [auth.tenantId]);
  const expiresAt = expiry.rows[0]!.expires_at;
  const hold = await reserveFunds(client, {
    tenantId: auth.tenantId, accountId: account.id, amount: data.amount, currency: account.currency, actorId: auth.userId,
    reason: `Reserva del pago del préstamo ${loan.loan_number} autorizado por el titular.`,
    sourceModule: 'accounts', sourceType: 'customer_account_loan_payment', sourceId: requestId, expiresAt, idempotencyKey: requestId
  });
  await insertRequest(client, auth, account, loan, data, requestId, print, collectionBranchId,
    { holdId: hold.id, expiresAt, threshold: account.loan_payment_approval_threshold! });
  await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_LOAN_PAYMENT_REQUESTED', 'customer-account', account.id, {
    loanPaymentId: requestId, loanId: loan.id, amount: data.amount, currency: account.currency, holdId: hold.id, expiresAt,
    approvalThreshold: account.loan_payment_approval_threshold
  });
  return requestId;
}

/**
 * Cierre 2H (2H-01): recalcula la intención con el préstamo ya bloqueado (la misma
 * previsualización que vio quien cobra) y exige que coincida con la confirmada. Si
 * no, 409 con lo que haría ahora el mismo importe; nunca se reaplica en silencio.
 */
async function assertIntentCurrent(client: PoolClient, tenantId: string, userId: string,
  input: { loanId: string; amount: string; paymentType: 'INSTALLMENT' | 'PRINCIPAL' },
  matches: (token: string) => boolean) {
  const preview = await computePaymentPreview(client, { tenantId, userId, assignedOnly: false, loanId: input.loanId,
    amount: Number(input.amount), paymentType: input.paymentType });
  if (!matches(preview.intentToken)) {
    throw Object.assign(new Error('El estado del préstamo cambió desde que se revisó el pago (por ejemplo, otro cobro o un '
      + 'débito automático). No se registró nada: revisa nuevamente los importes y confirma otra vez.'), {
      status: 409, code: 'PAYMENT_INTENT_STALE',
      details: { current: { operationalDate: preview.operationalDate, balance: preview.balanceBefore.toFixed(2),
        targets: preview.intentTargets } }
    });
  }
  return preview.intentToken;
}

function assertVersion(row: { version: number }, version: number) {
  if (row.version !== version) fail(409, 'ACCOUNT_LOAN_PAYMENT_VERSION_CONFLICT', 'El pago cambió mientras lo revisabas.');
}
function assertPending(row: { status: string; expired: boolean }) {
  if (row.status === 'EXPIRED' || (row.expired && ['PENDING', 'APPROVED'].includes(row.status))) {
    fail(409, 'ACCOUNT_LOAN_PAYMENT_EXPIRED', 'La solicitud venció; prepara una nueva con una autorización nueva del titular.');
  }
  if (row.status !== 'PENDING') fail(409, 'ACCOUNT_LOAN_PAYMENT_TRANSITION_INVALID', 'El pago no admite ese cambio de estado.');
}

/**
 * Aprobar: otra persona distinta de quien solicitó, con declaración vigente y
 * sin conflicto con la cuenta. Se revalida todo y la aprobación ejecuta el
 * cobro canónico en la misma transacción, consumiendo la reserva una sola vez.
 */
export async function approveLoanPayment(req: Request) {
  const auth = authOf(req), data = loanPaymentDecisionSchema.parse(req.body), id = String(req.params.loanPaymentId);
  const assignedOnly = assignedPortfolioOnly(req);
  if (!hasPermission(auth, 'accounts.loan-payments.approve') || !hasPermission(auth, 'payments.create')) {
    fail(403, 'ACCOUNT_LOAN_PAYMENT_FORBIDDEN', 'Aprobar pagos de préstamos desde cuentas requiere los permisos de cobro y de aprobación.');
  }
  await expireDue(auth.tenantId);
  await assertDecisionAllowed(req, await requestAccountId(auth.tenantId, id), 'LOAN_PAYMENT_APPROVAL');
  await repository.withTenant(auth.tenantId, async client => {
    await assertCommercialAccess(client, auth.tenantId);
    const row = await lockedRequest(client, auth.tenantId, id);
    assertPending(row);
    assertVersion(row, data.version);
    if (row.requested_by === auth.userId) {
      fail(403, 'ACCOUNT_LOAN_PAYMENT_SELF_APPROVAL', 'Quien solicita un pago desde cuenta no puede aprobarlo: corresponde a otra persona.');
    }
    const account = await readAccount(client, auth.tenantId, row.account_id);
    const loan = await readLoan(client, auth.tenantId, row.loan_id, assignedOnly, auth.userId);
    await assertPayable(client, auth.tenantId, account, loan);
    await lockForPayment(client, auth.tenantId, loan.id, account.id);
    /*
     * Cierre 2H: la solicitud guarda la intención dentro de su huella. Con el préstamo
     * bloqueado se recalcula el reparto vigente y solo se aprueba si reproduce esa
     * huella: si un débito automático u otro cobro cambió el préstamo mientras
     * esperaba, 409 y la solicitud sigue pendiente para rechazarla (libera la
     * reserva) y registrar una nueva con el titular.
     */
    const intent = await assertIntentCurrent(client, auth.tenantId, auth.userId, { loanId: row.loan_id, amount: row.amount,
      paymentType: row.payment_type }, token => loanPaymentFingerprint(row.account_id, row.requested_by, {
      loanId: row.loan_id, amount: row.amount, paymentType: row.payment_type, principalStrategy: row.principal_strategy,
      notes: row.notes, idempotencyKey: row.id,
      authorization: { identityVerified: true, method: row.authorization_method as LoanPaymentCreate['authorization']['method'],
        reference: row.authorization_reference, notes: row.authorization_notes },
      expectedIntent: token }) === row.request_fingerprint);
    await assertAvailable(client, auth.tenantId, account.id, row.amount, row.hold_id);
    await client.query(`UPDATE customer_account_loan_payments SET status='APPROVED', decided_by=$3, decision_reason=$4,
        version=version+1 WHERE tenant_id=$1 AND id=$2`, [auth.tenantId, id, auth.userId, data.reason]);
    await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_LOAN_PAYMENT_APPROVED', 'customer-account', account.id,
      { loanPaymentId: id, amount: row.amount, currency: row.currency, holdId: row.hold_id, reason: data.reason });
    await execute(client, { auth, assignedOnly, account, request: row, expectedIntent: intent });
  });
  return repository.withTenant(auth.tenantId, client => requestById(client, auth, id));
}

/** Rechazar: libera la reserva con evidencia; quien solicitó cancela, no rechaza. */
export async function rejectLoanPayment(req: Request) {
  return closeRequest(req, 'reject');
}

/** Cancelar una solicitud propia pendiente; libera la reserva. */
export async function cancelLoanPayment(req: Request) {
  return closeRequest(req, 'cancel');
}

async function closeRequest(req: Request, action: 'reject' | 'cancel') {
  const auth = authOf(req), data = loanPaymentRejectSchema.parse(req.body), id = String(req.params.loanPaymentId);
  await expireDue(auth.tenantId);
  await assertDecisionAllowed(req, await requestAccountId(auth.tenantId, id),
    action === 'reject' ? 'LOAN_PAYMENT_REJECTION' : 'LOAN_PAYMENT_CANCELLATION');
  await repository.withTenant(auth.tenantId, async client => {
    await assertCommercialAccess(client, auth.tenantId, 'RELEASE');
    const row = await lockedRequest(client, auth.tenantId, id);
    assertPending(row);
    assertVersion(row, data.version);
    if (action === 'reject' && row.requested_by === auth.userId) {
      fail(403, 'ACCOUNT_LOAN_PAYMENT_SELF_APPROVAL', 'Quien solicita un pago desde cuenta no puede rechazarlo: puede cancelarlo.');
    }
    if (action === 'cancel' && row.requested_by !== auth.userId) {
      fail(403, 'ACCOUNT_LOAN_PAYMENT_CANCEL_FORBIDDEN', 'Solo quien solicitó el pago puede cancelarlo; otra persona lo rechaza.');
    }
    await releaseReserve(client, { tenantId: auth.tenantId, holdId: row.hold_id!, actorId: auth.userId,
      reason: `Pago desde cuenta ${action === 'reject' ? 'rechazado' : 'cancelado'}: ${data.reason}` });
    if (action === 'reject') {
      await client.query(`UPDATE customer_account_loan_payments SET status='REJECTED', decided_by=$3, decision_reason=$4,
          version=version+1 WHERE tenant_id=$1 AND id=$2`, [auth.tenantId, id, auth.userId, data.reason]);
    } else {
      await client.query(`UPDATE customer_account_loan_payments SET status='CANCELLED', closed_by=$3, close_reason=$4,
          version=version+1 WHERE tenant_id=$1 AND id=$2`, [auth.tenantId, id, auth.userId, data.reason]);
    }
    await audit(client, auth.tenantId, auth.userId, action === 'reject' ? 'ACCOUNT_LOAN_PAYMENT_REJECTED' : 'ACCOUNT_LOAN_PAYMENT_CANCELLED',
      'customer-account', row.account_id, { loanPaymentId: id, amount: row.amount, currency: row.currency, holdId: row.hold_id,
        reason: data.reason });
  });
  return repository.withTenant(auth.tenantId, client => requestById(client, auth, id));
}

/**
 * Anulación canónica de un cobro desde cuenta (POST /payments/:id/void), en su
 * misma transacción: con el hecho del cobro ya revertido por el motor, compensa
 * el débito de la cuenta con el hecho inverso y emite el comprobante del reverso.
 * Nunca queda el préstamo restaurado con el débito intacto, ni al revés.
 */
export async function reverseLoanPaymentFunding(client: PoolClient, input: {
  tenantId: string; actorId: string; paymentId: string; reversalEventId: string; reason: string; operationalDate: string;
}) {
  const found = await client.query<{ id: string }>(`SELECT id FROM customer_account_loan_payments
      WHERE tenant_id=$1 AND payment_id=$2`, [input.tenantId, input.paymentId]);
  if (!found.rows[0]) fail(409, 'ACCOUNT_LOAN_PAYMENT_INCOMPLETE', 'El pago desde cuenta no tiene su operación de cuenta.');
  const row = await lockedRequest(client, input.tenantId, found.rows[0].id);
  if (row.status !== 'EXECUTED' || !row.account_movement_id) {
    fail(409, 'ACCOUNT_LOAN_PAYMENT_TRANSITION_INVALID', 'El pago desde cuenta ya fue revertido o no está ejecutado.');
  }
  const account = await readAccount(client, input.tenantId, row.account_id);
  const voucherNumber = await allocateCommercialNumber(client, input.tenantId, 'ACCOUNT_VOUCHER', input.operationalDate);
  const movement = await postMovement(client, {
    tenantId: input.tenantId, accountId: row.account_id, movementType: loanMovementType(row.payment_type), direction: 'CREDIT',
    amount: row.amount, currency: row.currency, operationalDate: input.operationalDate, actorId: input.actorId,
    sourceModule: 'payments', sourceType: 'payment', sourceId: input.paymentId, idempotencyKey: derivedUuid(`${row.id}:reversal`),
    description: `Reverso del pago ${row.receipt_number}: ${input.reason}`.slice(0, 300), correlationId: row.id,
    accountingEventId: input.reversalEventId, reversalOf: row.account_movement_id,
    documentReferences: [{ kind: 'ACCOUNT_VOUCHER', reference: voucherNumber },
      { kind: 'LOAN_RECEIPT', reference: row.receipt_number! }, { kind: 'ORIGINAL_VOUCHER', reference: row.voucher_number! }]
  });
  await client.query(`UPDATE customer_account_loan_payments SET status='REVERSED', reversed_by=$3, reversal_reason=$4,
      reversal_event_id=$5, reversal_movement_id=$6, reversal_voucher_number=$7, version=version+1
    WHERE tenant_id=$1 AND id=$2`,
  [input.tenantId, row.id, input.actorId, input.reason, input.reversalEventId, movement.id, voucherNumber]);
  await issueVoucher(client, { tenantId: input.tenantId, requestId: row.id, documentType: 'ACCOUNT_LOAN_PAYMENT_REVERSAL',
    voucherNumber, account, actorId: input.actorId, operationalDate: input.operationalDate, reason: input.reason,
    originalVoucherNumber: row.voucher_number });
  // 171: la ejecución automática que cobró queda revertida; nunca se reintenta sola.
  await client.query(`UPDATE customer_account_autodebit_executions SET status='REVERSED', version=version+1
    WHERE tenant_id=$1 AND loan_payment_id=$2 AND status='SUCCEEDED'`, [input.tenantId, row.id]);
  await audit(client, input.tenantId, input.actorId, 'ACCOUNT_LOAN_PAYMENT_REVERSED', 'customer-account', row.account_id, {
    loanPaymentId: row.id, paymentId: input.paymentId, amount: row.amount, currency: row.currency, voucherNumber,
    originalVoucherNumber: row.voucher_number, accountMovementId: movement.id, reversalEventId: input.reversalEventId,
    reason: input.reason
  });
  return { voucherNumber, movementId: movement.id };
}

/** Ejecutor técnico de los débitos automáticos (171): sin credencial ni sesión, solo para el worker. */
export { AUTODEBIT_EXECUTOR_ID };

/**
 * Cobro automático de una obligación (171), dentro de la transacción del worker,
 * que ya bloqueó la ejecución, el mandato, el préstamo, el período y la cuenta y
 * revalidó el importe con el motor. Registra la operación de origen AUTO_DEBIT
 * y ejecuta el mismo cobro canónico que el pago manual (170).
 */
export async function executeMandateDebit(client: PoolClient, input: {
  tenantId: string; accountId: string; loanId: string; amount: string; collectionBranchId: string;
  mandate: { id: string; consentReference: string; businessInstrumentId?: string | null }; executionId: string; attemptNo: number;
}) {
  const account = await readAccount(client, input.tenantId, input.accountId);
  const loan = await readLoan(client, input.tenantId, input.loanId, false, AUTODEBIT_EXECUTOR_ID);
  const auth = { tenantId: input.tenantId, userId: AUTODEBIT_EXECUTOR_ID, role: 'CUSTOM', permissions: ['payments.create'] } as
    unknown as ReturnType<typeof authOf>;
  // Una obligación, un intento: la clave del cobro se deriva de ambos y nunca se repite.
  const requestId = derivedUuid(`${input.executionId}:${input.attemptNo}`);
  const reference = `MANDATO ${input.mandate.consentReference}`.slice(0, 120);
  const print = loanPaymentFingerprint(account.id, AUTODEBIT_EXECUTOR_ID, {
    loanId: loan.id, amount: input.amount, paymentType: 'INSTALLMENT', principalStrategy: null, notes: null, idempotencyKey: requestId,
    authorization: { identityVerified: true, method: 'SIGNED_FORM', reference: `${reference}:${input.executionId}`, notes: null }
  });
  await client.query(`INSERT INTO customer_account_loan_payments(id,tenant_id,account_id,loan_id,client_id,branch_id,
      collection_branch_id,currency,amount,payment_type,principal_strategy,notes,authorization_method,authorization_reference,
      authorization_notes,identity_document_type,identity_document_last4,requires_approval,approval_threshold,status,hold_id,
      expires_at,requested_by,idempotency_key,request_fingerprint,origin,mandate_id,execution_id)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::numeric,'INSTALLMENT',NULL,NULL,'STANDING_MANDATE',$10,NULL,NULL,NULL,false,NULL,
      'PROCESSING',NULL,NULL,$11,$12,$13,'AUTO_DEBIT',$14,$15)`,
  [requestId, input.tenantId, account.id, loan.id, loan.client_id, account.branch_id, input.collectionBranchId, account.currency,
    input.amount, `AUTO-${input.executionId}`, AUTODEBIT_EXECUTOR_ID, requestId, print, input.mandate.id, input.executionId]);
  if (input.mandate.businessInstrumentId) {
    // K5-B: la autorización del instrumento se revalida bajo bloqueo y la consume el débito.
    await authorize(client, { tenantId: input.tenantId, actorId: AUTODEBIT_EXECUTOR_ID, accountId: account.id,
      clientId: loan.client_id, act: 'AUTODEBIT_EXECUTE', stage: 'EXECUTION', operationRef: `autodebit:${requestId}`, operationFingerprint: print,
      amount: input.amount, currency: account.currency, loanId: loan.id, mandateInstrumentId: input.mandate.businessInstrumentId });
  }
  const executed = await execute(client, { auth, assignedOnly: false, account,
    request: { id: requestId, loan_id: loan.id, collection_branch_id: input.collectionBranchId, amount: input.amount,
      currency: account.currency, payment_type: 'INSTALLMENT', principal_strategy: null, notes: null,
      authorization_reference: reference, hold_id: null },
    automatic: { mandateId: input.mandate.id, consentReference: input.mandate.consentReference, executionId: input.executionId } });
  return { loanPaymentId: requestId, ...executed };
}

/** UUID estable derivado de otro: el débito compensatorio tiene su propia clave idempotente. */
function derivedUuid(seed: string) {
  const hex = createHash('sha256').update(seed).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** Cuentas del prestatario que pueden pagar el préstamo, con el disponible del servidor. */
export async function loanPaymentContext(req: Request) {
  const auth = authOf(req), query = loanPaymentContextSchema.parse(req.query ?? {}), assignedOnly = assignedPortfolioOnly(req);
  return repository.withTenant(auth.tenantId, async client => {
    const commercial = await resolveCommercialAccess(client, auth.tenantId);
    const loan = await readLoan(client, auth.tenantId, query.loanId, assignedOnly, auth.userId);
    const accounts = await client.query<{ id: string }>(`SELECT a.id FROM customer_accounts a
        JOIN customer_account_parties p ON p.tenant_id=a.tenant_id AND p.account_id=a.id AND p.role='PRIMARY_HOLDER'
          AND p.valid_until IS NULL AND p.client_id=$2
       WHERE a.tenant_id=$1 AND a.status IN ('ACTIVE','SUSPENDED') ORDER BY a.account_number`, [auth.tenantId, loan.client_id]);
    const items = [];
    for (const { id } of accounts.rows) {
      const account = await readAccount(client, auth.tenantId, id);
      const reasons: string[] = [];
      if (account.status !== 'ACTIVE') reasons.push('STATUS');
      if (account.restriction === 'NO_DEBITS' || account.restriction === 'TOTAL') reasons.push('RESTRICTED');
      if (account.currency !== loan.currency) reasons.push('CURRENCY');
      if (!account.loan_payments_enabled) reasons.push('PRODUCT');
      if (!await classAuthorized(client, auth.tenantId, account.regulatory_class)) reasons.push('AUTHORIZATION');
      if (!await liabilityConfigured(client, auth.tenantId, account.branch_id, account.currency)) reasons.push('ACCOUNTING');
      const available = await availableFor(client, auth.tenantId, account.id, null);
      if (minor(available) <= 0n) reasons.push('NO_FUNDS');
      items.push({ accountId: account.id, accountNumber: account.account_number, productName: account.product_name,
        currency: account.currency, branchName: account.branch_name, status: account.status, restriction: account.restriction,
        availableBalance: available, approvalThreshold: account.loan_payment_approval_threshold,
        eligible: reasons.length === 0, reasons });
    }
    return {
      loanId: loan.id, loanNumber: loan.loan_number, currency: loan.currency, clientId: loan.client_id,
      holderIdentified: await holderIdentified(client, auth.tenantId, loan.client_id),
      commercialAvailable: commercial.available, loanPayable: isLiveLoanStatus(loan.status),
      canRequest: hasPermission(auth, 'accounts.loan-payments.create') && hasPermission(auth, 'payments.create'),
      accounts: items
    };
  });
}

export async function accountLoanPayments(req: Request) {
  const auth = authOf(req), accountId = String(req.params.accountId), filters = loanPaymentListSchema.parse(req.query ?? {});
  return repository.withTenant(auth.tenantId, async client => {
    const visible = await client.query('SELECT 1 FROM customer_accounts WHERE tenant_id=$1 AND id=$2', [auth.tenantId, accountId]);
    if (!visible.rowCount) fail(404, 'ACCOUNT_NOT_FOUND', 'Cuenta no encontrada.');
    const values: unknown[] = [auth.tenantId, accountId];
    let where = 'r.tenant_id=$1 AND r.account_id=$2';
    if (filters.status) { values.push(filters.status); where += ` AND r.status=$${values.length}`; }
    const total = await client.query<{ total: number }>(`SELECT count(*)::int AS total ${requestJoins} WHERE ${where}`, values);
    const rows = await client.query(`SELECT ${requestColumns} ${requestJoins} WHERE ${where}
        ORDER BY r.requested_at DESC, r.id LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
    [...values, filters.pageSize, (filters.page - 1) * filters.pageSize]);
    return { items: rows.rows.map(row => present(row, auth)), total: total.rows[0]!.total, page: filters.page, pageSize: filters.pageSize };
  });
}

/** Bandeja de aprobación: solicitudes vigentes de cuentas visibles para quien revisa. */
export async function pendingLoanPayments(req: Request) {
  const auth = authOf(req), filters = loanPaymentListSchema.parse(req.query ?? {});
  return repository.withTenant(auth.tenantId, async client => {
    const values: unknown[] = [auth.tenantId];
    let where = `r.tenant_id=$1 AND r.status='PENDING' AND r.expires_at > CURRENT_TIMESTAMP`;
    if (assignedPortfolioOnly(req)) { values.push(auth.userId); where += ` AND ${ACCOUNT_IN_PORTFOLIO_SQL('a', `$${values.length}`)}`; }
    const total = await client.query<{ total: number }>(`SELECT count(*)::int AS total ${requestJoins} WHERE ${where}`, values);
    const rows = await client.query(`SELECT ${requestColumns} ${requestJoins} WHERE ${where}
        ORDER BY r.requested_at, r.id LIMIT $${values.length + 1} OFFSET $${values.length + 2}`, [...values, filters.pageSize, (filters.page - 1) * filters.pageSize]);
    return { items: rows.rows.map(row => present(row, auth)), total: total.rows[0]!.total, page: filters.page, pageSize: filters.pageSize };
  });
}

export async function loanPaymentDetail(req: Request) {
  const auth = authOf(req), id = String(req.params.loanPaymentId);
  return repository.withTenant(auth.tenantId, async client => {
    const detail = await requestById(client, auth, id);
    const events = await client.query(`SELECT e.previous_status AS "previousStatus", e.status, e.actor_id AS "actorId",
        u.name AS "actorName", e.reason, e.recorded_at AS "recordedAt"
      FROM customer_account_loan_payment_events e LEFT JOIN users u ON u.id=e.actor_id
      WHERE e.tenant_id=$1 AND e.loan_payment_id=$2 ORDER BY e.recorded_at, e.id`, [auth.tenantId, id]);
    return { ...detail, events: events.rows };
  });
}

/** Reimpresión: devuelve el snapshot original sin recalcular nada y la deja auditada. */
export async function loanPaymentVoucher(req: Request) {
  const auth = authOf(req), id = String(req.params.loanPaymentId);
  const documentType = req.path.endsWith('/reversal-voucher') ? 'ACCOUNT_LOAN_PAYMENT_REVERSAL' : 'ACCOUNT_LOAN_PAYMENT';
  return repository.withTenant(auth.tenantId, async client => {
    const detail = await requestById(client, auth, id) as Record<string, unknown>;
    const voucher = await client.query<{ id: string; voucherNumber: string; snapshot: unknown; snapshotSha256: string; issuedAt: string }>(
      `SELECT id, voucher_number AS "voucherNumber", snapshot, snapshot_sha256 AS "snapshotSha256", issued_at AS "issuedAt"
         FROM customer_account_loan_payment_vouchers WHERE tenant_id=$1 AND loan_payment_id=$2 AND document_type=$3`,
      [auth.tenantId, id, documentType]);
    const row = voucher.rows[0];
    if (!row) fail(404, 'ACCOUNT_VOUCHER_NOT_FOUND', 'Comprobante no encontrado.');
    await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_VOUCHER_REPRINTED', 'customer-account-voucher', row.id,
      { loanPaymentId: id, voucherNumber: row.voucherNumber, accountId: detail.accountId });
    return row;
  });
}
