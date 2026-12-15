import { createHash, randomUUID } from 'node:crypto';
import { authorizeIfCompany, requestAct, type BusinessAct } from '../business-savings/business-savings-operations.js';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { accountsRepository as repository } from './accounts.repository.js';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { ACCOUNT_IN_PORTFOLIO_SQL } from './account-portfolio-scope.js';
import { assignedPortfolioOnly, authOf } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { allocateCommercialNumber, formatBarrier } from '../numbering/numbering.engine.js';
import * as accountingRepository from '../accounting/accounting.repository.js';
import { recordExplicitAccountingEvent, reverseAccountingEvent } from '../accounting/accounting-ledger.service.js';
import { assertCommercialAccess, classAuthorized, fail, resolveCommercialAccess } from './account-gates.js';
import { assertDecisionAllowed } from './accounts.service.js';
import { balanceSnapshot, postMovement, releaseReserve, reserveFunds } from './account-ledger.service.js';
import {
  destinationLookupSchema, maskAccountNumber, maskName, transferCreateSchema, transferDecisionSchema, transferFingerprint,
  transferListSchema, transferRejectSchema, transferReversalFingerprint, transferReversalListSchema,
  transferReversalRequestSchema, type TransferCreate
} from './account-transfer.rules.js';
import { clientDisplayName } from '../../shared/client-display-name.js';

/**
 * Transferencias internas entre cuentas de clientes (169).
 *
 * Una transferencia ejecutada confirma, en una sola transacción y un solo
 * PoolClient: el hecho contable CUSTOMER_ACCOUNT_TRANSFER con su asiento de
 * pasivo a pasivo (débito en la sucursal de origen, crédito en la de destino),
 * el débito TRANSFER_OUT de la cuenta de origen y el crédito TRANSFER_IN de la
 * de destino (los dos con ese mismo hecho), su comprobante MOV y la auditoría.
 * Sin Caja, CJ, EG ni REC. Cualquier fallo revierte todo; la base comprueba al
 * COMMIT que las piezas existen juntas y coinciden.
 *
 * Si el importe alcanza el umbral de aprobación del producto de origen, la
 * transferencia es primero una solicitud que reserva los fondos; otra persona
 * la aprueba y la aprobación la ejecuta en la misma transacción, consumiendo la
 * reserva una sola vez. Quien solicita no decide (sin excepción OWNER).
 *
 * Orden de bloqueos: solicitud → período contable → ambas cuentas por UUID
 * ascendente → reserva. Así A→B y B→A simultáneas no se bloquean mutuamente.
 */

export interface TransferAccount {
  id: string; account_number: string; status: string; restriction: string; currency: string;
  branch_id: string; branch_name: string; regulatory_class: string; product_name: string;
  transfers_enabled: boolean; max_transfer_per_operation: string | null; max_transfer_per_day: string | null;
  transfer_approval_threshold: string | null; holder_client_id: string | null;
  holder_first_name: string | null; holder_last_name: string | null;
}

interface TransferRow {
  id: string; origin_account_id: string; destination_account_id: string; origin_client_id: string;
  destination_client_id: string; status: string; amount: string; currency: string; concept: string;
  requires_approval: boolean; hold_id: string | null; requested_by: string; decided_by: string | null;
  version: number; request_fingerprint: string; expired: boolean; accounting_event_id: string | null;
  debit_movement_id: string | null; credit_movement_id: string | null;
}

