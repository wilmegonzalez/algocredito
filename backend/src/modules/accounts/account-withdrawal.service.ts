import { randomUUID } from 'node:crypto';
import { authorizeIfCompany, requestAct, type BusinessAct } from '../business-savings/business-savings-operations.js';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { accountsRepository as repository } from './accounts.repository.js';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { ACCOUNT_IN_PORTFOLIO_SQL } from './account-portfolio-scope.js';
import { assignedPortfolioOnly, authOf } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { allocateCommercialNumber } from '../numbering/numbering.engine.js';
import { deliverAccountWithdrawal } from '../cash/cash-account-withdrawal.service.js';
import * as denominationRepository from '../cash/cash-denomination.repository.js';
import * as accountingRepository from '../accounting/accounting.repository.js';
import { recordExplicitAccountingEvent } from '../accounting/accounting-ledger.service.js';
import { assertCommercialAccess, accountReturnAllowed, fail, resolveCommercialAccess } from './account-gates.js';
import { assertDecisionAllowed } from './accounts.service.js';
import { balanceSnapshot, postMovement, releaseReserve, reserveFunds } from './account-ledger.service.js';
import {
  executionFingerprint, withdrawalCreateSchema, withdrawalDecisionSchema, withdrawalExecuteSchema,
  withdrawalFingerprint, withdrawalListSchema, withdrawalRejectSchema, type WithdrawalCreate, type WithdrawalExecute
} from './account-withdrawal.rules.js';
import { clientDisplayName } from '../../shared/client-display-name.js';

/**
 * Retiros en efectivo de cuentas de clientes (164).
 *
 * Un retiro entregado confirma, en una sola transacción y un solo PoolClient:
 * la salida física en Caja (jornada del cajero, billetes con existencias, EG
 * global), el hecho contable y su asiento por roles (débito pasivo de depósitos
 * de clientes, crédito caja del cajero; nunca gasto ni UNMAPPED), el débito
 * CASH_WITHDRAWAL del subledger, el retiro que los une, su comprobante MOV y la
 * auditoría. Cualquier fallo revierte todo; la base lo comprueba al COMMIT.
 *
 * Si el importe alcanza el umbral de doble control del producto, primero hay
 * una solicitud: se reservan los fondos (reserva operativa 162), otra persona
 * la aprueba y después el cajero entrega el efectivo consumiendo la reserva
 * exactamente una vez. Mientras está pendiente no hay efectivo, EG, asiento ni
 * débito. Quien aprueba no solicitó ni entrega el efectivo; sin excepción OWNER.
 *
 * El saldo nunca viene del navegador: la base decide fondos bajo el bloqueo de
 * la cuenta. Orden de bloqueos: retiro → jornada de caja → período contable →
 * cuenta → reserva.
 */

export interface WithdrawalAccount {
  id: string; account_number: string; status: string; restriction: string; currency: string;
  branch_id: string; branch_name: string; regulatory_class: string; product_name: string;
  dual_control_threshold: string | null; max_withdrawal_per_operation: string | null;
  max_withdrawal_per_day: string | null; holder_client_id: string | null;
}

export interface WithdrawalRow {
  id: string; account_id: string; client_id: string; status: string; amount: string; currency: string;
  requires_approval: boolean; hold_id: string | null; expires_at: string | null; requested_by: string;
  decided_by: string | null; decided_at: string | null; version: number; description: string | null;
  execution_key: string | null; execution_fingerprint: string | null; request_fingerprint: string;
  expired: boolean;
}

/** Texto decimal exacto (con signo opcional) a centavos, sin pasar por Number. */
function minor(text: string) {
  const negative = text.startsWith('-');
  const [whole, fraction = ''] = (negative ? text.slice(1) : text).split('.');
  const value = BigInt(whole || '0') * 100n + BigInt(fraction.padEnd(2, '0').slice(0, 2));
  return negative ? -value : value;
}
function moneyText(value: bigint) {
  const negative = value < 0n, abs = negative ? -value : value;
  return `${negative ? '-' : ''}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`;
}

export async function readAccount(client: PoolClient, tenantId: string, accountId: string): Promise<WithdrawalAccount> {
  const result = await client.query<WithdrawalAccount>(`SELECT a.id, a.account_number, a.status, a.restriction, a.currency,
        a.branch_id, b.name AS branch_name, t.regulatory_class, v.name AS product_name,
        v.dual_control_threshold::text AS dual_control_threshold,
        v.max_withdrawal_per_operation::text AS max_withdrawal_per_operation,
        v.max_withdrawal_per_day::text AS max_withdrawal_per_day, holder.client_id AS holder_client_id
      FROM customer_accounts a
      JOIN account_product_types t ON t.code=a.product_type
      JOIN account_product_versions v ON v.tenant_id=a.tenant_id AND v.id=a.product_version_id
      JOIN branches b ON b.tenant_id=a.tenant_id AND b.id=a.branch_id
      LEFT JOIN customer_account_parties holder ON holder.tenant_id=a.tenant_id AND holder.account_id=a.id
        AND holder.role='PRIMARY_HOLDER' AND holder.valid_until IS NULL
     WHERE a.tenant_id=$1 AND a.id=$2`, [tenantId, accountId]);
  const row = result.rows[0];
  if (!row) fail(404, 'ACCOUNT_NOT_FOUND', 'Cuenta no encontrada.');
  return row;
}

/** Las reglas que valen al solicitar y al entregar; la base las vuelve a exigir. */
export async function assertWithdrawable(client: PoolClient, tenantId: string, account: WithdrawalAccount, holderClientId: string, amount: string) {
  if (account.status !== 'ACTIVE') fail(409, 'ACCOUNT_NOT_OPERABLE', 'La cuenta no admite retiros en su estado actual.');
  if (account.restriction === 'NO_DEBITS' || account.restriction === 'TOTAL') {
    fail(409, 'ACCOUNT_RESTRICTED', 'La restricción vigente de la cuenta no permite retiros.');
  }
  // Solo el titular vigente identificado retira en 2C; representantes y terceros, después.
  if (!account.holder_client_id || account.holder_client_id !== holderClientId) {
    fail(422, 'ACCOUNT_WITHDRAWAL_NOT_HOLDER', 'Solo el titular vigente de la cuenta puede retirar en esta fase.');
  }
  const holder = await client.query<{ approval_status: string; is_archived: boolean; is_anonymized: boolean; document_number: string | null }>(
    'SELECT approval_status::text, is_archived, is_anonymized, document_number FROM clients WHERE tenant_id=$1 AND id=$2',
    [tenantId, holderClientId]);
  const row = holder.rows[0];
  if (!row || row.approval_status !== 'APPROVED' || row.is_archived || row.is_anonymized || !row.document_number) {
    fail(422, 'ACCOUNT_WITHDRAWAL_HOLDER_NOT_IDENTIFIED', 'El titular debe ser un cliente aprobado, vigente y con documento de identidad.');
  }
  // Devoluciones históricas legítimas; prohibición explícita, saldo y Caja siguen vigentes.
  if (!await accountReturnAllowed(client, tenantId, account.id, account.regulatory_class)) {
    fail(409, 'ACCOUNT_AUTHORIZATION_REQUIRED',
      'No se puede confirmar la habilitación para esta devolución. Solicita una revisión administrativa.');
  }
  if (account.max_withdrawal_per_operation !== null && minor(amount) > minor(account.max_withdrawal_per_operation)) {
    fail(422, 'ACCOUNT_WITHDRAWAL_LIMIT_EXCEEDED', 'El importe supera el máximo por retiro del producto.');
  }
}