interface ReversalRow {
  id: string; transfer_id: string; origin_account_id: string; destination_account_id: string; status: string;
  amount: string; currency: string; hold_id: string | null; requested_by: string; version: number; reason: string;
  evidence: string; expired: boolean;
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

/** UUID estable derivado de otro: la segunda pieza de un par tiene su propia clave idempotente. */
function derivedUuid(seed: string) {
  const hex = createHash('sha256').update(seed).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export async function readAccount(client: PoolClient, tenantId: string, accountId: string): Promise<TransferAccount> {
  const result = await client.query<TransferAccount>(`SELECT a.id, a.account_number, a.status, a.restriction, a.currency,
        a.branch_id, b.name AS branch_name, t.regulatory_class, v.name AS product_name, v.transfers_enabled,
        v.max_transfer_per_operation::text AS max_transfer_per_operation, v.max_transfer_per_day::text AS max_transfer_per_day,
        v.transfer_approval_threshold::text AS transfer_approval_threshold, holder.client_id AS holder_client_id,
        c.first_name AS holder_first_name, c.last_name AS holder_last_name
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

async function companyToday(client: PoolClient, tenantId: string) {
  const result = await client.query<{ today: string }>(
    'SELECT (CURRENT_TIMESTAMP AT TIME ZONE timezone)::date::text AS today FROM financial_organizations_177 WHERE id=$1', [tenantId]);
  return result.rows[0]!.today;
}

/** Ambas cuentas en orden de UUID ascendente: dos transferencias cruzadas no se interbloquean. */
async function lockAccounts(client: PoolClient, tenantId: string, accountIds: string[]) {
  // 3A-01: coordinate with the existing MOV barrier before taking account locks.
  // No number is consumed; cash/interest already hold its shared barrier before the account.
  await formatBarrier(client, tenantId, 'ACCOUNT_VOUCHER', true);
  await client.query('SELECT id FROM customer_accounts WHERE tenant_id=$1 AND id = ANY($2::uuid[]) ORDER BY id FOR UPDATE',
    [tenantId, [...new Set(accountIds)]]);
}

/** El período contable de hoy, compartido antes de bloquear cuentas (mismo orden que Caja → período → cuenta). */
async function lockOpenPeriod(client: PoolClient, tenantId: string, date: string) {
  const period = await accountingRepository.periodForDate(client, tenantId, date);
  if (!period || !['OPEN', 'REOPENED'].includes(period.status)) {
    fail(409, 'ACCOUNTING_PERIOD_CLOSED', 'El período contable de hoy no admite operaciones: no se puede transferir.');
  }
}

async function holderIdentified(client: PoolClient, tenantId: string, clientId: string) {
  const result = await client.query<{ ok: boolean }>(`SELECT (approval_status='APPROVED' AND NOT is_archived AND NOT is_anonymized
      AND document_number IS NOT NULL) AS ok FROM clients WHERE tenant_id=$1 AND id=$2`, [tenantId, clientId]);
  return result.rows[0]?.ok === true;
}

/**
 * Lo que vale al solicitar y al ejecutar; la base lo vuelve a exigir. El origen
 * debita (su titular dispone de los fondos); el destino recibe.
 */
export async function assertTransferable(client: PoolClient, tenantId: string, origin: TransferAccount, destination: TransferAccount,
  holderClientId: string, amount: string) {
  if (origin.id === destination.id) fail(422, 'ACCOUNT_TRANSFER_SAME_ACCOUNT', 'El origen y el destino deben ser cuentas distintas.');
  if (origin.status !== 'ACTIVE') fail(409, 'ACCOUNT_NOT_OPERABLE', 'La cuenta de origen no admite transferencias en su estado actual.');
  if (destination.status !== 'ACTIVE') fail(409, 'ACCOUNT_TRANSFER_DESTINATION_NOT_OPERABLE', 'La cuenta de destino no admite créditos en su estado actual.');
  if (origin.restriction === 'NO_DEBITS' || origin.restriction === 'TOTAL') {
    fail(409, 'ACCOUNT_RESTRICTED', 'La restricción vigente de la cuenta de origen no permite débitos.');
  }
  if (destination.restriction === 'NO_CREDITS' || destination.restriction === 'TOTAL') {
    fail(409, 'ACCOUNT_TRANSFER_DESTINATION_RESTRICTED', 'La restricción vigente de la cuenta de destino no permite créditos.');
  }
  if (origin.currency !== destination.currency) {
    fail(422, 'ACCOUNT_TRANSFER_CURRENCY_MISMATCH', 'Las dos cuentas deben estar en la misma moneda.');
  }
  // 193: origen y destino pueden estar en sucursales distintas de la empresa. Quien opera debe ver ambas cuentas (la RLS de
  // sucursal ya lo decide: una cuenta fuera de su alcance no existe para él). La sucursal de la transferencia es la de origen.
  //194: titulares distintos reciben bajo las mismas reglas vigentes, también entre sucursales.
  if (!origin.transfers_enabled || !destination.transfers_enabled) {
    fail(409, 'ACCOUNT_TRANSFER_NOT_ENABLED', 'El producto de una de las cuentas no admite transferencias.');
  }
  // Dispone de los fondos el titular vigente identificado del origen.
  if (!origin.holder_client_id || origin.holder_client_id !== holderClientId
      || !await holderIdentified(client, tenantId, holderClientId)) {
    fail(422, 'ACCOUNT_TRANSFER_NOT_HOLDER', 'Solo el titular vigente e identificado de la cuenta de origen dispone de sus fondos.');
  }
  if (!destination.holder_client_id || !await holderIdentified(client, tenantId, destination.holder_client_id)) {
    fail(422, 'ACCOUNT_TRANSFER_HOLDER_INVALID', 'La cuenta de destino debe tener un titular vigente, aprobado e identificado.');
  }
  for (const account of [origin, destination]) {
    if (!await classAuthorized(client, tenantId, account.regulatory_class)) {
      fail(409, 'ACCOUNT_AUTHORIZATION_REQUIRED',
        'La institución tiene bloqueadas las nuevas operaciones de este tipo.');
    }
  }
  if (origin.max_transfer_per_operation !== null && minor(amount) > minor(origin.max_transfer_per_operation)) {
    fail(422, 'ACCOUNT_TRANSFER_LIMIT_EXCEEDED', 'El importe supera el máximo por transferencia del producto.');
  }
}

export function requiresApproval(origin: TransferAccount, amount: string) {
  return origin.transfer_approval_threshold !== null && minor(amount) >= minor(origin.transfer_approval_threshold);
}

/** Lo transferido hoy (día local de la empresa) y lo comprometido en solicitudes vigentes. */
async function dailyUsage(client: PoolClient, tenantId: string, accountId: string) {
  const result = await client.query<{ executed: string; committed: string }>(
    `SELECT coalesce(sum(t.amount) FILTER (WHERE t.status='EXECUTED' AND t.operational_date = d.today), 0)::numeric(20,2)::text AS executed,
            coalesce(sum(t.amount) FILTER (WHERE t.status IN ('PENDING','APPROVED')
              AND t.expires_at > CURRENT_TIMESTAMP), 0)::numeric(20,2)::text AS committed
       FROM (SELECT (CURRENT_TIMESTAMP AT TIME ZONE o.timezone)::date AS today FROM financial_organizations_177 o WHERE o.id=$1) d
       LEFT JOIN customer_account_transfers t ON t.tenant_id=$1 AND t.origin_account_id=$2
      GROUP BY d.today`, [tenantId, accountId]);
  return result.rows[0] ?? { executed: '0.00', committed: '0.00' };
}

async function assertDailyLimit(client: PoolClient, tenantId: string, origin: TransferAccount, amount: string,
  includeCommitted: boolean, ownPending = '0.00') {
  if (origin.max_transfer_per_day === null) return;
  const usage = await dailyUsage(client, tenantId, origin.id);
  const used = minor(usage.executed) + (includeCommitted ? minor(usage.committed) - minor(ownPending) : 0n);
  if (used + minor(amount) > minor(origin.max_transfer_per_day)) {
    fail(422, 'ACCOUNT_TRANSFER_DAILY_LIMIT_EXCEEDED', 'La transferencia supera el máximo diario de transferencias del producto.');
  }
}

/** Disponible del subledger (excluida, si la hay, la reserva propia que se va a consumir). */
async function availableFor(client: PoolClient, tenantId: string, accountId: string, excludedHold: string | null) {
  const result = await client.query<{ available: string }>(`SELECT (customer_account_ledger_balance_162($1,$2)
      - customer_account_held_balance_162($1,$2,$3) - customer_account_minimum_balance_162($1,$2))::numeric(20,2)::text AS available`,
  [tenantId, accountId, excludedHold]);
  return result.rows[0]!.available;
}

async function assertAvailable(client: PoolClient, tenantId: string, accountId: string, amount: string, excludedHold: string | null) {
  if (minor(await availableFor(client, tenantId, accountId, excludedHold)) < minor(amount)) {
    fail(422, 'ACCOUNT_INSUFFICIENT_FUNDS', 'La cuenta de origen no tiene fondos disponibles suficientes.');
  }
}

async function liabilityAccount(client: PoolClient, tenantId: string, branchId: string, currency: string) {
  const resolved = await accountingRepository.resolveRole(client, { tenantId, branchId, role: 'CUSTOMER_DEPOSITS_LIABILITY', currency });
  if (!resolved) {
    fail(409, 'ACCOUNT_TRANSFER_ACCOUNTING_NOT_CONFIGURED',
      'Contabilidad no tiene configurada la cuenta de pasivo de depósitos de clientes para esta sucursal y moneda.');
  }
  return resolved;
}

async function expireDue(tenantId: string) {
  await repository.withTenant(tenantId, client =>
    client.query('SELECT customer_account_transfers_expire_169($1, 100)', [tenantId]));
}

/** Vencimientos de solicitudes y reversos; lo usa también el worker de cuentas. */
export async function expireAccountTransfers(tenantId: string) {
  return repository.withTenant(tenantId, async client =>
    Number((await client.query('SELECT customer_account_transfers_expire_169($1, 100) AS count', [tenantId])).rows[0].count));
}

const transferColumns = `t.id, t.origin_account_id AS "originAccountId", oa.account_number AS "originAccountNumber",
  t.destination_account_id AS "destinationAccountId", da.account_number AS "destinationAccountNumber",
  oc.id AS "originClientId", oc.first_name AS "originHolderFirstName", oc.last_name AS "originHolderLastName",
  dc.id AS "destinationClientId", dc.first_name AS "destinationHolderFirstName",
  dc.last_name AS "destinationHolderLastName", t.branch_id AS "branchId", b.name AS "branchName",
  da.branch_id AS "destinationBranchId", db.name AS "destinationBranchName",
  t.status, CASE WHEN t.status IN ('PENDING','APPROVED') AND t.expires_at <= CURRENT_TIMESTAMP THEN 'EXPIRED'
    ELSE t.status END AS "effectiveStatus",
  t.requires_approval AS "requiresApproval", t.approval_threshold::text AS "approvalThreshold",
  t.currency, t.amount::text AS amount, t.concept, t.hold_id AS "holdId", t.expires_at AS "expiresAt",
  t.requested_by AS "requestedBy", ru.name AS "requestedByName", t.requested_at AS "requestedAt",
  t.decided_by AS "decidedBy", du.name AS "decidedByName", t.decided_at AS "decidedAt", t.decision_reason AS "decisionReason",
  t.closed_by AS "closedBy", cu.name AS "closedByName", t.closed_at AS "closedAt", t.close_reason AS "closeReason",
  t.executed_by AS "executedBy", eu.name AS "executedByName", t.executed_at AS "executedAt",
  t.operational_date::text AS "operationalDate", t.accounting_event_id AS "accountingEventId",
  t.journal_entry_id AS "journalEntryId", e.entry_number::text AS "journalEntryNumber",
  t.debit_movement_id AS "debitMovementId", t.credit_movement_id AS "creditMovementId", t.version,
  v.voucher_number AS "voucherNumber", v.id AS "voucherId",
  r.id AS "reversalId", r.status AS "reversalStatus", rv.voucher_number AS "reversalVoucherNumber"`;
const transferJoins = `FROM customer_account_transfers t
  JOIN customer_accounts oa ON oa.tenant_id=t.tenant_id AND oa.id=t.origin_account_id
  JOIN customer_accounts da ON da.tenant_id=t.tenant_id AND da.id=t.destination_account_id
  LEFT JOIN clients oc ON oc.tenant_id=t.tenant_id AND oc.id=t.origin_client_id
  LEFT JOIN clients dc ON dc.tenant_id=t.tenant_id AND dc.id=t.destination_client_id
  JOIN branches b ON b.tenant_id=t.tenant_id AND b.id=t.branch_id
  JOIN branches db ON db.tenant_id=t.tenant_id AND db.id=da.branch_id
  LEFT JOIN accounting_journal_entries e ON e.tenant_id=t.tenant_id AND e.id=t.journal_entry_id
  LEFT JOIN customer_account_transfer_vouchers v ON v.tenant_id=t.tenant_id AND v.transfer_id=t.id AND v.document_type='ACCOUNT_TRANSFER'
  LEFT JOIN customer_account_transfer_reversals r ON r.tenant_id=t.tenant_id AND r.transfer_id=t.id
    AND r.status IN ('PENDING','APPROVED','EXECUTED','REVIEW_REQUIRED')
  LEFT JOIN customer_account_transfer_vouchers rv ON rv.tenant_id=t.tenant_id AND rv.reversal_id=r.id
  LEFT JOIN users ru ON ru.id=t.requested_by
  LEFT JOIN users du ON du.id=t.decided_by
  LEFT JOIN users cu ON cu.id=t.closed_by
  LEFT JOIN users eu ON eu.id=t.executed_by`;

/** Acciones que la pantalla puede ofrecer; el servidor y la base vuelven a decidir. */
function presentTransfer(row: Record<string, unknown>, auth: ReturnType<typeof authOf>) {
  const effective = row.effectiveStatus, self = auth.userId;
  return {
    ...row,
    capabilities: {
      canApprove: effective === 'PENDING' && row.requestedBy !== self && hasPermission(auth, 'accounts.transfers.approve'),
      canReject: effective === 'PENDING' && row.requestedBy !== self && hasPermission(auth, 'accounts.transfers.approve'),
      canCancel: effective === 'PENDING' && row.requestedBy === self && hasPermission(auth, 'accounts.transfers.create'),
      canRequestReversal: effective === 'EXECUTED' && !row.reversalId && hasPermission(auth, 'accounts.reversals.request'),
      selfApprovalBlocked: effective === 'PENDING' && row.requestedBy === self
    }
  };
}

async function transferById(client: PoolClient, auth: ReturnType<typeof authOf>, transferId: string) {
  // Ambas cuentas respetan el alcance de sucursal. Los datos del titular de
  // la contraparte quedan vacíos cuando RLS impide consultar su expediente.
  const result = await client.query(`SELECT ${transferColumns} ${transferJoins} WHERE t.tenant_id=$1 AND t.id=$2`,
    [auth.tenantId, transferId]);
  if (!result.rows[0]) fail(404, 'ACCOUNT_TRANSFER_NOT_FOUND', 'Transferencia no encontrada.');
  return presentTransfer(result.rows[0], auth);
}

async function lockedTransfer(client: PoolClient, tenantId: string, transferId: string): Promise<TransferRow> {
  const result = await client.query<TransferRow>(`SELECT t.id, t.origin_account_id, t.destination_account_id, t.origin_client_id,
      t.destination_client_id, t.status, t.amount::text AS amount, t.currency, t.concept, t.requires_approval, t.hold_id,
      t.requested_by, t.decided_by, t.version, t.request_fingerprint, t.accounting_event_id, t.debit_movement_id,
      t.credit_movement_id, (t.expires_at IS NOT NULL AND t.expires_at <= CURRENT_TIMESTAMP) AS expired
    FROM customer_account_transfers t
    JOIN customer_accounts oa ON oa.tenant_id=t.tenant_id AND oa.id=t.origin_account_id
    JOIN customer_accounts da ON da.tenant_id=t.tenant_id AND da.id=t.destination_account_id
    WHERE t.tenant_id=$1 AND t.id=$2 FOR UPDATE OF t`, [tenantId, transferId]);
  const row = result.rows[0];
  if (!row) fail(404, 'ACCOUNT_TRANSFER_NOT_FOUND', 'Transferencia no encontrada.');
  return row;
}

async function transferAccounts(tenantId: string, transferId: string) {
  return repository.withTenant(tenantId, async client => {
    const result = await client.query<{ origin: string; destination: string }>(`SELECT t.origin_account_id AS origin,
        t.destination_account_id AS destination FROM customer_account_transfers t
        JOIN customer_accounts oa ON oa.tenant_id=t.tenant_id AND oa.id=t.origin_account_id
        JOIN customer_accounts da ON da.tenant_id=t.tenant_id AND da.id=t.destination_account_id
       WHERE t.tenant_id=$1 AND t.id=$2`, [tenantId, transferId]);
    if (!result.rows[0]) fail(404, 'ACCOUNT_TRANSFER_NOT_FOUND', 'Transferencia no encontrada.');
    return result.rows[0];
  });
}

/** Declaración vigente y sin conflicto con ninguna de las dos cuentas (también OWNER). */
async function assertBothAllowed(req: Request, originId: string, destinationId: string, decision: string) {
  await assertDecisionAllowed(req, originId, decision);
  await assertDecisionAllowed(req, destinationId, decision);
}

/** Lo que el comprobante muestra, copiado una vez y nunca reconstruido. */
async function voucherSnapshot(client: PoolClient, input: {
  tenantId: string; documentType: 'ACCOUNT_TRANSFER' | 'ACCOUNT_TRANSFER_REVERSAL'; voucherNumber: string;
  transferId: string; reversalId: string | null; origin: TransferAccount; destination: TransferAccount; amount: string;
  operationalDate: string; actorId: string; concept: string; journalEntryId: string; reason?: string | null;
  originalVoucherNumber?: string | null;
}) {
  const context = await client.query<{
    company: string | null; tax_id: string | null; tax_id_type: string | null; operator: string | null;
    entry_number: string; recorded_at: string; requires_approval: boolean; requested_by: string | null;
    requested_at: string | null; approved_by: string | null; approved_at: string | null;
    origin_after: string; destination_after: string;
  }>(`SELECT coalesce(o.legal_name, o.name) AS company, o.tax_id, o.tax_id_type,
        (SELECT name FROM users WHERE id=$2) AS operator,
        (SELECT entry_number::text FROM accounting_journal_entries WHERE tenant_id=$1 AND id=$3) AS entry_number,
        to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS recorded_at,
        t.requires_approval, ru.name AS requested_by,
        to_char(t.requested_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS requested_at,
        du.name AS approved_by, to_char(t.decided_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS approved_at,
        customer_account_ledger_balance_162($1, $5)::text AS origin_after,
        customer_account_ledger_balance_162($1, $6)::text AS destination_after
      FROM financial_organizations_177 o JOIN customer_account_transfers t ON t.tenant_id=o.id AND t.id=$4
      LEFT JOIN users ru ON ru.id=t.requested_by LEFT JOIN users du ON du.id=t.decided_by
     WHERE o.id=$1`, [input.tenantId, input.actorId, input.journalEntryId, input.transferId, input.origin.id, input.destination.id]);
  const row = context.rows[0]!;
  return {
    documentType: input.documentType,
    voucherNumber: input.voucherNumber,
    transferId: input.transferId,
    reversalId: input.reversalId,
    originalVoucherNumber: input.originalVoucherNumber ?? null,
    journalEntryNumber: row.entry_number,
    company: { name: row.company, taxIdType: row.tax_id_type, taxId: row.tax_id },
    branch: { name: input.origin.branch_name },
    operator: { name: row.operator },
    origin: { accountNumber: input.origin.account_number, productName: input.origin.product_name,
      holderName: clientDisplayName({ firstName: input.origin.holder_first_name, lastName: input.origin.holder_last_name }),
      branchName: input.origin.branch_name, ledgerBalanceAfter: row.origin_after },
    destination: { accountNumber: input.destination.account_number, productName: input.destination.product_name,
      // El beneficiario se identifica sin exponer su nombre completo.
      holderName: maskName(input.destination.holder_first_name, input.destination.holder_last_name),
      branchName: input.destination.branch_name, ledgerBalanceAfter: row.destination_after },
    amount: input.amount,
    currency: input.origin.currency,
    concept: input.concept,
    reason: input.reason ?? null,
    status: 'EXECUTED',
    approval: row.requires_approval
      ? { required: true, reference: input.transferId, requestedBy: row.requested_by, requestedAt: row.requested_at,
        approvedBy: row.approved_by, approvedAt: row.approved_at }
      : { required: false },
    operationalDate: input.operationalDate,
    recordedAt: row.recorded_at
  };
}

async function issueVoucher(client: PoolClient, input: Parameters<typeof voucherSnapshot>[1]) {
  const snapshot = await voucherSnapshot(client, input);
  await client.query(`INSERT INTO customer_account_transfer_vouchers(tenant_id,transfer_id,reversal_id,document_type,voucher_number,
      snapshot,snapshot_sha256,issued_by) VALUES($1,$2,$3,$4,$5,$6::jsonb,repeat('0',64),$7)`,
  [input.tenantId, input.transferId, input.reversalId, input.documentType, input.voucherNumber, JSON.stringify(snapshot), input.actorId]);
}

/**
 * Contabilidad, comprobante y los dos movimientos de una ejecución. Si falta
 * una pieza, la transacción del llamador se revierte.
 */
async function execute(client: PoolClient, input: {
  tenantId: string; actorId: string; transferId: string; origin: TransferAccount; destination: TransferAccount; amount: string;
  concept: string; holdId: string | null; operationalDate: string;
}) {
  const { origin, destination } = input;
  const originLiability = await liabilityAccount(client, input.tenantId, origin.branch_id, origin.currency);
  const destinationLiability = await liabilityAccount(client, input.tenantId, destination.branch_id, destination.currency);
  const accounting = await recordExplicitAccountingEvent(client, {
    tenantId: input.tenantId,
    operationType: 'CUSTOMER_ACCOUNT_TRANSFER',
    sourceType: 'customer_account_transfer',
    sourceId: input.transferId,
    branchId: origin.branch_id,
    currency: origin.currency,
    amount: input.amount,
    operationalDate: input.operationalDate,
    description: `Transferencia interna de la cuenta ${origin.account_number} a la cuenta ${destination.account_number}.`,
    actorId: input.actorId,
    lines: [
      { accountId: originLiability.accountId, direction: 'DEBIT', amount: input.amount, branchId: origin.branch_id,
        description: `Transferencia enviada, cuenta ${origin.account_number}` },
      { accountId: destinationLiability.accountId, direction: 'CREDIT', amount: input.amount, branchId: destination.branch_id,
        description: `Transferencia recibida, cuenta ${destination.account_number}` }
    ]
  });
  if (!accounting.posted || !accounting.eventId || !accounting.entryId) {
    fail(409, 'ACCOUNT_TRANSFER_ACCOUNTING_NOT_POSTED', 'La transferencia no se pudo contabilizar; no se registró.');
  }
  const voucherNumber = await allocateCommercialNumber(client, input.tenantId, 'ACCOUNT_VOUCHER', input.operationalDate);
  const common = {
    tenantId: input.tenantId, amount: input.amount, currency: origin.currency, operationalDate: input.operationalDate,
    actorId: input.actorId, sourceModule: 'accounts', sourceType: 'customer_account_transfer', sourceId: input.transferId,
    description: input.concept, correlationId: input.transferId, accountingEventId: accounting.eventId
  };
  const debit = await postMovement(client, {
    ...common, accountId: origin.id, movementType: 'TRANSFER_OUT', direction: 'DEBIT', idempotencyKey: input.transferId,
    documentReferences: [{ kind: 'ACCOUNT_VOUCHER', reference: voucherNumber },
      { kind: 'TRANSFER_COUNTERPART', reference: maskAccountNumber(destination.account_number) }],
    consumedHoldId: input.holdId
  });
  const credit = await postMovement(client, {
    ...common, accountId: destination.id, movementType: 'TRANSFER_IN', direction: 'CREDIT',
    idempotencyKey: derivedUuid(`${input.transferId}:credit`),
    documentReferences: [{ kind: 'ACCOUNT_VOUCHER', reference: voucherNumber },
      { kind: 'TRANSFER_COUNTERPART', reference: maskAccountNumber(origin.account_number) }]
  });
  return { eventId: accounting.eventId, entryId: accounting.entryId, voucherNumber, debitId: debit.id, creditId: credit.id };
}

async function markExecuted(client: PoolClient, tenantId: string, transferId: string, actorId: string, operationalDate: string,
  pieces: Awaited<ReturnType<typeof execute>>) {
  await client.query(`UPDATE customer_account_transfers SET status='EXECUTED', executed_by=$3, operational_date=$4::date,
      accounting_event_id=$5, journal_entry_id=$6, debit_movement_id=$7, credit_movement_id=$8, version=version+1
    WHERE tenant_id=$1 AND id=$2`,
  [tenantId, transferId, actorId, operationalDate, pieces.eventId, pieces.entryId, pieces.debitId, pieces.creditId]);
}

async function lockedRequestKey(client: PoolClient, tenantId: string, key: string) {
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 169))', [`${tenantId}:transfer:${key}`]);
  const existing = await client.query<{ id: string; request_fingerprint: string; origin_account_id: string }>(
    'SELECT id, request_fingerprint, origin_account_id FROM customer_account_transfers WHERE tenant_id=$1 AND idempotency_key=$2',
    [tenantId, key]);
  return existing.rows[0];
}

function assertSameRequest(existing: { request_fingerprint: string; origin_account_id: string }, print: string, accountId: string) {
  if (existing.request_fingerprint !== print || existing.origin_account_id !== accountId) {
    fail(409, 'IDEMPOTENCY_CONFLICT', 'Esa clave ya se usó para otra transferencia.');
  }
}

async function executedAudit(client: PoolClient, tenantId: string, actorId: string, transferId: string, origin: TransferAccount,
  destination: TransferAccount, amount: string, pieces: Awaited<ReturnType<typeof execute>>, extra: Record<string, unknown>) {
  const base = { transferId, amount, currency: origin.currency, voucherNumber: pieces.voucherNumber,
    accountingEventId: pieces.eventId, journalEntryId: pieces.entryId, ...extra };
  await audit(client, tenantId, actorId, 'ACCOUNT_TRANSFER_EXECUTED', 'customer-account', origin.id,
    { ...base, destinationAccountId: destination.id, accountMovementId: pieces.debitId });
  await audit(client, tenantId, actorId, 'ACCOUNT_TRANSFER_RECEIVED', 'customer-account', destination.id,
    { ...base, originAccountId: origin.id, accountMovementId: pieces.creditId });
}

/**
 * Solicitar una transferencia. Bajo el umbral del producto se ejecuta en la
 * misma operación (exige además el permiso de ejecutar); desde el umbral se
 * reservan los fondos en el origen y queda pendiente de aprobación.
 */
export async function createTransfer(req: Request) {
  const auth = authOf(req), data = transferCreateSchema.parse(req.body), originId = String(req.params.accountId);
  if (data.destinationAccountId === originId) fail(422, 'ACCOUNT_TRANSFER_SAME_ACCOUNT', 'El origen y el destino deben ser cuentas distintas.');
  const print = transferFingerprint(originId, auth.userId, data);
  // Un reintento tras un timeout o un doble clic devuelve la misma transferencia.
  const replay = await repository.withTenant(auth.tenantId, async client => {
    const existing = await lockedRequestKey(client, auth.tenantId, data.idempotencyKey);
    if (!existing) return null;
    assertSameRequest(existing, print, originId);
    return existing.id;
  });
  if (replay) return { replayed: true, ...await repository.withTenant(auth.tenantId, client => transferById(client, auth, replay)) };
  await assertBothAllowed(req, originId, data.destinationAccountId, 'TRANSFER');
  const outcome = await repository.withTenant(auth.tenantId, async client => {
    const existing = await lockedRequestKey(client, auth.tenantId, data.idempotencyKey);
    if (existing) { assertSameRequest(existing, print, originId); return { id: existing.id, replayed: true }; }
    await assertCommercialAccess(client, auth.tenantId);
    const origin = await readAccount(client, auth.tenantId, originId);
    const destination = await readAccount(client, auth.tenantId, data.destinationAccountId);
    await assertTransferable(client, auth.tenantId, origin, destination, data.holderClientId, data.amount);
    const transferId = randomUUID();
    if (requiresApproval(origin, data.amount)) {
      return { id: await requestApproval(client, auth, origin, destination, data, transferId, print), replayed: false };
    }
    await transferDirect(client, auth, origin, destination, data, transferId, print);
    return { id: transferId, replayed: false };
  });
  // El segundo clic que esperó el cerrojo de la clave es un replay de la primera.
  return { replayed: outcome.replayed,
    ...await repository.withTenant(auth.tenantId, client => transferById(client, auth, outcome.id)) };
}

/**
 * Transferencia directa bajo el umbral en la transacción del llamador. También la usa
 * el cierre en un paso (187).
 */
export async function transferDirect(client: PoolClient, auth: ReturnType<typeof authOf>, origin: TransferAccount,
  destination: TransferAccount, data: TransferCreate, transferId: string, print: string, act: BusinessAct = 'ACCOUNT_TRANSFER') {
  if (!hasPermission(auth, 'accounts.transfers.execute')) {
    fail(403, 'ACCOUNT_TRANSFER_EXECUTE_FORBIDDEN', 'Ejecutar una transferencia requiere el permiso de ejecutar transferencias.');
  }
  const today = await companyToday(client, auth.tenantId);
  await lockOpenPeriod(client, auth.tenantId, today);
  await lockAccounts(client, auth.tenantId, [origin.id, destination.id]);
  await assertDailyLimit(client, auth.tenantId, origin, data.amount, false);
  await assertAvailable(client, auth.tenantId, origin.id, data.amount, null);
  await client.query(`INSERT INTO customer_account_transfers(id,tenant_id,origin_account_id,destination_account_id,origin_client_id,
      destination_client_id,branch_id,currency,amount,concept,requires_approval,approval_threshold,status,requested_by,
      idempotency_key,request_fingerprint)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::numeric,$10,false,NULL,'PROCESSING',$11,$12,$13)`,
  [transferId, auth.tenantId, origin.id, destination.id, data.holderClientId, destination.holder_client_id, origin.branch_id,
    origin.currency, data.amount, data.concept, auth.userId, data.idempotencyKey, print]);
  // K5-B: una empresa de origen transfiere con la instrucción de sus firmantes, revalidada por la base.
  await authorizeIfCompany(client, { tenantId: auth.tenantId, actorId: auth.userId, accountId: origin.id, act, stage: 'EXECUTION',
    operationRef: `transfer:${transferId}`, operationFingerprint: print, amount: data.amount, currency: origin.currency, destinationAccountId: destination.id,
    instruction: data.businessInstruction });
  const pieces = await execute(client, { tenantId: auth.tenantId, actorId: auth.userId, transferId, origin, destination,
    amount: data.amount, concept: data.concept, holdId: null, operationalDate: today });
  await markExecuted(client, auth.tenantId, transferId, auth.userId, today, pieces);
  await issueVoucher(client, { tenantId: auth.tenantId, documentType: 'ACCOUNT_TRANSFER', voucherNumber: pieces.voucherNumber,
    transferId, reversalId: null, origin, destination, amount: data.amount, operationalDate: today, actorId: auth.userId,
    concept: data.concept, journalEntryId: pieces.entryId });
  await executedAudit(client, auth.tenantId, auth.userId, transferId, origin, destination, data.amount, pieces,
    { requiresApproval: false });
}

export async function requestApproval(client: PoolClient, auth: ReturnType<typeof authOf>, origin: TransferAccount, destination: TransferAccount,
  data: TransferCreate, transferId: string, print: string, act: BusinessAct = 'ACCOUNT_TRANSFER') {
  await lockAccounts(client, auth.tenantId, [origin.id, destination.id]);
  await assertDailyLimit(client, auth.tenantId, origin, data.amount, true);
  // La aprobación vale para el día operativo de la empresa, como máximo 8 horas.
  const expiry = await client.query<{ expires_at: string }>(`SELECT to_char(least(CURRENT_TIMESTAMP + interval '8 hours',
        ((CURRENT_TIMESTAMP AT TIME ZONE o.timezone)::date + 1)::timestamp AT TIME ZONE o.timezone) AT TIME ZONE 'UTC',
        'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS expires_at FROM financial_organizations_177 o WHERE o.id=$1`, [auth.tenantId]);
  const expiresAt = expiry.rows[0]!.expires_at;
  const hold = await reserveFunds(client, {
    tenantId: auth.tenantId, accountId: origin.id, amount: data.amount, currency: origin.currency, actorId: auth.userId,
    reason: `Reserva de la transferencia solicitada desde la cuenta ${origin.account_number}.`,
    sourceModule: 'accounts', sourceType: 'customer_account_transfer', sourceId: transferId, expiresAt, idempotencyKey: transferId
  });
  await client.query(`INSERT INTO customer_account_transfers(id,tenant_id,origin_account_id,destination_account_id,origin_client_id,
      destination_client_id,branch_id,currency,amount,concept,requires_approval,approval_threshold,status,hold_id,expires_at,
      requested_by,idempotency_key,request_fingerprint)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::numeric,$10,true,$11::numeric,'PENDING',$12,$13::timestamptz,$14,$15,$16)`,
  [transferId, auth.tenantId, origin.id, destination.id, data.holderClientId, destination.holder_client_id, origin.branch_id,
    origin.currency, data.amount, data.concept, origin.transfer_approval_threshold, hold.id, expiresAt, auth.userId,
    data.idempotencyKey, print]);
  await authorizeIfCompany(client, { tenantId: auth.tenantId, actorId: auth.userId, accountId: origin.id, act, stage: 'REQUEST',
    operationRef: `transfer:${transferId}`, operationFingerprint: print, amount: data.amount, currency: origin.currency, destinationAccountId: destination.id,
    instruction: data.businessInstruction });
  await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_TRANSFER_REQUESTED', 'customer-account', origin.id, {
    transferId, destinationAccountId: destination.id, amount: data.amount, currency: origin.currency, holdId: hold.id, expiresAt,
    approvalThreshold: origin.transfer_approval_threshold
  });
  return transferId;
}

function assertVersion(row: { version: number }, version: number) {
  if (row.version !== version) fail(409, 'ACCOUNT_TRANSFER_VERSION_CONFLICT', 'La transferencia cambió mientras la revisabas.');
}
function assertPending(row: { status: string; expired: boolean }, allowed: string[]) {
  if (row.status === 'EXPIRED' || (row.expired && ['PENDING', 'APPROVED'].includes(row.status))) {
    fail(409, 'ACCOUNT_TRANSFER_EXPIRED', 'La solicitud de transferencia venció; prepara una nueva.');
  }
  if (!allowed.includes(row.status)) fail(409, 'ACCOUNT_TRANSFER_TRANSITION_INVALID', 'La transferencia no admite ese cambio de estado.');
}

/**
 * Aprobar: otra persona distinta de quien solicitó, con declaración vigente y
 * sin conflicto con ninguna cuenta. Se revalida todo y la aprobación ejecuta la
 * transferencia en la misma transacción, consumiendo la reserva una sola vez.
 */
export async function approveTransfer(req: Request) {
  const auth = authOf(req), data = transferDecisionSchema.parse(req.body), transferId = String(req.params.transferId);
  await expireDue(auth.tenantId);
  const accounts = await transferAccounts(auth.tenantId, transferId);
  await assertBothAllowed(req, accounts.origin, accounts.destination, 'TRANSFER_APPROVAL');
  await repository.withTenant(auth.tenantId, async client => {
    await assertCommercialAccess(client, auth.tenantId);
    const row = await lockedTransfer(client, auth.tenantId, transferId);
    assertPending(row, ['PENDING']);
    assertVersion(row, data.version);
    if (row.requested_by === auth.userId) {
      fail(403, 'ACCOUNT_TRANSFER_SELF_APPROVAL', 'Quien solicita una transferencia no puede aprobarla: corresponde a otra persona.');
    }
    const origin = await readAccount(client, auth.tenantId, row.origin_account_id);
    const destination = await readAccount(client, auth.tenantId, row.destination_account_id);
    await assertTransferable(client, auth.tenantId, origin, destination, row.origin_client_id, row.amount);
    if (destination.holder_client_id !== row.destination_client_id) {
      fail(409, 'ACCOUNT_TRANSFER_DESTINATION_CHANGED', 'El titular de la cuenta de destino cambió: rechaza la solicitud y prepara una nueva.');
    }
    const today = await companyToday(client, auth.tenantId);
    await lockOpenPeriod(client, auth.tenantId, today);
    await lockAccounts(client, auth.tenantId, [origin.id, destination.id]);
    await assertDailyLimit(client, auth.tenantId, origin, row.amount, false);
    await assertAvailable(client, auth.tenantId, origin.id, row.amount, row.hold_id);
    await client.query(`UPDATE customer_account_transfers SET status='APPROVED', decided_by=$3, decision_reason=$4, version=version+1
      WHERE tenant_id=$1 AND id=$2`, [auth.tenantId, transferId, auth.userId, data.reason]);
    const ref = `transfer:${transferId}`;
    await authorizeIfCompany(client, { tenantId: auth.tenantId, actorId: auth.userId, accountId: origin.id,
      act: await requestAct(client, auth.tenantId, ref, 'ACCOUNT_TRANSFER'), stage: 'EXECUTION', operationRef: ref,
      operationFingerprint: row.request_fingerprint, amount: row.amount, currency: origin.currency, destinationAccountId: destination.id });
    const pieces = await execute(client, { tenantId: auth.tenantId, actorId: auth.userId, transferId, origin, destination,
      amount: row.amount, concept: row.concept, holdId: row.hold_id, operationalDate: today });
    await markExecuted(client, auth.tenantId, transferId, auth.userId, today, pieces);
    await issueVoucher(client, { tenantId: auth.tenantId, documentType: 'ACCOUNT_TRANSFER', voucherNumber: pieces.voucherNumber,
      transferId, reversalId: null, origin, destination, amount: row.amount, operationalDate: today, actorId: auth.userId,
      concept: row.concept, journalEntryId: pieces.entryId });
    await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_TRANSFER_APPROVED', 'customer-account', origin.id,
      { transferId, amount: row.amount, currency: row.currency, holdId: row.hold_id, reason: data.reason });
    await executedAudit(client, auth.tenantId, auth.userId, transferId, origin, destination, row.amount, pieces,
      { requiresApproval: true, holdId: row.hold_id, requestedBy: row.requested_by });
  });
  return repository.withTenant(auth.tenantId, client => transferById(client, auth, transferId));
}

/** Rechazar: libera la reserva con evidencia; quien solicitó cancela, no rechaza. */
export async function rejectTransfer(req: Request) {
  const auth = authOf(req), data = transferRejectSchema.parse(req.body), transferId = String(req.params.transferId);
  await expireDue(auth.tenantId);
  const accounts = await transferAccounts(auth.tenantId, transferId);
  await assertBothAllowed(req, accounts.origin, accounts.destination, 'TRANSFER_REJECTION');
  await repository.withTenant(auth.tenantId, async client => {
    await assertCommercialAccess(client, auth.tenantId, 'RELEASE');
    const row = await lockedTransfer(client, auth.tenantId, transferId);
    assertPending(row, ['PENDING']);
    assertVersion(row, data.version);
    if (row.requested_by === auth.userId) {
      fail(403, 'ACCOUNT_TRANSFER_SELF_APPROVAL', 'Quien solicita una transferencia no puede rechazarla: puede cancelarla.');
    }
    await releaseReserve(client, { tenantId: auth.tenantId, holdId: row.hold_id!, actorId: auth.userId,
      reason: `Transferencia rechazada: ${data.reason}` });
    await client.query(`UPDATE customer_account_transfers SET status='REJECTED', decided_by=$3, decision_reason=$4, version=version+1
      WHERE tenant_id=$1 AND id=$2`, [auth.tenantId, transferId, auth.userId, data.reason]);
    await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_TRANSFER_REJECTED', 'customer-account', row.origin_account_id,
      { transferId, amount: row.amount, currency: row.currency, holdId: row.hold_id, reason: data.reason });
  });
  return repository.withTenant(auth.tenantId, client => transferById(client, auth, transferId));
}

/** Cancelar una solicitud propia pendiente; libera la reserva. */
export async function cancelTransfer(req: Request) {
  const auth = authOf(req), data = transferRejectSchema.parse(req.body), transferId = String(req.params.transferId);
  await expireDue(auth.tenantId);
  const accounts = await transferAccounts(auth.tenantId, transferId);
  await assertBothAllowed(req, accounts.origin, accounts.destination, 'TRANSFER_CANCELLATION');
  await repository.withTenant(auth.tenantId, async client => {
    await assertCommercialAccess(client, auth.tenantId, 'RELEASE');
    const row = await lockedTransfer(client, auth.tenantId, transferId);
    assertPending(row, ['PENDING']);
    assertVersion(row, data.version);
    if (row.requested_by !== auth.userId) {
      fail(403, 'ACCOUNT_TRANSFER_CANCEL_FORBIDDEN', 'Solo quien solicitó la transferencia puede cancelarla; otra persona la rechaza.');
    }
    await releaseReserve(client, { tenantId: auth.tenantId, holdId: row.hold_id!, actorId: auth.userId,
      reason: `Transferencia cancelada: ${data.reason}` });
    await client.query(`UPDATE customer_account_transfers SET status='CANCELLED', closed_by=$3, close_reason=$4, version=version+1
      WHERE tenant_id=$1 AND id=$2`, [auth.tenantId, transferId, auth.userId, data.reason]);
    await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_TRANSFER_CANCELLED', 'customer-account', row.origin_account_id,
      { transferId, amount: row.amount, currency: row.currency, holdId: row.hold_id, reason: data.reason });
  });
  return repository.withTenant(auth.tenantId, client => transferById(client, auth, transferId));
}

export async function accountTransfers(req: Request) {
  const auth = authOf(req), accountId = String(req.params.accountId), filters = transferListSchema.parse(req.query ?? {});
  return repository.withTenant(auth.tenantId, async client => {
    const visible = await client.query('SELECT 1 FROM customer_accounts WHERE tenant_id=$1 AND id=$2', [auth.tenantId, accountId]);
    if (!visible.rowCount) fail(404, 'ACCOUNT_NOT_FOUND', 'Cuenta no encontrada.');
    const values: unknown[] = [auth.tenantId, accountId];
    let where = filters.direction === 'OUTGOING' ? 't.tenant_id=$1 AND t.origin_account_id=$2'
      : filters.direction === 'INCOMING' ? 't.tenant_id=$1 AND t.destination_account_id=$2'
        : 't.tenant_id=$1 AND (t.origin_account_id=$2 OR t.destination_account_id=$2)';
    if (filters.status) { values.push(filters.status); where += ` AND t.status=$${values.length}`; }
    const total = await client.query<{ total: number }>(`SELECT count(*)::int AS total ${transferJoins} WHERE ${where}`, values);
    const rows = await client.query(`SELECT ${transferColumns} ${transferJoins} WHERE ${where}
        ORDER BY t.requested_at DESC, t.id LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
    [...values, filters.pageSize, (filters.page - 1) * filters.pageSize]);
    return { items: rows.rows.map(row => ({ ...presentTransfer(row, auth),
      direction: row.originAccountId === accountId ? 'OUTGOING' : 'INCOMING' })),
    total: total.rows[0]!.total, page: filters.page, pageSize: filters.pageSize };
  });
}

/** Bandeja de aprobación: solicitudes vigentes de cuentas visibles para quien revisa. */
export async function pendingTransfers(req: Request) {
  const auth = authOf(req), filters = transferListSchema.parse(req.query ?? {});
  return repository.withTenant(auth.tenantId, async client => {
    const values: unknown[] = [auth.tenantId];
    let where = `t.tenant_id=$1 AND t.status='PENDING' AND t.expires_at > CURRENT_TIMESTAMP`;
    // Decide quien tiene en su cartera la cuenta de la que sale el dinero: el origen.
    if (assignedPortfolioOnly(req)) { values.push(auth.userId); where += ` AND ${ACCOUNT_IN_PORTFOLIO_SQL('oa', `$${values.length}`)}`; }
    const total = await client.query<{ total: number }>(`SELECT count(*)::int AS total ${transferJoins} WHERE ${where}`, values);
    const rows = await client.query(`SELECT ${transferColumns} ${transferJoins} WHERE ${where}
        ORDER BY t.requested_at, t.id LIMIT $${values.length + 1} OFFSET $${values.length + 2}`, [...values, filters.pageSize, (filters.page - 1) * filters.pageSize]);
    return { items: rows.rows.map(row => presentTransfer(row, auth)), total: total.rows[0]!.total, page: filters.page, pageSize: filters.pageSize };
  });
}

export async function transferDetail(req: Request) {
  const auth = authOf(req), transferId = String(req.params.transferId);
  return repository.withTenant(auth.tenantId, async client => {
    const transfer = await transferById(client, auth, transferId);
    const events = await client.query(`SELECT e.previous_status AS "previousStatus", e.status, e.reversal_id AS "reversalId",
        e.actor_id AS "actorId", u.name AS "actorName", e.reason, e.recorded_at AS "recordedAt"
      FROM customer_account_transfer_events e LEFT JOIN users u ON u.id=e.actor_id
      WHERE e.tenant_id=$1 AND e.transfer_id=$2 ORDER BY e.recorded_at, e.id`, [auth.tenantId, transferId]);
    const reversals = await client.query(`SELECT ${reversalColumns} ${reversalJoins} WHERE r.tenant_id=$1 AND r.transfer_id=$2
        ORDER BY r.requested_at DESC, r.id`, [auth.tenantId, transferId]);
    return { ...transfer, events: events.rows, reversals: reversals.rows.map(row => presentReversal(row, auth)) };
  });
}

/** Reimpresión: devuelve el snapshot original sin recalcular nada y la deja auditada. */
export async function transferVoucher(req: Request) {
  const auth = authOf(req), transferId = String(req.params.transferId);
  return repository.withTenant(auth.tenantId, async client => {
    const transfer = await transferById(client, auth, transferId);
    return voucherRow(client, auth, transferId, 'ACCOUNT_TRANSFER', null, String((transfer as Record<string, unknown>).originAccountId));
  });
}

async function voucherRow(client: PoolClient, auth: ReturnType<typeof authOf>, transferId: string,
  documentType: 'ACCOUNT_TRANSFER' | 'ACCOUNT_TRANSFER_REVERSAL', reversalId: string | null, accountId: string) {
  const voucher = await client.query<{ id: string; voucherNumber: string; snapshot: unknown; snapshotSha256: string; issuedAt: string }>(
    `SELECT id, voucher_number AS "voucherNumber", snapshot, snapshot_sha256 AS "snapshotSha256", issued_at AS "issuedAt"
       FROM customer_account_transfer_vouchers WHERE tenant_id=$1 AND transfer_id=$2 AND document_type=$3`,
    [auth.tenantId, transferId, documentType]);
  const row = voucher.rows[0];
  if (!row) fail(404, 'ACCOUNT_VOUCHER_NOT_FOUND', 'Comprobante no encontrado.');
  await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_VOUCHER_REPRINTED', 'customer-account-voucher', row.id,
    { transferId, reversalId, voucherNumber: row.voucherNumber, accountId });
  return row;
}

/**
 * Busca la cuenta de destino por número exacto, dentro de la empresa y del
 * alcance de sucursal de quien opera. Informa si puede recibir, con el nombre
 * del titular enmascarado; nunca su documento ni sus saldos.
 */
export async function transferDestination(req: Request) {
  const auth = authOf(req), originId = String(req.params.accountId), query = destinationLookupSchema.parse(req.query ?? {});
  return repository.withTenant(auth.tenantId, async client => {
    const origin = await readAccount(client, auth.tenantId, originId);
    const found = await client.query<{ id: string }>('SELECT id FROM customer_accounts WHERE tenant_id=$1 AND upper(account_number)=upper($2)',
      [auth.tenantId, query.accountNumber]);
    if (!found.rows[0]) fail(404, 'ACCOUNT_TRANSFER_DESTINATION_NOT_FOUND', 'No hay una cuenta con ese número en las sucursales que puedes consultar. Si está en otra sucursal, elige «Todas las sucursales» en la barra superior (necesitas acceso a ambas).');
    const destination = await readAccount(client, auth.tenantId, found.rows[0].id);
    const reasons: string[] = [];
    if (destination.id === origin.id) reasons.push('SAME_ACCOUNT');
    if (destination.status !== 'ACTIVE') reasons.push('NOT_ACTIVE');
    if (destination.restriction === 'NO_CREDITS' || destination.restriction === 'TOTAL') reasons.push('RESTRICTED');
    if (destination.currency !== origin.currency) reasons.push('CURRENCY');
    if (!destination.transfers_enabled) reasons.push('PRODUCT');
    if (!destination.holder_client_id || !await holderIdentified(client, auth.tenantId, destination.holder_client_id)) reasons.push('HOLDER');
    return {
      accountId: destination.id, accountNumber: destination.account_number, productName: destination.product_name,
      currency: destination.currency, branchId: destination.branch_id, branchName: destination.branch_name,
      sameBranch: destination.branch_id === origin.branch_id, status: destination.status,
      holderName: maskName(destination.holder_first_name, destination.holder_last_name),
      sameHolder: destination.holder_client_id !== null && destination.holder_client_id === origin.holder_client_id,
      eligible: reasons.length === 0, reasons
    };
  });
}

/**
 * Lo que la pantalla necesita para preparar una transferencia: titular, saldos
 * del subledger, política del producto y si Contabilidad tiene el pasivo
 * configurado. Solo informa; al registrar todo se valida de nuevo.
 */
export async function transferContext(req: Request) {
  const auth = authOf(req), accountId = String(req.params.accountId);
  return repository.withTenant(auth.tenantId, async client => {
    const account = await readAccount(client, auth.tenantId, accountId);
    const balance = await balanceSnapshot(client, auth.tenantId, accountId);
    const usage = await dailyUsage(client, auth.tenantId, accountId);
    const liability = await accountingRepository.resolveRole(client,
      { tenantId: auth.tenantId, branchId: account.branch_id, role: 'CUSTOMER_DEPOSITS_LIABILITY', currency: account.currency });
    const commercial = await resolveCommercialAccess(client, auth.tenantId);
    const executed = minor(usage.executed), committed = minor(usage.committed);
    return {
      accountId, accountNumber: account.account_number, currency: account.currency, status: account.status,
      restriction: account.restriction, branchName: account.branch_name, productName: account.product_name,
      holder: account.holder_client_id ? { clientId: account.holder_client_id, firstName: account.holder_first_name,
        lastName: account.holder_last_name, relationship: 'PRIMARY_HOLDER' } : null,
      balance: { ledgerBalance: balance.ledgerBalance, heldBalance: balance.heldBalance, minimumBalance: balance.minimumBalance,
        availableBalance: balance.availableBalance },
      policy: {
        transfersEnabled: account.transfers_enabled, approvalThreshold: account.transfer_approval_threshold,
        maxPerOperation: account.max_transfer_per_operation, maxPerDay: account.max_transfer_per_day,
        transferredToday: moneyText(executed), committedPending: moneyText(committed),
        remainingToday: account.max_transfer_per_day === null ? null
          : moneyText(minor(account.max_transfer_per_day) - executed - committed)
      },
      accountingConfigured: Boolean(liability),
      commercialAvailable: commercial.available,
      authorized: await classAuthorized(client, auth.tenantId, account.regulatory_class),
      canRequest: hasPermission(auth, 'accounts.transfers.create'),
      canExecute: hasPermission(auth, 'accounts.transfers.execute')
    };
  });
}

// --- Reversos -------------------------------------------------------------------

const reversalColumns = `r.id, r.transfer_id AS "transferId", r.origin_account_id AS "originAccountId",
  oa.account_number AS "originAccountNumber", r.destination_account_id AS "destinationAccountId",
  da.account_number AS "destinationAccountNumber", r.status,
  CASE WHEN r.status IN ('PENDING','APPROVED') AND r.expires_at <= CURRENT_TIMESTAMP THEN 'EXPIRED' ELSE r.status END AS "effectiveStatus",
  r.currency, r.amount::text AS amount, r.reason, r.evidence, r.review_reason AS "reviewReason", r.hold_id AS "holdId",
  r.expires_at AS "expiresAt", r.requested_by AS "requestedBy", ru.name AS "requestedByName", r.requested_at AS "requestedAt",
  r.decided_by AS "decidedBy", du.name AS "decidedByName", r.decided_at AS "decidedAt", r.decision_reason AS "decisionReason",
  r.closed_by AS "closedBy", r.closed_at AS "closedAt", r.close_reason AS "closeReason", r.executed_at AS "executedAt",
  r.operational_date::text AS "operationalDate", r.journal_entry_id AS "journalEntryId", e.entry_number::text AS "journalEntryNumber",
  r.debit_movement_id AS "debitMovementId", r.credit_movement_id AS "creditMovementId", r.version,
  v.voucher_number AS "voucherNumber", tv.voucher_number AS "transferVoucherNumber"`;
const reversalJoins = `FROM customer_account_transfer_reversals r
  JOIN customer_accounts oa ON oa.tenant_id=r.tenant_id AND oa.id=r.origin_account_id
  JOIN customer_accounts da ON da.tenant_id=r.tenant_id AND da.id=r.destination_account_id
  LEFT JOIN accounting_journal_entries e ON e.tenant_id=r.tenant_id AND e.id=r.journal_entry_id
  LEFT JOIN customer_account_transfer_vouchers v ON v.tenant_id=r.tenant_id AND v.reversal_id=r.id
  LEFT JOIN customer_account_transfer_vouchers tv ON tv.tenant_id=r.tenant_id AND tv.transfer_id=r.transfer_id
    AND tv.document_type='ACCOUNT_TRANSFER'
  LEFT JOIN users ru ON ru.id=r.requested_by
  LEFT JOIN users du ON du.id=r.decided_by`;

function presentReversal(row: Record<string, unknown>, auth: ReturnType<typeof authOf>) {
  const effective = row.effectiveStatus, self = auth.userId;
  return {
    ...row,
    capabilities: {
      canApprove: effective === 'PENDING' && row.requestedBy !== self && hasPermission(auth, 'accounts.reversals.approve'),
      canReject: effective === 'PENDING' && row.requestedBy !== self && hasPermission(auth, 'accounts.reversals.approve'),
      canCancel: (effective === 'PENDING' || effective === 'REVIEW_REQUIRED') && row.requestedBy === self
        && hasPermission(auth, 'accounts.reversals.request'),
      selfApprovalBlocked: effective === 'PENDING' && row.requestedBy === self
    }
  };
}

async function reversalById(client: PoolClient, auth: ReturnType<typeof authOf>, reversalId: string) {
  const result = await client.query(`SELECT ${reversalColumns} ${reversalJoins} WHERE r.tenant_id=$1 AND r.id=$2`,
    [auth.tenantId, reversalId]);
  if (!result.rows[0]) fail(404, 'ACCOUNT_TRANSFER_REVERSAL_NOT_FOUND', 'Reverso no encontrado.');
  return presentReversal(result.rows[0], auth);
}

async function lockedReversal(client: PoolClient, tenantId: string, reversalId: string): Promise<ReversalRow> {
  const result = await client.query<ReversalRow>(`SELECT r.id, r.transfer_id, r.origin_account_id, r.destination_account_id, r.status,
      r.amount::text AS amount, r.currency, r.hold_id, r.requested_by, r.version, r.reason, r.evidence,
      r.expires_at <= CURRENT_TIMESTAMP AS expired
    FROM customer_account_transfer_reversals r
    JOIN customer_accounts oa ON oa.tenant_id=r.tenant_id AND oa.id=r.origin_account_id
    JOIN customer_accounts da ON da.tenant_id=r.tenant_id AND da.id=r.destination_account_id
    WHERE r.tenant_id=$1 AND r.id=$2 FOR UPDATE OF r`, [tenantId, reversalId]);
  const row = result.rows[0];
  if (!row) fail(404, 'ACCOUNT_TRANSFER_REVERSAL_NOT_FOUND', 'Reverso no encontrado.');
  return row;
}

async function reversalAccounts(tenantId: string, reversalId: string) {
  return repository.withTenant(tenantId, async client => {
    const result = await client.query<{ origin: string; destination: string }>(`SELECT r.origin_account_id AS origin,
        r.destination_account_id AS destination FROM customer_account_transfer_reversals r
        JOIN customer_accounts oa ON oa.tenant_id=r.tenant_id AND oa.id=r.origin_account_id
        JOIN customer_accounts da ON da.tenant_id=r.tenant_id AND da.id=r.destination_account_id
       WHERE r.tenant_id=$1 AND r.id=$2`, [tenantId, reversalId]);
    if (!result.rows[0]) fail(404, 'ACCOUNT_TRANSFER_REVERSAL_NOT_FOUND', 'Reverso no encontrado.');
    return result.rows[0];
  });
}

/**
 * Solicitar el reverso de una transferencia ejecutada. Si el destino todavía
 * tiene los fondos, se reservan allí y otra persona decide; si ya los usó (o la
 * cuenta no admite el débito), la solicitud queda como incidencia pendiente de
 * regularización autorizada: no se mueve dinero ni se genera sobregiro.
 */
export async function requestTransferReversal(req: Request) {
  const auth = authOf(req), data = transferReversalRequestSchema.parse(req.body), transferId = String(req.params.transferId);
  const print = transferReversalFingerprint(transferId, auth.userId, data);
  await expireDue(auth.tenantId);
  const accounts = await transferAccounts(auth.tenantId, transferId);
  const lockedKey = async (client: PoolClient) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 169))', [`${auth.tenantId}:transfer-reversal:${data.idempotencyKey}`]);
    const existing = await client.query<{ id: string; request_fingerprint: string }>(
      'SELECT id, request_fingerprint FROM customer_account_transfer_reversals WHERE tenant_id=$1 AND idempotency_key=$2',
      [auth.tenantId, data.idempotencyKey]);
    const row = existing.rows[0];
    if (row && row.request_fingerprint !== print) fail(409, 'IDEMPOTENCY_CONFLICT', 'Esa clave ya se usó para otro reverso.');
    return row?.id ?? null;
  };
  const replay = await repository.withTenant(auth.tenantId, lockedKey);
  if (replay) return { replayed: true, ...await repository.withTenant(auth.tenantId, client => reversalById(client, auth, replay)) };
  await assertBothAllowed(req, accounts.origin, accounts.destination, 'TRANSFER_REVERSAL_REQUEST');
  const outcome = await repository.withTenant(auth.tenantId, async client => {
    const existing = await lockedKey(client);
    if (existing) return { id: existing, replayed: true };
    await assertCommercialAccess(client, auth.tenantId, 'REVERSAL');
    const transfer = await lockedTransfer(client, auth.tenantId, transferId);
    if (transfer.status !== 'EXECUTED') fail(409, 'ACCOUNT_TRANSFER_REVERSAL_ORIGINAL_INVALID', 'Solo se revierte una transferencia ejecutada.');
    const live = await client.query(`SELECT 1 FROM customer_account_transfer_reversals WHERE tenant_id=$1 AND transfer_id=$2
        AND status IN ('PENDING','APPROVED','EXECUTED','REVIEW_REQUIRED')`, [auth.tenantId, transferId]);
    if (live.rowCount) fail(409, 'ACCOUNT_TRANSFER_ALREADY_REVERSED', 'La transferencia ya tiene un reverso en curso o ejecutado.');
    await lockAccounts(client, auth.tenantId, [transfer.origin_account_id, transfer.destination_account_id]);
    const origin = await readAccount(client, auth.tenantId, transfer.origin_account_id);
    const destination = await readAccount(client, auth.tenantId, transfer.destination_account_id);
    let reviewReason: string | null = null;
    if (!['ACTIVE', 'SUSPENDED'].includes(origin.status)) reviewReason = 'ORIGIN_NOT_OPERABLE';
    else if (destination.status !== 'ACTIVE') reviewReason = 'DESTINATION_NOT_OPERABLE';
    else if (destination.restriction === 'NO_DEBITS' || destination.restriction === 'TOTAL') reviewReason = 'DESTINATION_RESTRICTED';
    else if (minor(await availableFor(client, auth.tenantId, destination.id, null)) < minor(transfer.amount)) {
      reviewReason = 'DESTINATION_FUNDS_INSUFFICIENT';
    }
    const reversalId = randomUUID();
    const expiry = await client.query<{ expires_at: string }>(`SELECT to_char(least(CURRENT_TIMESTAMP + interval '8 hours',
          ((CURRENT_TIMESTAMP AT TIME ZONE o.timezone)::date + 1)::timestamp AT TIME ZONE o.timezone) AT TIME ZONE 'UTC',
          'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS expires_at FROM financial_organizations_177 o WHERE o.id=$1`, [auth.tenantId]);
    const expiresAt = expiry.rows[0]!.expires_at;
    const holdId = reviewReason ? null : (await reserveFunds(client, {
      tenantId: auth.tenantId, accountId: destination.id, amount: transfer.amount, currency: transfer.currency, actorId: auth.userId,
      reason: `Reserva del reverso de la transferencia recibida en la cuenta ${destination.account_number}.`,
      sourceModule: 'accounts', sourceType: 'customer_account_transfer_reversal', sourceId: reversalId, expiresAt,
      idempotencyKey: reversalId
    })).id;
    await client.query(`INSERT INTO customer_account_transfer_reversals(id,tenant_id,transfer_id,origin_account_id,destination_account_id,
        currency,amount,status,reason,evidence,review_reason,hold_id,expires_at,requested_by,idempotency_key,request_fingerprint)
      VALUES($1,$2,$3,$4,$5,$6,$7::numeric,$8,$9,$10,$11,$12,$13::timestamptz,$14,$15,$16)`,
    [reversalId, auth.tenantId, transferId, transfer.origin_account_id, transfer.destination_account_id, transfer.currency,
      transfer.amount, reviewReason ? 'REVIEW_REQUIRED' : 'PENDING', data.reason, data.evidence, reviewReason, holdId, expiresAt,
      auth.userId, data.idempotencyKey, print]);
    await audit(client, auth.tenantId, auth.userId,
      reviewReason ? 'ACCOUNT_TRANSFER_REVERSAL_REGULARIZATION_REQUIRED' : 'ACCOUNT_TRANSFER_REVERSAL_REQUESTED',
      'customer-account', transfer.origin_account_id,
      { transferId, reversalId, amount: transfer.amount, currency: transfer.currency, holdId, reviewReason });
    return { id: reversalId, replayed: false };
  });
  return { replayed: outcome.replayed,
    ...await repository.withTenant(auth.tenantId, client => reversalById(client, auth, outcome.id)) };
}

/**
 * Aprobar un reverso: otra persona, con todas las condiciones revalidadas.
 * Compensa ambos movimientos (débito del destino que consume su reserva,
 * crédito del origen) con el asiento inverso del hecho original, en una sola
 * transacción. Si el destino ya no tiene los fondos, no se aprueba.
 */
export async function approveTransferReversal(req: Request) {
  const auth = authOf(req), data = transferDecisionSchema.parse(req.body), reversalId = String(req.params.reversalId);
  await expireDue(auth.tenantId);
  const accounts = await reversalAccounts(auth.tenantId, reversalId);
  await assertBothAllowed(req, accounts.origin, accounts.destination, 'TRANSFER_REVERSAL_APPROVAL');
  await repository.withTenant(auth.tenantId, async client => {
    await assertCommercialAccess(client, auth.tenantId, 'REVERSAL');
    const row = await lockedReversal(client, auth.tenantId, reversalId);
    assertPending(row, ['PENDING']);
    assertVersion(row, data.version);
    if (row.requested_by === auth.userId) {
      fail(403, 'ACCOUNT_TRANSFER_SELF_APPROVAL', 'Quien solicita un reverso no puede aprobarlo: corresponde a otra persona.');
    }
    const transfer = await lockedTransfer(client, auth.tenantId, row.transfer_id);
    const today = await companyToday(client, auth.tenantId);
    await lockOpenPeriod(client, auth.tenantId, today);
    await lockAccounts(client, auth.tenantId, [row.origin_account_id, row.destination_account_id]);
    const origin = await readAccount(client, auth.tenantId, row.origin_account_id);
    const destination = await readAccount(client, auth.tenantId, row.destination_account_id);
    for (const account of [origin, destination]) {
      if (!await classAuthorized(client, auth.tenantId, account.regulatory_class)) {
        fail(409, 'ACCOUNT_AUTHORIZATION_REQUIRED', 'La institución tiene bloqueadas las nuevas operaciones de este tipo.');
      }
    }
    if (minor(await availableFor(client, auth.tenantId, destination.id, row.hold_id)) < minor(row.amount)) {
      fail(422, 'ACCOUNT_INSUFFICIENT_FUNDS', 'La cuenta de destino ya no tiene los fondos para revertir: rechaza y registra la incidencia.');
    }
    await client.query(`UPDATE customer_account_transfer_reversals SET status='APPROVED', decided_by=$3, decision_reason=$4,
        version=version+1 WHERE tenant_id=$1 AND id=$2`, [auth.tenantId, reversalId, auth.userId, data.reason]);
    const inverse = await reverseAccountingEvent(client, { tenantId: auth.tenantId, operationType: 'CUSTOMER_ACCOUNT_TRANSFER',
      sourceType: 'customer_account_transfer', sourceId: transfer.id, actorId: auth.userId, reason: row.reason, operationalDate: today });
    if (!inverse.reversed || !inverse.reversalEventId || !inverse.reversalEntryId) {
      fail(409, 'ACCOUNT_TRANSFER_REVERSAL_NOT_POSTED', 'La transferencia original no admite este reverso.');
    }
    const voucherNumber = await allocateCommercialNumber(client, auth.tenantId, 'ACCOUNT_VOUCHER', today);
    const originalVoucher = await client.query<{ voucher_number: string }>(`SELECT voucher_number FROM customer_account_transfer_vouchers
        WHERE tenant_id=$1 AND transfer_id=$2 AND document_type='ACCOUNT_TRANSFER'`, [auth.tenantId, transfer.id]);
    const original = originalVoucher.rows[0]?.voucher_number ?? null;
    const common = {
      tenantId: auth.tenantId, amount: row.amount, currency: row.currency, operationalDate: today, actorId: auth.userId,
      sourceModule: 'accounts', sourceType: 'customer_account_transfer_reversal', sourceId: reversalId,
      description: row.reason.slice(0, 500), correlationId: transfer.id, accountingEventId: inverse.reversalEventId
    };
    const debit = await postMovement(client, {
      ...common, accountId: destination.id, movementType: 'TRANSFER_IN', direction: 'DEBIT', idempotencyKey: reversalId,
      reversalOf: transfer.credit_movement_id, consumedHoldId: row.hold_id,
      documentReferences: [{ kind: 'ACCOUNT_VOUCHER', reference: voucherNumber },
        { kind: 'TRANSFER_COUNTERPART', reference: maskAccountNumber(origin.account_number) }]
    });
    const credit = await postMovement(client, {
      ...common, accountId: origin.id, movementType: 'TRANSFER_OUT', direction: 'CREDIT',
      idempotencyKey: derivedUuid(`${reversalId}:credit`), reversalOf: transfer.debit_movement_id,
      documentReferences: [{ kind: 'ACCOUNT_VOUCHER', reference: voucherNumber },
        { kind: 'TRANSFER_COUNTERPART', reference: maskAccountNumber(destination.account_number) }]
    });
    await client.query(`UPDATE customer_account_transfer_reversals SET status='EXECUTED', executed_by=$3, operational_date=$4::date,
        accounting_event_id=$5, journal_entry_id=$6, debit_movement_id=$7, credit_movement_id=$8, version=version+1
      WHERE tenant_id=$1 AND id=$2`,
    [auth.tenantId, reversalId, auth.userId, today, inverse.reversalEventId, inverse.reversalEntryId, debit.id, credit.id]);
    await issueVoucher(client, { tenantId: auth.tenantId, documentType: 'ACCOUNT_TRANSFER_REVERSAL', voucherNumber,
      transferId: transfer.id, reversalId, origin, destination, amount: row.amount, operationalDate: today, actorId: auth.userId,
      concept: transfer.concept, journalEntryId: inverse.reversalEntryId, reason: row.reason, originalVoucherNumber: original });
    const meta = { transferId: transfer.id, reversalId, amount: row.amount, currency: row.currency, voucherNumber,
      accountingEventId: inverse.reversalEventId, journalEntryId: inverse.reversalEntryId, requestedBy: row.requested_by };
    await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_TRANSFER_REVERSED', 'customer-account', origin.id,
      { ...meta, accountMovementId: credit.id });
    await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_TRANSFER_REVERSED', 'customer-account', destination.id,
      { ...meta, accountMovementId: debit.id });
  });
  return repository.withTenant(auth.tenantId, client => reversalById(client, auth, reversalId));
}