export function requiresApproval(account: WithdrawalAccount, amount: string) {
  return account.dual_control_threshold !== null && minor(amount) >= minor(account.dual_control_threshold);
}

/** Lo retirado hoy (día local de la empresa) y lo comprometido en solicitudes vigentes. */
async function dailyUsage(client: PoolClient, tenantId: string, accountId: string) {
  const result = await client.query<{ executed: string; committed: string; today: string }>(
    `SELECT coalesce(sum(w.amount) FILTER (WHERE w.status='EXECUTED' AND w.operational_date = d.today), 0)::numeric(20,2)::text AS executed,
            coalesce(sum(w.amount) FILTER (WHERE w.status IN ('PENDING_APPROVAL','APPROVED')
              AND w.expires_at > CURRENT_TIMESTAMP), 0)::numeric(20,2)::text AS committed, d.today::text AS today
       FROM (SELECT (CURRENT_TIMESTAMP AT TIME ZONE o.timezone)::date AS today FROM financial_organizations_177 o WHERE o.id=$1) d
       LEFT JOIN customer_account_withdrawals w ON w.tenant_id=$1 AND w.account_id=$2
      GROUP BY d.today`, [tenantId, accountId]);
  return result.rows[0] ?? { executed: '0.00', committed: '0.00', today: '' };
}

async function assertDailyLimit(client: PoolClient, tenantId: string, account: WithdrawalAccount, amount: string, includeCommitted: boolean) {
  if (account.max_withdrawal_per_day === null) return;
  const usage = await dailyUsage(client, tenantId, account.id);
  const used = minor(usage.executed) + (includeCommitted ? minor(usage.committed) : 0n);
  if (used + minor(amount) > minor(account.max_withdrawal_per_day)) {
    fail(422, 'ACCOUNT_WITHDRAWAL_DAILY_LIMIT_EXCEEDED', 'El retiro supera el máximo diario de retiros del producto.');
  }
}

/** Los fondos disponibles los calcula el subledger; aquí solo se adelanta el mensaje. */
async function assertAvailable(client: PoolClient, tenantId: string, accountId: string, amount: string) {
  const balance = await balanceSnapshot(client, tenantId, accountId);
  if (balance.availableBalance === null || minor(balance.availableBalance) < minor(amount)) {
    fail(422, 'ACCOUNT_INSUFFICIENT_FUNDS', 'La cuenta no tiene fondos disponibles suficientes.');
  }
}

async function roleAccount(client: PoolClient, tenantId: string, branchId: string, currency: string,
  role: 'CASHIER_CASH_CONTROL' | 'CUSTOMER_DEPOSITS_LIABILITY') {
  const resolved = await accountingRepository.resolveRole(client, { tenantId, branchId, role, currency });
  if (!resolved) {
    fail(409, 'ACCOUNT_WITHDRAWAL_ACCOUNTING_NOT_CONFIGURED', role === 'CASHIER_CASH_CONTROL'
      ? 'Contabilidad no tiene configurada la cuenta de caja de gavetas para esta sucursal y moneda.'
      : 'Contabilidad no tiene configurada la cuenta de pasivo de depósitos de clientes para esta sucursal y moneda.');
  }
  return resolved;
}

/** Vencimiento de solicitudes y sus reservas; se confirma en su propia transacción. */
export async function expireDue(tenantId: string) {
  await repository.withTenant(tenantId, client =>
    client.query('SELECT customer_account_withdrawals_expire_164($1)', [tenantId]));
}

const withdrawalColumns = `w.id, w.account_id AS "accountId", a.account_number AS "accountNumber", a.currency AS "accountCurrency",
  w.client_id AS "holderClientId", c.first_name AS "holderFirstName", c.last_name AS "holderLastName",
  w.status, CASE WHEN w.status IN ('PENDING_APPROVAL','APPROVED') AND w.expires_at <= CURRENT_TIMESTAMP THEN 'EXPIRED'
    ELSE w.status END AS "effectiveStatus",
  w.requires_approval AS "requiresApproval", w.approval_threshold::text AS "approvalThreshold",
  w.currency, w.amount::text AS amount, w.hold_id AS "holdId", w.expires_at AS "expiresAt", w.description,
  w.requested_by AS "requestedBy", ru.name AS "requestedByName", w.requested_at AS "requestedAt",
  w.decided_by AS "decidedBy", du.name AS "decidedByName", w.decided_at AS "decidedAt", w.decision_reason AS "decisionReason",
  w.closed_by AS "closedBy", cu.name AS "closedByName", w.closed_at AS "closedAt", w.close_reason AS "closeReason",
  w.executed_by AS "executedBy", eu.name AS "executedByName", w.executed_at AS "executedAt",
  w.cash_branch_id AS "cashBranchId", b.name AS "cashBranchName", w.operational_date::text AS "operationalDate",
  w.cash_session_id AS "cashSessionId", w.cash_register_id AS "cashRegisterId", w.cash_movement_id AS "cashMovementId",
  w.cash_sequence_code AS "cashOperationCode", w.accounting_event_id AS "accountingEventId",
  w.journal_entry_id AS "journalEntryId", e.entry_number::text AS "journalEntryNumber",
  w.account_movement_id AS "accountMovementId", w.version, v.voucher_number AS "voucherNumber", v.id AS "voucherId"`;
const withdrawalJoins = `FROM customer_account_withdrawals w
  JOIN customer_accounts a ON a.tenant_id=w.tenant_id AND a.id=w.account_id
  JOIN clients c ON c.tenant_id=w.tenant_id AND c.id=w.client_id
  LEFT JOIN branches b ON b.tenant_id=w.tenant_id AND b.id=w.cash_branch_id
  LEFT JOIN accounting_journal_entries e ON e.tenant_id=w.tenant_id AND e.id=w.journal_entry_id
  LEFT JOIN customer_account_withdrawal_vouchers v ON v.tenant_id=w.tenant_id AND v.withdrawal_id=w.id
  LEFT JOIN users ru ON ru.id=w.requested_by
  LEFT JOIN users du ON du.id=w.decided_by
  LEFT JOIN users cu ON cu.id=w.closed_by
  LEFT JOIN users eu ON eu.id=w.executed_by`;

/** Acciones que la pantalla puede ofrecer; el servidor y la base vuelven a decidir. */
function present(row: Record<string, unknown>, auth: ReturnType<typeof authOf>) {
  const effective = row.effectiveStatus, self = auth.userId;
  return {
    ...row,
    capabilities: {
      canApprove: effective === 'PENDING_APPROVAL' && row.requestedBy !== self && hasPermission(auth, 'accounts.withdrawals.approve'),
      canReject: effective === 'PENDING_APPROVAL' && row.requestedBy !== self && hasPermission(auth, 'accounts.withdrawals.reject'),
      canCancel: (effective === 'PENDING_APPROVAL' || effective === 'APPROVED')
        && (hasPermission(auth, 'accounts.withdrawals.request') || hasPermission(auth, 'accounts.withdrawals.execute')),
      canExecute: effective === 'APPROVED' && row.decidedBy !== self && hasPermission(auth, 'accounts.withdrawals.execute'),
      selfApprovalBlocked: effective === 'PENDING_APPROVAL' && row.requestedBy === self,
      approverExecutionBlocked: effective === 'APPROVED' && row.decidedBy === self
    }
  };
}

async function withdrawalById(client: PoolClient, auth: ReturnType<typeof authOf>, withdrawalId: string) {
  // La cuenta respeta su alcance de sucursal: un retiro ajeno responde 404.
  const result = await client.query(`SELECT ${withdrawalColumns} ${withdrawalJoins} WHERE w.tenant_id=$1 AND w.id=$2`,
    [auth.tenantId, withdrawalId]);
  if (!result.rows[0]) fail(404, 'ACCOUNT_WITHDRAWAL_NOT_FOUND', 'Retiro no encontrado.');
  return present(result.rows[0], auth);
}

export async function lockedWithdrawal(client: PoolClient, tenantId: string, withdrawalId: string): Promise<WithdrawalRow> {
  const result = await client.query<WithdrawalRow>(`SELECT w.id, w.account_id, w.client_id, w.status, w.amount::text AS amount,
      w.currency, w.requires_approval, w.hold_id, w.expires_at, w.requested_by, w.decided_by, w.decided_at, w.version,
      w.description, w.execution_key, w.execution_fingerprint, w.request_fingerprint,
      (w.expires_at IS NOT NULL AND w.expires_at <= CURRENT_TIMESTAMP) AS expired
    FROM customer_account_withdrawals w JOIN customer_accounts a ON a.tenant_id=w.tenant_id AND a.id=w.account_id
    WHERE w.tenant_id=$1 AND w.id=$2 FOR UPDATE OF w`, [tenantId, withdrawalId]);
  const row = result.rows[0];
  if (!row) fail(404, 'ACCOUNT_WITHDRAWAL_NOT_FOUND', 'Retiro no encontrado.');
  return row;
}

async function withdrawalAccountId(tenantId: string, withdrawalId: string) {
  return repository.withTenant(tenantId, async client => {
    const result = await client.query<{ account_id: string }>(`SELECT w.account_id FROM customer_account_withdrawals w
      JOIN customer_accounts a ON a.tenant_id=w.tenant_id AND a.id=w.account_id WHERE w.tenant_id=$1 AND w.id=$2`,
    [tenantId, withdrawalId]);
    if (!result.rows[0]) fail(404, 'ACCOUNT_WITHDRAWAL_NOT_FOUND', 'Retiro no encontrado.');
    return result.rows[0].account_id;
  });
}

/** Lo que el comprobante muestra, copiado una vez y nunca reconstruido. */
async function voucherSnapshot(client: PoolClient, input: {
  tenantId: string; withdrawalId: string; voucherNumber: string; cashOperationCode: string; account: WithdrawalAccount;
  holderClientId: string; amount: string; operationalDate: string; cashRegisterId: string; custodianUserId: string;
  branchId: string; actorId: string; description: string | null; journalEntryId: string; accountMovementId: string;
}) {
  const context = await client.query<{
    company: string | null; tax_id: string | null; tax_id_type: string | null; branch: string | null;
    register_code: string | null; register_name: string | null; cashier_name: string | null; cashier_code: string | null;
    first_name: string; last_name: string; document_type: string | null; document_number: string | null;
    ledger_after: string; entry_number: string; recorded_at: string; requires_approval: boolean;
    requested_by: string | null; requested_at: string | null; approved_by: string | null; approved_at: string | null;
  }>(`SELECT coalesce(o.legal_name, o.name) AS company, o.tax_id, o.tax_id_type,
        (SELECT name FROM branches WHERE tenant_id=$1 AND id=$2) AS branch,
        (SELECT code FROM cash_registers WHERE tenant_id=$1 AND id=$3) AS register_code,
        (SELECT name FROM cash_registers WHERE tenant_id=$1 AND id=$3) AS register_name,
        (SELECT name FROM users WHERE id=$4) AS cashier_name,
        (SELECT cashier_code FROM cashier_identities_132 WHERE tenant_id=$1 AND user_id=$4) AS cashier_code,
        c.first_name, c.last_name, c.document_type::text AS document_type, c.document_number,
        customer_account_ledger_balance_162($1, $6)::text AS ledger_after,
        (SELECT entry_number::text FROM accounting_journal_entries WHERE tenant_id=$1 AND id=$7) AS entry_number,
        to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS recorded_at,
        w.requires_approval, ru.name AS requested_by,
        to_char(w.requested_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS requested_at,
        du.name AS approved_by, to_char(w.decided_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS approved_at
      FROM financial_organizations_177 o JOIN clients c ON c.tenant_id=o.id AND c.id=$5
      JOIN customer_account_withdrawals w ON w.tenant_id=o.id AND w.id=$8
      LEFT JOIN users ru ON ru.id=w.requested_by LEFT JOIN users du ON du.id=w.decided_by
     WHERE o.id=$1`,
  [input.tenantId, input.branchId, input.cashRegisterId, input.custodianUserId, input.holderClientId, input.account.id,
    input.journalEntryId, input.withdrawalId]);
  const row = context.rows[0]!;
  const denominations = await client.query<{ face_value: string; kind: string; quantity: number }>(
    `SELECT c.face_value::text AS face_value, c.kind, d.quantity
       FROM cash_denomination_movements d JOIN currency_denominations c ON c.id=d.denomination_id
      WHERE d.tenant_id=$1 AND d.source_id=$2 AND d.source_type='CUSTOMER_ACCOUNT_WITHDRAWAL'
      ORDER BY c.face_value DESC`, [input.tenantId, input.withdrawalId]);
  const document = row.document_number ? `${'•'.repeat(Math.max(0, row.document_number.length - 4))}${row.document_number.slice(-4)}` : null;
  return {
    documentType: 'ACCOUNT_WITHDRAWAL',
    voucherNumber: input.voucherNumber,
    cashOperationCode: input.cashOperationCode,
    journalEntryNumber: row.entry_number,
    accountMovementId: input.accountMovementId,
    withdrawalId: input.withdrawalId,
    company: { name: row.company, taxIdType: row.tax_id_type, taxId: row.tax_id },
    branch: { name: row.branch },
    register: { code: row.register_code, name: row.register_name },
    cashier: { name: row.cashier_name, code: row.cashier_code },
    account: { number: input.account.account_number, productName: input.account.product_name, currency: input.account.currency },
    holder: { name: clientDisplayName({ firstName: row.first_name, lastName: row.last_name }), documentType: row.document_type, documentMasked: document,
      relationship: 'PRIMARY_HOLDER' },
    amount: input.amount,
    delivered: denominations.rows.map(line => ({ faceValue: line.face_value, kind: line.kind, quantity: line.quantity })),
    approval: row.requires_approval
      ? { required: true, reference: input.withdrawalId, requestedBy: row.requested_by, requestedAt: row.requested_at,
        approvedBy: row.approved_by, approvedAt: row.approved_at }
      : { required: false },
    ledgerBalanceAfter: row.ledger_after,
    operationalDate: input.operationalDate,
    recordedAt: row.recorded_at,
    description: input.description
  };
}