async function closeReversal(req: Request, action: 'reject' | 'cancel') {
  const auth = authOf(req), data = transferRejectSchema.parse(req.body), reversalId = String(req.params.reversalId);
  await expireDue(auth.tenantId);
  const accounts = await reversalAccounts(auth.tenantId, reversalId);
  await assertBothAllowed(req, accounts.origin, accounts.destination,
    action === 'reject' ? 'TRANSFER_REVERSAL_REJECTION' : 'TRANSFER_REVERSAL_CANCELLATION');
  await repository.withTenant(auth.tenantId, async client => {
    const row = await lockedReversal(client, auth.tenantId, reversalId);
    if (action === 'reject') {
      assertPending(row, ['PENDING']);
      if (row.requested_by === auth.userId) {
        fail(403, 'ACCOUNT_TRANSFER_SELF_APPROVAL', 'Quien solicita un reverso no puede rechazarlo: puede cancelarlo.');
      }
    } else {
      if (row.status !== 'REVIEW_REQUIRED') assertPending(row, ['PENDING']);
      if (row.requested_by !== auth.userId) {
        fail(403, 'ACCOUNT_TRANSFER_CANCEL_FORBIDDEN', 'Solo quien solicitó el reverso puede cancelarlo; otra persona lo rechaza.');
      }
    }
    assertVersion(row, data.version);
    if (row.hold_id) {
      await releaseReserve(client, { tenantId: auth.tenantId, holdId: row.hold_id, actorId: auth.userId,
        reason: `Reverso ${action === 'reject' ? 'rechazado' : 'cancelado'}: ${data.reason}` });
    }
    await client.query(action === 'reject'
      ? `UPDATE customer_account_transfer_reversals SET status='REJECTED', decided_by=$3, decision_reason=$4, version=version+1
          WHERE tenant_id=$1 AND id=$2`
      : `UPDATE customer_account_transfer_reversals SET status='CANCELLED', closed_by=$3, close_reason=$4, version=version+1
          WHERE tenant_id=$1 AND id=$2`, [auth.tenantId, reversalId, auth.userId, data.reason]);
    await audit(client, auth.tenantId, auth.userId,
      action === 'reject' ? 'ACCOUNT_TRANSFER_REVERSAL_REJECTED' : 'ACCOUNT_TRANSFER_REVERSAL_CANCELLED',
      'customer-account', row.origin_account_id,
      { transferId: row.transfer_id, reversalId, amount: row.amount, currency: row.currency, reason: data.reason });
  });
  return repository.withTenant(auth.tenantId, client => reversalById(client, auth, reversalId));
}