/**
 * Caja, Contabilidad, comprobante y subledger de una entrega. Mismo orden que
 * el depósito: si falta una pieza, la transacción del llamador se revierte.
 */
async function deliver(client: PoolClient, input: {
  tenantId: string; actorId: string; withdrawalId: string; account: WithdrawalAccount; amount: string; holdId: string | null;
  cashSessionId: string | null; deliveredLines: ReadonlyArray<{ denominationId: string; quantity: number }>;
  description: string | null;
}) {
  const { account } = input;
  const cash = await deliverAccountWithdrawal(client, {
    tenantId: input.tenantId, actorId: input.actorId, withdrawalId: input.withdrawalId, accountNumber: account.account_number,
    currency: account.currency, amount: input.amount, cashSessionId: input.cashSessionId, deliveredLines: input.deliveredLines
  });
  // Contabilidad por roles: sin las dos cuentas no hay retiro.
  const liability = await roleAccount(client, input.tenantId, account.branch_id, account.currency, 'CUSTOMER_DEPOSITS_LIABILITY');
  const cashAccount = await roleAccount(client, input.tenantId, cash.branchId, account.currency, 'CASHIER_CASH_CONTROL');
  const accounting = await recordExplicitAccountingEvent(client, {
    tenantId: input.tenantId,
    operationType: 'CUSTOMER_ACCOUNT_WITHDRAWAL',
    sourceType: 'cash_movement',
    sourceId: cash.cashMovementId,
    branchId: cash.branchId,
    currency: account.currency,
    amount: input.amount,
    operationalDate: cash.operationalDate,
    description: `Retiro en efectivo de la cuenta ${account.account_number} (${cash.sequenceCode}).`,
    actorId: input.actorId,
    lines: [
      { accountId: liability.accountId, direction: 'DEBIT', amount: input.amount, branchId: account.branch_id,
        description: `Retiro de cliente, cuenta ${account.account_number}` },
      { accountId: cashAccount.accountId, direction: 'CREDIT', amount: input.amount, branchId: cash.branchId,
        description: 'Efectivo entregado desde caja' }
    ]
  });
  if (!accounting.posted) {
    fail(409, 'ACCOUNT_WITHDRAWAL_ACCOUNTING_NOT_POSTED', 'El retiro no se pudo contabilizar; no se registró.');
  }
  const voucherNumber = await allocateCommercialNumber(client, input.tenantId, 'ACCOUNT_VOUCHER', cash.operationalDate);
  const movement = await postMovement(client, {
    tenantId: input.tenantId, accountId: account.id, movementType: 'CASH_WITHDRAWAL', direction: 'DEBIT', amount: input.amount,
    currency: account.currency, operationalDate: cash.operationalDate, actorId: input.actorId,
    sourceModule: 'accounts', sourceType: 'customer_account_withdrawal', sourceId: input.withdrawalId,
    idempotencyKey: input.withdrawalId,
    documentReferences: [{ kind: 'CASH_OPERATION', reference: cash.sequenceCode }, { kind: 'ACCOUNT_VOUCHER', reference: voucherNumber }],
    description: input.description, correlationId: cash.cashMovementId, accountingEventId: accounting.eventId,
    consumedHoldId: input.holdId
  });
  return { cash, accounting: { eventId: accounting.eventId!, entryId: accounting.entryId! }, voucherNumber, movementId: movement.id };
}

async function issueVoucher(client: PoolClient, input: Parameters<typeof voucherSnapshot>[1]) {
  const snapshot = await voucherSnapshot(client, input);
  await client.query(`INSERT INTO customer_account_withdrawal_vouchers(tenant_id,withdrawal_id,voucher_number,snapshot,
      snapshot_sha256,issued_by) VALUES($1,$2,$3,$4::jsonb,repeat('0',64),$5)`,
  [input.tenantId, input.withdrawalId, input.voucherNumber, JSON.stringify(snapshot), input.actorId]);
}

async function lockedRequestKey(client: PoolClient, tenantId: string, key: string) {
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 164))', [`${tenantId}:withdrawal:${key}`]);
  const existing = await client.query<{ id: string; request_fingerprint: string; account_id: string }>(
    'SELECT id, request_fingerprint, account_id FROM customer_account_withdrawals WHERE tenant_id=$1 AND idempotency_key=$2',
    [tenantId, key]);
  return existing.rows[0];
}

function assertSameRequest(existing: { request_fingerprint: string; account_id: string }, print: string, accountId: string) {
  if (existing.request_fingerprint !== print || existing.account_id !== accountId) {
    fail(409, 'IDEMPOTENCY_CONFLICT', 'Esa clave ya se usó para otro retiro.');
  }
}

/**
 * Solicitar un retiro. Sin umbral alcanzado se entrega en la misma operación
 * (exige además el permiso de entregar y los billetes); con umbral alcanzado
 * se reservan los fondos y queda pendiente de aprobación.
 */
export async function createWithdrawal(req: Request) {
  const auth = authOf(req), data = withdrawalCreateSchema.parse(req.body), accountId = String(req.params.accountId);
  const print = withdrawalFingerprint(accountId, auth.userId, data);
  // Replay antes que la comprobación de decisión: el mismo retiro repetido responde igual.
  const replay = await repository.withTenant(auth.tenantId, async client => {
    const existing = await lockedRequestKey(client, auth.tenantId, data.idempotencyKey);
    if (!existing) return null;
    assertSameRequest(existing, print, accountId);
    return existing.id;
  });
  if (replay) {
    return { replayed: true, ...await repository.withTenant(auth.tenantId, client => withdrawalById(client, auth, replay)) };
  }
  await assertDecisionAllowed(req, accountId, 'WITHDRAWAL');
  const id = await repository.withTenant(auth.tenantId, async client => {
    const existing = await lockedRequestKey(client, auth.tenantId, data.idempotencyKey);
    if (existing) { assertSameRequest(existing, print, accountId); return existing.id; }
    await assertCommercialAccess(client, auth.tenantId, 'RETURN');
    const account = await readAccount(client, auth.tenantId, accountId);
    await assertWithdrawable(client, auth.tenantId, account, data.holderClientId, data.amount);
    const withdrawalId = randomUUID();
    if (requiresApproval(account, data.amount)) {
      return requestApproval(client, auth, account, data, withdrawalId, print);
    }
    await withdrawDirect(client, auth, account, data, withdrawalId, print);
    return withdrawalId;
  });
  return { replayed: false, ...await repository.withTenant(auth.tenantId, client => withdrawalById(client, auth, id)) };
}

/**
 * Retiro directo bajo el umbral: entrega, registro, comprobante y auditoría en la
 * transacción del llamador. También lo usa el cierre en un paso (187).
 */
export async function withdrawDirect(client: PoolClient, auth: ReturnType<typeof authOf>, account: WithdrawalAccount,
  data: WithdrawalCreate, withdrawalId: string, print: string, act: BusinessAct = 'ACCOUNT_WITHDRAW') {
  const accountId = account.id;
  if (!hasPermission(auth, 'accounts.withdrawals.execute')) {
    fail(403, 'ACCOUNT_WITHDRAWAL_EXECUTE_FORBIDDEN', 'Entregar efectivo de un retiro requiere el permiso de entrega en caja.');
  }
  await assertDailyLimit(client, auth.tenantId, account, data.amount, false);
  await assertAvailable(client, auth.tenantId, accountId, data.amount);
  // K5-B: una empresa titular retira con la instrucción de sus firmantes, revalidada aquí por la base.
  await authorizeIfCompany(client, { tenantId: auth.tenantId, actorId: auth.userId, accountId, act, stage: 'EXECUTION',
    operationRef: `withdrawal:${withdrawalId}`, operationFingerprint: print, amount: data.amount, currency: account.currency, instruction: data.businessInstruction });
  const pieces = await deliver(client, {
    tenantId: auth.tenantId, actorId: auth.userId, withdrawalId, account, amount: data.amount, holdId: null,
    cashSessionId: data.cashSessionId, deliveredLines: data.deliveredLines, description: data.description
  });
  await client.query(`INSERT INTO customer_account_withdrawals(id,tenant_id,account_id,client_id,account_branch_id,currency,
      amount,requires_approval,approval_threshold,status,description,requested_by,executed_by,cash_branch_id,operational_date,
      cash_session_id,cash_register_id,custodian_user_id,cash_movement_id,cash_sequence_code,accounting_event_id,
      journal_entry_id,account_movement_id,idempotency_key,request_fingerprint,execution_key,execution_fingerprint)
    VALUES($1,$2,$3,$4,$5,$6,$7::numeric,false,NULL,'EXECUTED',$8,$9,$9,$10,$11::date,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$20,$21)`,
  [withdrawalId, auth.tenantId, accountId, data.holderClientId, account.branch_id, account.currency, data.amount,
    data.description, auth.userId, pieces.cash.branchId, pieces.cash.operationalDate, pieces.cash.cashSessionId,
    pieces.cash.cashRegisterId, pieces.cash.custodianUserId, pieces.cash.cashMovementId, pieces.cash.sequenceCode,
    pieces.accounting.eventId, pieces.accounting.entryId, pieces.movementId, data.idempotencyKey, print]);
  await issueVoucher(client, {
    tenantId: auth.tenantId, withdrawalId, voucherNumber: pieces.voucherNumber, cashOperationCode: pieces.cash.sequenceCode,
    account, holderClientId: data.holderClientId, amount: data.amount, operationalDate: pieces.cash.operationalDate,
    cashRegisterId: pieces.cash.cashRegisterId, custodianUserId: pieces.cash.custodianUserId, branchId: pieces.cash.branchId,
    actorId: auth.userId, description: data.description, journalEntryId: pieces.accounting.entryId,
    accountMovementId: pieces.movementId
  });
  await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_WITHDRAWAL_EXECUTED', 'customer-account', accountId, {
    withdrawalId, amount: data.amount, currency: account.currency, requiresApproval: false,
    cashOperationCode: pieces.cash.sequenceCode, voucherNumber: pieces.voucherNumber, cashMovementId: pieces.cash.cashMovementId,
    accountingEventId: pieces.accounting.eventId, journalEntryId: pieces.accounting.entryId,
    accountMovementId: pieces.movementId, cashSessionId: pieces.cash.cashSessionId
  });
}

export async function requestApproval(client: PoolClient, auth: ReturnType<typeof authOf>, account: WithdrawalAccount, data: WithdrawalCreate,
  withdrawalId: string, print: string, act: BusinessAct = 'ACCOUNT_WITHDRAW') {
  if (data.deliveredLines.length || data.cashSessionId) {
    fail(409, 'ACCOUNT_WITHDRAWAL_APPROVAL_REQUIRED',
      'El importe alcanza el umbral de doble control del producto: primero se aprueba y después se entrega el efectivo.');
  }
  await assertDailyLimit(client, auth.tenantId, account, data.amount, true);
  // La aprobación vale para el día operativo de la empresa, como máximo 8 horas.
  const expiry = await client.query<{ expires_at: string }>(`SELECT to_char(least(CURRENT_TIMESTAMP + interval '8 hours',
        ((CURRENT_TIMESTAMP AT TIME ZONE o.timezone)::date + 1)::timestamp AT TIME ZONE o.timezone) AT TIME ZONE 'UTC',
        'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS expires_at FROM financial_organizations_177 o WHERE o.id=$1`, [auth.tenantId]);
  const expiresAt = expiry.rows[0]!.expires_at;
  const hold = await reserveFunds(client, {
    tenantId: auth.tenantId, accountId: account.id, amount: data.amount, currency: account.currency, actorId: auth.userId,
    reason: `Reserva del retiro solicitado de la cuenta ${account.account_number}.`,
    sourceModule: 'accounts', sourceType: 'customer_account_withdrawal', sourceId: withdrawalId, expiresAt,
    idempotencyKey: withdrawalId
  });
  await client.query(`INSERT INTO customer_account_withdrawals(id,tenant_id,account_id,client_id,account_branch_id,currency,
      amount,requires_approval,approval_threshold,status,hold_id,expires_at,description,requested_by,idempotency_key,
      request_fingerprint)
    VALUES($1,$2,$3,$4,$5,$6,$7::numeric,true,$8::numeric,'PENDING_APPROVAL',$9,$10::timestamptz,$11,$12,$13,$14)`,
  [withdrawalId, auth.tenantId, account.id, data.holderClientId, account.branch_id, account.currency, data.amount,
    account.dual_control_threshold, hold.id, expiresAt, data.description, auth.userId, data.idempotencyKey, print]);
  await authorizeIfCompany(client, { tenantId: auth.tenantId, actorId: auth.userId, accountId: account.id, act, stage: 'REQUEST',
    operationRef: `withdrawal:${withdrawalId}`, operationFingerprint: print, amount: data.amount, currency: account.currency, instruction: data.businessInstruction });
  await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_WITHDRAWAL_REQUESTED', 'customer-account', account.id, {
    withdrawalId, amount: data.amount, currency: account.currency, holdId: hold.id, expiresAt,
    approvalThreshold: account.dual_control_threshold
  });
  return withdrawalId;
}