export const rejectTransferReversal = (req: Request) => closeReversal(req, 'reject');
export const cancelTransferReversal = (req: Request) => closeReversal(req, 'cancel');

/** Bandeja de reversos: pendientes de decidir e incidencias abiertas. */
export async function pendingTransferReversals(req: Request) {
  const auth = authOf(req), filters = transferReversalListSchema.parse(req.query ?? {});
  return repository.withTenant(auth.tenantId, async client => {
    const values: unknown[] = [auth.tenantId];
    let where = `r.tenant_id=$1 AND ((r.status='PENDING' AND r.expires_at > CURRENT_TIMESTAMP) OR r.status='REVIEW_REQUIRED')`;
    if (filters.status) { values.push(filters.status); where = `r.tenant_id=$1 AND r.status=$2`; }
    // En el reverso el dinero sale de la cuenta de destino.
    if (assignedPortfolioOnly(req)) { values.push(auth.userId); where += ` AND ${ACCOUNT_IN_PORTFOLIO_SQL('da', `$${values.length}`)}`; }
    const total = await client.query<{ total: number }>(`SELECT count(*)::int AS total ${reversalJoins} WHERE ${where}`, values);
    const rows = await client.query(`SELECT ${reversalColumns} ${reversalJoins} WHERE ${where}
        ORDER BY r.requested_at, r.id LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
    [...values, filters.pageSize, (filters.page - 1) * filters.pageSize]);
    return { items: rows.rows.map(row => presentReversal(row, auth)), total: total.rows[0]!.total, page: filters.page, pageSize: filters.pageSize };
  });
}

export async function transferReversalDetail(req: Request) {
  const auth = authOf(req);
  return repository.withTenant(auth.tenantId, client => reversalById(client, auth, String(req.params.reversalId)));
}

export async function transferReversalVoucher(req: Request) {
  const auth = authOf(req), reversalId = String(req.params.reversalId);
  return repository.withTenant(auth.tenantId, async client => {
    const reversal = await reversalById(client, auth, reversalId);
    const voucher = await client.query<{ id: string; voucherNumber: string; snapshot: unknown; snapshotSha256: string; issuedAt: string }>(
      `SELECT id, voucher_number AS "voucherNumber", snapshot, snapshot_sha256 AS "snapshotSha256", issued_at AS "issuedAt"
         FROM customer_account_transfer_vouchers WHERE tenant_id=$1 AND reversal_id=$2`, [auth.tenantId, reversalId]);
    const row = voucher.rows[0];
    if (!row) fail(404, 'ACCOUNT_VOUCHER_NOT_FOUND', 'Comprobante no encontrado.');
    await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_VOUCHER_REPRINTED', 'customer-account-voucher', row.id,
      { transferId: (reversal as Record<string, unknown>).transferId, reversalId, voucherNumber: row.voucherNumber });
    return row;
  });
}