function assertVersion(row: WithdrawalRow, version: number) {
  if (row.version !== version) fail(409, 'ACCOUNT_WITHDRAWAL_VERSION_CONFLICT', 'El retiro cambió mientras lo revisabas.');
}
export function assertPending(row: WithdrawalRow, allowed: string[]) {
  if (row.status === 'EXPIRED' || (row.expired && ['PENDING_APPROVAL', 'APPROVED'].includes(row.status))) {
    fail(409, 'ACCOUNT_WITHDRAWAL_EXPIRED', 'La solicitud de retiro venció.');
  }
  if (!allowed.includes(row.status)) fail(409, 'ACCOUNT_WITHDRAWAL_TRANSITION_INVALID', 'El retiro no admite ese cambio de estado.');
}

/** Aprobar: otra persona distinta de quien solicitó, con declaración vigente y sin conflicto. */
export async function approveWithdrawal(req: Request) {
  const auth = authOf(req), data = withdrawalDecisionSchema.parse(req.body), withdrawalId = String(req.params.withdrawalId);
  await expireDue(auth.tenantId);
  const accountId = await withdrawalAccountId(auth.tenantId, withdrawalId);
  await assertDecisionAllowed(req, accountId, 'WITHDRAWAL_APPROVAL');
  await repository.withTenant(auth.tenantId, async client => {
    await assertCommercialAccess(client, auth.tenantId, 'RETURN');
    const row = await lockedWithdrawal(client, auth.tenantId, withdrawalId);
    assertPending(row, ['PENDING_APPROVAL']);
    assertVersion(row, data.version);
    if (row.requested_by === auth.userId) {
      fail(403, 'ACCOUNT_WITHDRAWAL_SELF_APPROVAL', 'Quien solicita un retiro no puede aprobarlo: corresponde a otra persona.');
    }
    const account = await readAccount(client, auth.tenantId, row.account_id);
    await assertWithdrawable(client, auth.tenantId, account, row.client_id, row.amount);
    await client.query(`UPDATE customer_account_withdrawals SET status='APPROVED', decided_by=$3, decided_at=CURRENT_TIMESTAMP,
        decision_reason=$4, version=version+1 WHERE tenant_id=$1 AND id=$2`, [auth.tenantId, withdrawalId, auth.userId, data.reason]);
    await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_WITHDRAWAL_APPROVED', 'customer-account', row.account_id,
      { withdrawalId, amount: row.amount, currency: row.currency, holdId: row.hold_id, reason: data.reason });
  });
  return repository.withTenant(auth.tenantId, client => withdrawalById(client, auth, withdrawalId));
}

/** Rechazar: libera la reserva con evidencia; quien solicitó cancela, no rechaza. */
export async function rejectWithdrawal(req: Request) {
  const auth = authOf(req), data = withdrawalRejectSchema.parse(req.body), withdrawalId = String(req.params.withdrawalId);
  await expireDue(auth.tenantId);
  const accountId = await withdrawalAccountId(auth.tenantId, withdrawalId);
  await assertDecisionAllowed(req, accountId, 'WITHDRAWAL_REJECTION');
  await repository.withTenant(auth.tenantId, async client => {
    await assertCommercialAccess(client, auth.tenantId, 'RETURN');
    const row = await lockedWithdrawal(client, auth.tenantId, withdrawalId);
    assertPending(row, ['PENDING_APPROVAL']);
    assertVersion(row, data.version);
    if (row.requested_by === auth.userId) {
      fail(403, 'ACCOUNT_WITHDRAWAL_SELF_APPROVAL', 'Quien solicita un retiro no puede rechazarlo: puede cancelarlo.');
    }
    await releaseReserve(client, { tenantId: auth.tenantId, holdId: row.hold_id!, actorId: auth.userId,
      reason: `Retiro rechazado: ${data.reason}` });
    await client.query(`UPDATE customer_account_withdrawals SET status='REJECTED', decided_by=$3, decided_at=CURRENT_TIMESTAMP,
        decision_reason=$4, version=version+1 WHERE tenant_id=$1 AND id=$2`, [auth.tenantId, withdrawalId, auth.userId, data.reason]);
    await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_WITHDRAWAL_REJECTED', 'customer-account', row.account_id,
      { withdrawalId, amount: row.amount, currency: row.currency, holdId: row.hold_id, reason: data.reason });
  });
  return repository.withTenant(auth.tenantId, client => withdrawalById(client, auth, withdrawalId));
}

/** Cancelar una solicitud pendiente o aprobada que no se entregará; libera la reserva. */
export async function cancelWithdrawal(req: Request) {
  const auth = authOf(req), data = withdrawalRejectSchema.parse(req.body), withdrawalId = String(req.params.withdrawalId);
  await expireDue(auth.tenantId);
  const accountId = await withdrawalAccountId(auth.tenantId, withdrawalId);
  await assertDecisionAllowed(req, accountId, 'WITHDRAWAL_CANCELLATION');
  await repository.withTenant(auth.tenantId, async client => {
    await assertCommercialAccess(client, auth.tenantId, 'RELEASE');
    const row = await lockedWithdrawal(client, auth.tenantId, withdrawalId);
    assertPending(row, ['PENDING_APPROVAL', 'APPROVED']);
    assertVersion(row, data.version);
    await releaseReserve(client, { tenantId: auth.tenantId, holdId: row.hold_id!, actorId: auth.userId,
      reason: `Retiro cancelado: ${data.reason}` });
    await client.query(`UPDATE customer_account_withdrawals SET status='CANCELLED', closed_by=$3, close_reason=$4,
        version=version+1 WHERE tenant_id=$1 AND id=$2`, [auth.tenantId, withdrawalId, auth.userId, data.reason]);
    await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_WITHDRAWAL_CANCELLED', 'customer-account', row.account_id,
      { withdrawalId, amount: row.amount, currency: row.currency, holdId: row.hold_id, reason: data.reason });
  });
  return repository.withTenant(auth.tenantId, client => withdrawalById(client, auth, withdrawalId));
}

/**
 * Entregar el efectivo de una solicitud aprobada. Se vuelven a comprobar
 * cuenta, titular, restricciones, jornada, caja, billetes, autorización,
 * vigencia, conflicto y reserva; la reserva se consume exactamente una vez.
 * Quien aprobó no entrega.
 */
export async function executeWithdrawal(req: Request) {
  const auth = authOf(req), data = withdrawalExecuteSchema.parse(req.body), withdrawalId = String(req.params.withdrawalId);
  const print = executionFingerprint(withdrawalId, auth.userId, data);
  const executionKeyOwner = async (client: PoolClient) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 164))', [`${auth.tenantId}:withdrawal-exec:${data.idempotencyKey}`]);
    const result = await client.query<{ id: string; execution_fingerprint: string }>(
      'SELECT id, execution_fingerprint FROM customer_account_withdrawals WHERE tenant_id=$1 AND execution_key=$2',
      [auth.tenantId, data.idempotencyKey]);
    const row = result.rows[0];
    if (row && (row.id !== withdrawalId || row.execution_fingerprint !== print)) {
      fail(409, 'IDEMPOTENCY_CONFLICT', 'Esa clave ya se usó para otra entrega.');
    }
    return row?.id ?? null;
  };
  // Un reintento tras un timeout devuelve la misma entrega.
  if (await repository.withTenant(auth.tenantId, executionKeyOwner)) {
    return { replayed: true, ...await repository.withTenant(auth.tenantId, client => withdrawalById(client, auth, withdrawalId)) };
  }
  await expireDue(auth.tenantId);
  const accountId = await withdrawalAccountId(auth.tenantId, withdrawalId);
  await assertDecisionAllowed(req, accountId, 'WITHDRAWAL_EXECUTION');
  const replayed = await repository.withTenant(auth.tenantId, async client => {
    if (await executionKeyOwner(client)) return true;
    await assertCommercialAccess(client, auth.tenantId, 'RETURN');
    const row = await lockedWithdrawal(client, auth.tenantId, withdrawalId);
    assertPending(row, ['APPROVED']);
    assertVersion(row, data.version);
    if (row.decided_by === auth.userId) {
      fail(403, 'ACCOUNT_WITHDRAWAL_APPROVER_CANNOT_EXECUTE', 'Quien aprobó el retiro no puede entregar el efectivo: corresponde a otra persona.');
    }
    await deliverApproved(client, auth, row, data, print);
    return false;
  });
  return { replayed, ...await repository.withTenant(auth.tenantId, client => withdrawalById(client, auth, withdrawalId)) };
}

/**
 * Entrega de una solicitud aprobada (ya bloqueada y comprobada por el llamador) en su
 * transacción. También la usa el cierre en un paso (187).
 */
export async function deliverApproved(client: PoolClient, auth: ReturnType<typeof authOf>, row: WithdrawalRow,
  data: WithdrawalExecute, print: string) {
  const withdrawalId = row.id;
  const account = await readAccount(client, auth.tenantId, row.account_id);
  await assertWithdrawable(client, auth.tenantId, account, row.client_id, row.amount);
  await assertDailyLimit(client, auth.tenantId, account, row.amount, false);
  // K5-B: la entrega revalida, con bloqueo, los firmantes de la solicitud aprobada.
  const ref = `withdrawal:${withdrawalId}`;
  await authorizeIfCompany(client, { tenantId: auth.tenantId, actorId: auth.userId, accountId: row.account_id,
    act: await requestAct(client, auth.tenantId, ref, 'ACCOUNT_WITHDRAW'), stage: 'EXECUTION', operationRef: ref,
    operationFingerprint: row.request_fingerprint, amount: row.amount, currency: row.currency });
  const pieces = await deliver(client, {
    tenantId: auth.tenantId, actorId: auth.userId, withdrawalId, account, amount: row.amount, holdId: row.hold_id,
    cashSessionId: data.cashSessionId, deliveredLines: data.deliveredLines, description: row.description
  });
  await client.query(`UPDATE customer_account_withdrawals SET status='EXECUTED', executed_by=$3, cash_branch_id=$4,
      operational_date=$5::date, cash_session_id=$6, cash_register_id=$7, custodian_user_id=$8, cash_movement_id=$9,
      cash_sequence_code=$10, accounting_event_id=$11, journal_entry_id=$12, account_movement_id=$13, execution_key=$14,
      execution_fingerprint=$15, executed_at=CURRENT_TIMESTAMP, version=version+1
    WHERE tenant_id=$1 AND id=$2`,
  [auth.tenantId, withdrawalId, auth.userId, pieces.cash.branchId, pieces.cash.operationalDate, pieces.cash.cashSessionId,
    pieces.cash.cashRegisterId, pieces.cash.custodianUserId, pieces.cash.cashMovementId, pieces.cash.sequenceCode,
    pieces.accounting.eventId, pieces.accounting.entryId, pieces.movementId, data.idempotencyKey, print]);
  await issueVoucher(client, {
    tenantId: auth.tenantId, withdrawalId, voucherNumber: pieces.voucherNumber, cashOperationCode: pieces.cash.sequenceCode,
    account, holderClientId: row.client_id, amount: row.amount, operationalDate: pieces.cash.operationalDate,
    cashRegisterId: pieces.cash.cashRegisterId, custodianUserId: pieces.cash.custodianUserId, branchId: pieces.cash.branchId,
    actorId: auth.userId, description: row.description, journalEntryId: pieces.accounting.entryId,
    accountMovementId: pieces.movementId
  });
  await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_WITHDRAWAL_EXECUTED', 'customer-account', row.account_id, {
    withdrawalId, amount: row.amount, currency: row.currency, requiresApproval: true, holdId: row.hold_id,
    approvedBy: row.decided_by, cashOperationCode: pieces.cash.sequenceCode, voucherNumber: pieces.voucherNumber,
    cashMovementId: pieces.cash.cashMovementId, accountingEventId: pieces.accounting.eventId,
    journalEntryId: pieces.accounting.entryId, accountMovementId: pieces.movementId, cashSessionId: pieces.cash.cashSessionId
  });
}

export async function accountWithdrawals(req: Request) {
  const auth = authOf(req), accountId = String(req.params.accountId), filters = withdrawalListSchema.parse(req.query ?? {});
  return repository.withTenant(auth.tenantId, async client => {
    const visible = await client.query('SELECT 1 FROM customer_accounts WHERE tenant_id=$1 AND id=$2', [auth.tenantId, accountId]);
    if (!visible.rowCount) fail(404, 'ACCOUNT_NOT_FOUND', 'Cuenta no encontrada.');
    const values: unknown[] = [auth.tenantId, accountId];
    let where = 'w.tenant_id=$1 AND w.account_id=$2';
    if (filters.status) { values.push(filters.status); where += ` AND w.status=$${values.length}`; }
    const total = await client.query<{ total: number }>(`SELECT count(*)::int AS total FROM customer_account_withdrawals w WHERE ${where}`, values);
    const rows = await client.query(`SELECT ${withdrawalColumns} ${withdrawalJoins} WHERE ${where}
        ORDER BY w.requested_at DESC, w.id LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
    [...values, filters.pageSize, (filters.page - 1) * filters.pageSize]);
    return { items: rows.rows.map(row => present(row, auth)), total: total.rows[0]!.total, page: filters.page, pageSize: filters.pageSize };
  });
}

/** Bandeja de aprobación: solicitudes vigentes de las cuentas visibles para quien revisa. */
export async function pendingWithdrawals(req: Request) {
  const auth = authOf(req), filters = withdrawalListSchema.parse(req.query ?? {});
  return repository.withTenant(auth.tenantId, async client => {
    const values: unknown[] = [auth.tenantId];
    let where = `w.tenant_id=$1 AND w.status IN ('PENDING_APPROVAL','APPROVED') AND w.expires_at > CURRENT_TIMESTAMP`;
    if (assignedPortfolioOnly(req)) { values.push(auth.userId); where += ` AND ${ACCOUNT_IN_PORTFOLIO_SQL('a', `$${values.length}`)}`; }
    const total = await client.query<{ total: number }>(`SELECT count(*)::int AS total FROM customer_account_withdrawals w
        JOIN customer_accounts a ON a.tenant_id=w.tenant_id AND a.id=w.account_id WHERE ${where}`, values);
    const rows = await client.query(`SELECT ${withdrawalColumns} ${withdrawalJoins} WHERE ${where}
        ORDER BY w.requested_at, w.id LIMIT $${values.length + 1} OFFSET $${values.length + 2}`, [...values, filters.pageSize, (filters.page - 1) * filters.pageSize]);
    return { items: rows.rows.map(row => present(row, auth)), total: total.rows[0]!.total, page: filters.page, pageSize: filters.pageSize };
  });
}

export async function withdrawalDetail(req: Request) {
  const auth = authOf(req);
  return repository.withTenant(auth.tenantId, client => withdrawalById(client, auth, String(req.params.withdrawalId)));
}

/** Reimpresión: devuelve el snapshot original sin recalcular nada y la deja auditada. */
export async function withdrawalVoucher(req: Request) {
  const auth = authOf(req), withdrawalId = String(req.params.withdrawalId);
  return repository.withTenant(auth.tenantId, async client => {
    await withdrawalById(client, auth, withdrawalId);
    const voucher = await client.query<{ id: string; voucherNumber: string; snapshot: unknown; snapshotSha256: string; issuedAt: string }>(
      `SELECT id, voucher_number AS "voucherNumber", snapshot, snapshot_sha256 AS "snapshotSha256", issued_at AS "issuedAt"
         FROM customer_account_withdrawal_vouchers WHERE tenant_id=$1 AND withdrawal_id=$2`, [auth.tenantId, withdrawalId]);
    const row = voucher.rows[0];
    if (!row) fail(404, 'ACCOUNT_VOUCHER_NOT_FOUND', 'Comprobante no encontrado.');
    await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_VOUCHER_REPRINTED', 'customer-account-voucher', row.id,
      { withdrawalId, voucherNumber: row.voucherNumber });
    return row;
  });
}

/**
 * Lo que la pantalla necesita para preparar un retiro: titular, saldos del
 * subledger, política del producto, jornadas propias con sus billetes y si
 * Contabilidad tiene los roles. Solo informa; al registrar todo se valida de nuevo.
 */
export async function withdrawalContext(req: Request) {
  const auth = authOf(req), accountId = String(req.params.accountId);
  return repository.withTenant(auth.tenantId, async client => {
    const account = await readAccount(client, auth.tenantId, accountId);
    const holder = account.holder_client_id ? (await client.query<{ firstName: string; lastName: string }>(
      'SELECT first_name AS "firstName", last_name AS "lastName" FROM clients WHERE tenant_id=$1 AND id=$2',
      [auth.tenantId, account.holder_client_id])).rows[0] ?? null : null;
    const balance = await balanceSnapshot(client, auth.tenantId, accountId);
    const usage = await dailyUsage(client, auth.tenantId, accountId);
    const sessions = await client.query<{ id: string; sessionCode: string; operationalDate: string; branchId: string;
      branchName: string; registerCode: string; registerName: string }>(`SELECT s.id, s.session_code AS "sessionCode",
        s.operational_date::text AS "operationalDate", s.branch_id AS "branchId", b.name AS "branchName",
        r.code AS "registerCode", r.name AS "registerName"
      FROM cash_sessions s JOIN branches b ON b.tenant_id=s.tenant_id AND b.id=s.branch_id
      JOIN cash_registers r ON r.tenant_id=s.tenant_id AND r.id=s.cash_register_id
      WHERE s.tenant_id=$1 AND s.responsible_user_id=$2 AND s.currency=$3 AND s.status IN ('OPEN','REOPENED')
        AND r.status='ACTIVE' AND r.register_type='PHYSICAL' ORDER BY s.opened_at DESC`,
    [auth.tenantId, auth.userId, account.currency]);
    const inventories = [];
    for (const session of sessions.rows) {
      const inventory = await denominationRepository.expectedInventoryBySession(client, auth.tenantId, session.id);
      inventories.push({ ...session, inventory: inventory.map((line: { denominationId: string; faceValue: string; kind: string;
        expectedQuantity: number }) => ({ denominationId: line.denominationId, faceValue: line.faceValue, kind: line.kind,
        available: line.expectedQuantity })) });
    }
    const liability = await accountingRepository.resolveRole(client,
      { tenantId: auth.tenantId, branchId: account.branch_id, role: 'CUSTOMER_DEPOSITS_LIABILITY', currency: account.currency });
    const commercial = await resolveCommercialAccess(client, auth.tenantId, 'RETURN');
    const executed = minor(usage.executed), committed = minor(usage.committed);
    return {
      accountId, accountNumber: account.account_number, currency: account.currency, status: account.status,
      restriction: account.restriction,
      holder: account.holder_client_id ? { clientId: account.holder_client_id, firstName: holder?.firstName ?? null,
        lastName: holder?.lastName ?? null, relationship: 'PRIMARY_HOLDER' } : null,
      balance: { ledgerBalance: balance.ledgerBalance, heldBalance: balance.heldBalance, minimumBalance: balance.minimumBalance,
        availableBalance: balance.availableBalance },
      policy: {
        approvalThreshold: account.dual_control_threshold, maxPerOperation: account.max_withdrawal_per_operation,
        maxPerDay: account.max_withdrawal_per_day, withdrawnToday: moneyText(executed), committedPending: moneyText(committed),
        remainingToday: account.max_withdrawal_per_day === null ? null
          : moneyText(minor(account.max_withdrawal_per_day) - executed - committed)
      },
      sessions: inventories,
      accountingConfigured: Boolean(liability),
      commercialAvailable: commercial.available,
      authorized: await accountReturnAllowed(client, auth.tenantId, account.id, account.regulatory_class),
      canExecute: hasPermission(auth, 'accounts.withdrawals.execute')
    };
  });
}
