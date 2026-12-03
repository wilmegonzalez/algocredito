import { randomUUID } from 'node:crypto';
import { authorize, companyHolder, requireInstruction, type BusinessInstruction } from '../business-savings/business-savings-operations.js';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { accountsRepository as repository } from './accounts.repository.js';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { authOf } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { assertCommercialAccess, fail } from './account-gates.js';
import { assertDecisionAllowed, closeAccountInTransaction } from './accounts.service.js';
import { balanceSnapshot } from './account-ledger.service.js';
import * as withdrawals from './account-withdrawal.service.js';
import * as transfers from './account-transfer.service.js';
import { pendingInterestUntilYesterday, settleInterestInTransaction } from './account-interest.service.js';
import { executionFingerprint, withdrawalFingerprint } from './account-withdrawal.rules.js';
import { transferFingerprint } from './account-transfer.rules.js';
import {
  closingCancelSchema, closingCompleteSchema, closingCreateSchema, closingFingerprint, derivedKey, type ClosingCreate
} from './account-closing.rules.js';

/**
 * Cierre de una cuenta con saldo en un paso (187).
 *
 * 1. Liquida los intereses pendientes hasta ayer (liquidación anticipada de 173, en su
 *    propia transacción: si lo siguiente falla, el interés ya acreditado es del titular).
 * 2. En una sola transacción: abre el cierre (PROCESSING, que deja de exigir el saldo
 *    mínimo solo para esta operación), entrega todo el saldo con un retiro en caja o una
 *    transferencia a otra cuenta del titular y cierra la cuenta.
 * 3. Si el importe alcanza el umbral de doble control, la entrega es la solicitud de
 *    siempre: queda reservado todo el saldo y el cierre PENDING; otra persona la aprueba
 *    en su bandeja y después se completa (el cajero entrega y cierra; la transferencia ya
 *    se ejecutó al aprobarse y solo falta cerrar).
 *
 * Se reutilizan el retiro y la transferencia existentes con todas sus reglas: titular,
 * autorización, límites, Caja, contabilidad, comprobantes, segregación y auditoría.
 */

interface ClosingRow {
  id: string; account_id: string; method: 'CASH' | 'TRANSFER' | 'NONE'; destination_account_id: string | null;
  amount: string; currency: string; requires_approval: boolean; status: string; withdrawal_id: string | null;
  transfer_id: string | null; hold_id: string | null; reason: string; requested_by: string; version: number;
  request_fingerprint: string;
}

const CLOSING_FIELDS = `c.id, c.account_id AS "accountId", a.account_number AS "accountNumber", c.method,
  c.destination_account_id AS "destinationAccountId", d.account_number AS "destinationAccountNumber",
  c.amount::text AS amount, c.currency, c.requires_approval AS "requiresApproval", c.status,
  c.withdrawal_id AS "withdrawalId", w.status AS "withdrawalStatus", w.version AS "withdrawalVersion",
  w.decided_by AS "withdrawalDecidedBy", (w.expires_at IS NOT NULL AND w.expires_at <= CURRENT_TIMESTAMP) AS "withdrawalExpired",
  c.transfer_id AS "transferId", t.status AS "transferStatus",
  (t.expires_at IS NOT NULL AND t.expires_at <= CURRENT_TIMESTAMP) AS "transferExpired",
  c.interest_posting_id AS "interestPostingId", c.reason, c.requested_by AS "requestedBy", ru.name AS "requestedByName",
  c.requested_at AS "requestedAt", c.completed_by AS "completedBy", c.completed_at AS "completedAt",
  c.cancelled_at AS "cancelledAt", c.cancel_reason AS "cancelReason", c.version`;
const CLOSING_FROM = `customer_account_closings c
  JOIN customer_accounts a ON a.tenant_id = c.tenant_id AND a.id = c.account_id
  LEFT JOIN customer_accounts d ON d.tenant_id = c.tenant_id AND d.id = c.destination_account_id
  LEFT JOIN customer_account_withdrawals w ON w.tenant_id = c.tenant_id AND w.id = c.withdrawal_id
  LEFT JOIN customer_account_transfers t ON t.tenant_id = c.tenant_id AND t.id = c.transfer_id
  LEFT JOIN users ru ON ru.id = c.requested_by`;

type ClosingView = Record<string, unknown> & {
  id: string; accountId: string; status: string; method: string; withdrawalStatus: string | null; transferStatus: string | null;
  withdrawalExpired: boolean; transferExpired: boolean; withdrawalDecidedBy: string | null; requestedBy: string;
};

/** En qué punto está un cierre pendiente: lo decide su solicitud de entrega. */
function stageOf(row: ClosingView) {
  if (row.status !== 'PENDING') return row.status;
  if (row.method === 'CASH') {
    if (row.withdrawalStatus === 'EXECUTED') return 'READY_TO_CLOSE';
    if (row.withdrawalExpired) return 'DELIVERY_ENDED';
    if (row.withdrawalStatus === 'PENDING_APPROVAL') return 'AWAITING_APPROVAL';
    if (row.withdrawalStatus === 'APPROVED') return 'READY_TO_DELIVER';
    return 'DELIVERY_ENDED';
  }
  if (row.transferStatus === 'EXECUTED') return 'READY_TO_CLOSE';
  if (row.transferExpired) return 'DELIVERY_ENDED';
  if (row.transferStatus === 'PENDING' || row.transferStatus === 'APPROVED') return 'AWAITING_APPROVAL';
  return 'DELIVERY_ENDED';
}

function presentClosing(row: ClosingView, auth: ReturnType<typeof authOf>) {
  const stage = stageOf(row);
  const manage = hasPermission(auth, 'accounts.manage');
  const { withdrawalDecidedBy, ...rest } = row;
  return {
    ...rest,
    stage,
    capabilities: {
      canComplete: manage && (stage === 'READY_TO_CLOSE' || (stage === 'READY_TO_DELIVER'
        && hasPermission(auth, 'accounts.withdrawals.execute') && withdrawalDecidedBy !== auth.userId)),
      canCancel: manage && stage === 'DELIVERY_ENDED',
      approverCannotDeliver: stage === 'READY_TO_DELIVER' && withdrawalDecidedBy === auth.userId
    }
  };
}

async function closingView(client: PoolClient, auth: ReturnType<typeof authOf>, where: string, params: unknown[]) {
  const result = await client.query<ClosingView>(`SELECT ${CLOSING_FIELDS} FROM ${CLOSING_FROM} WHERE c.tenant_id=$1 AND ${where}
    ORDER BY c.requested_at DESC LIMIT 1`, [auth.tenantId, ...params]);
  return result.rows[0] ? presentClosing(result.rows[0], auth) : null;
}

async function closingById(client: PoolClient, auth: ReturnType<typeof authOf>, closingId: string) {
  const view = await closingView(client, auth, 'c.id=$2', [closingId]);
  if (!view) fail(404, 'ACCOUNT_CLOSING_NOT_FOUND', 'Cierre no encontrado.');
  return view;
}

async function lockedClosing(client: PoolClient, tenantId: string, closingId: string): Promise<ClosingRow> {
  const result = await client.query<ClosingRow>(`SELECT id, account_id, method, destination_account_id, amount::text AS amount,
      currency, requires_approval, status, withdrawal_id, transfer_id, hold_id, reason, requested_by, version, request_fingerprint
    FROM customer_account_closings WHERE tenant_id=$1 AND id=$2 FOR UPDATE`, [tenantId, closingId]);
  const row = result.rows[0];
  if (!row) fail(404, 'ACCOUNT_CLOSING_NOT_FOUND', 'Cierre no encontrado.');
  return row;
}

function minor(text: string) {
  const [whole, fraction = ''] = text.split('.');
  return BigInt(whole || '0') * 100n + BigInt(fraction.padEnd(2, '0').slice(0, 2));
}
function moneyText(value: bigint) {
  return `${value / 100n}.${(value % 100n).toString().padStart(2, '0')}`;
}

/** Lo que el formulario necesita para preparar el cierre; no escribe nada. */
export async function closingContext(req: Request) {
  const auth = authOf(req), accountId = String(req.params.accountId);
  return repository.withTenant(auth.tenantId, async client => {
    const account = await withdrawals.readAccount(client, auth.tenantId, accountId);
    const transferAccount = await transfers.readAccount(client, auth.tenantId, accountId);
    const balance = await balanceSnapshot(client, auth.tenantId, accountId);
    const minimum = await client.query<{ minimum: string | null; version: number }>(`SELECT v.min_balance::text AS minimum, a.version
        FROM customer_accounts a JOIN account_product_versions v ON v.tenant_id=a.tenant_id AND v.id=a.product_version_id
       WHERE a.tenant_id=$1 AND a.id=$2`, [auth.tenantId, accountId]);
    const interest = account.status === 'ACTIVE' ? await pendingInterestUntilYesterday(client, auth.tenantId, accountId) : '0.00';
    const expected = moneyText(minor(balance.ledgerBalance) + minor(interest));
    const holds = await client.query(`SELECT h.id, h.kind, h.amount::text AS amount, h.reason, h.source_type AS "sourceType",
        h.expires_at AS "expiresAt" FROM customer_account_holds h
       WHERE h.tenant_id=$1 AND h.account_id=$2 AND h.status='ACTIVE' AND (h.expires_at IS NULL OR h.expires_at > CURRENT_TIMESTAMP)
       ORDER BY h.created_at`, [auth.tenantId, accountId]);
    const destinations = await client.query(`SELECT d.id, d.account_number AS "accountNumber", v.name AS "productName"
        FROM customer_accounts d
        JOIN account_product_versions v ON v.tenant_id=d.tenant_id AND v.id=d.product_version_id
        JOIN customer_account_parties p ON p.tenant_id=d.tenant_id AND p.account_id=d.id AND p.role='PRIMARY_HOLDER' AND p.valid_until IS NULL
       WHERE d.tenant_id=$1 AND d.id<>$2 AND d.status='ACTIVE' AND d.restriction NOT IN ('NO_CREDITS','TOTAL')
         AND d.branch_id=$3 AND d.currency=$4 AND v.transfers_enabled AND p.client_id=$5
       ORDER BY d.account_number`, [auth.tenantId, accountId, account.branch_id, account.currency, account.holder_client_id]);
    const cashApproval = withdrawals.requiresApproval(account, expected);
    const transferApproval = transfers.requiresApproval(transferAccount, expected);
    const blockers: string[] = [];
    if (account.status !== 'ACTIVE') blockers.push('Solo una cuenta activa entrega su saldo: reactívala antes de cerrarla.');
    if (account.restriction === 'NO_DEBITS' || account.restriction === 'TOTAL') {
      blockers.push('La restricción vigente de la cuenta no permite débitos.');
    }
    if (holds.rows.length) blockers.push('Hay retenciones o reservas activas: libéralas, o decide o cancela sus solicitudes, antes de cerrar.');
    return {
      accountId, accountNumber: account.account_number, version: minimum.rows[0]!.version, status: account.status,
      restriction: account.restriction, currency: account.currency, holderClientId: account.holder_client_id,
      ledgerBalance: balance.ledgerBalance, heldBalance: balance.heldBalance, minimumBalance: minimum.rows[0]!.minimum,
      pendingInterest: interest, expectedAmount: expected,
      holds: holds.rows,
      blockers,
      cash: {
        allowed: hasPermission(auth, 'accounts.withdrawals.request'),
        canDeliver: hasPermission(auth, 'accounts.withdrawals.execute'),
        requiresApproval: cashApproval, approvalThreshold: account.dual_control_threshold,
        maxPerOperation: account.max_withdrawal_per_operation, maxPerDay: account.max_withdrawal_per_day
      },
      transfer: {
        allowed: hasPermission(auth, 'accounts.transfers.create'), enabled: transferAccount.transfers_enabled,
        canExecute: hasPermission(auth, 'accounts.transfers.execute'),
        requiresApproval: transferApproval, approvalThreshold: transferAccount.transfer_approval_threshold,
        maxPerOperation: transferAccount.max_transfer_per_operation, destinations: destinations.rows
      },
      openClosing: await closingView(client, auth, `c.account_id=$2 AND c.status='PENDING'`, [accountId])
    };
  });
}

export async function accountClosings(req: Request) {
  const auth = authOf(req), accountId = String(req.params.accountId);
  return repository.withTenant(auth.tenantId, async client => {
    const result = await client.query<ClosingView>(`SELECT ${CLOSING_FIELDS} FROM ${CLOSING_FROM}
      WHERE c.tenant_id=$1 AND c.account_id=$2 ORDER BY c.requested_at DESC LIMIT 20`, [auth.tenantId, accountId]);
    return { items: result.rows.map(row => presentClosing(row, auth)) };
  });
}

export async function closingDetail(req: Request) {
  const auth = authOf(req);
  return repository.withTenant(auth.tenantId, client => closingById(client, auth, String(req.params.closingId)));
}

async function lockedKey(client: PoolClient, tenantId: string, key: string) {
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 187))', [`${tenantId}:closing:${key}`]);
  const existing = await client.query<{ id: string; request_fingerprint: string; account_id: string }>(
    'SELECT id, request_fingerprint, account_id FROM customer_account_closings WHERE tenant_id=$1 AND idempotency_key=$2',
    [tenantId, key]);
  return existing.rows[0];
}

function assertSame(existing: { request_fingerprint: string; account_id: string }, print: string, accountId: string) {
  if (existing.request_fingerprint !== print || existing.account_id !== accountId) {
    fail(409, 'IDEMPOTENCY_CONFLICT', 'Esa clave ya se usó para otro cierre.');
  }
}

/** Liquidación de intereses previa, en su propia transacción y con clave derivada del cierre. */
async function settleInterestFirst(auth: ReturnType<typeof authOf>, accountId: string, data: ClosingCreate) {
  const key = derivedKey(`${auth.tenantId}:closing-interest:${data.idempotencyKey}`);
  return repository.withTenant(auth.tenantId, async client => {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 173))', [`${auth.tenantId}:interest-settle:${key}`]);
    const replay = await client.query<{ metadata: { postingId: string } }>(`SELECT metadata FROM audit_logs WHERE tenant_id=$1
        AND action='ACCOUNT_INTEREST_SETTLED' AND metadata->>'idempotencyKey' = $2 LIMIT 1`, [auth.tenantId, key]);
    if (replay.rows[0]) return replay.rows[0].metadata.postingId;
    const status = await client.query<{ status: string }>('SELECT status FROM customer_accounts WHERE tenant_id=$1 AND id=$2',
      [auth.tenantId, accountId]);
    if (status.rows[0]?.status !== 'ACTIVE') return null;
    if (minor(await pendingInterestUntilYesterday(client, auth.tenantId, accountId)) === 0n) return null;
    const settled = await settleInterestInTransaction(client, auth, accountId,
      { reason: `Liquidación al cerrar la cuenta: ${data.reason}`.slice(0, 1000), idempotencyKey: key });
    return settled.postingId;
  });
}

/**
 * Un cierre pendiente cuya solicitud de entrega ya no sigue viva (rechazada, cancelada o
 * vencida) se cancela al pedir otro; uno vivo o con la entrega hecha impide pedir otro.
 */
async function releaseStaleClosing(client: PoolClient, auth: ReturnType<typeof authOf>, accountId: string) {
  const open = await closingView(client, auth, `c.account_id=$2 AND c.status='PENDING'`, [accountId]);
  if (!open) return;
  if (open.stage !== 'DELIVERY_ENDED') {
    fail(409, 'ACCOUNT_CLOSING_ALREADY_OPEN', open.stage === 'AWAITING_APPROVAL'
      ? 'La cuenta ya tiene un cierre pendiente de aprobación.'
      : 'La cuenta ya tiene un cierre pendiente: complétalo.');
  }
  await client.query(`UPDATE customer_account_closings SET status='CANCELLED', cancelled_by=$3,
      cancel_reason='Su solicitud de entrega ya no estaba vigente; se pidió un cierre nuevo.', version=version+1
    WHERE tenant_id=$1 AND id=$2`, [auth.tenantId, open.id, auth.userId]);
  await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_CLOSING_CANCELLED', 'customer-account', accountId,
    { closingId: open.id, reason: 'DELIVERY_ENDED' });
}

/** Pedir el cierre: liquida intereses, entrega el saldo (o lo solicita) y cierra. */
export async function createClosing(req: Request) {
  const auth = authOf(req), data = closingCreateSchema.parse(req.body), accountId = String(req.params.accountId);
  if (data.destinationAccountId === accountId) fail(422, 'ACCOUNT_TRANSFER_SAME_ACCOUNT', 'El origen y el destino deben ser cuentas distintas.');
  const print = closingFingerprint(accountId, auth.userId, data);
  const replay = await repository.withTenant(auth.tenantId, async client => {
    const existing = await lockedKey(client, auth.tenantId, data.idempotencyKey);
    if (!existing) return null;
    assertSame(existing, print, accountId);
    return existing.id;
  });
  if (replay) return { replayed: true, ...await repository.withTenant(auth.tenantId, client => closingById(client, auth, replay)) };
  if (data.method === 'CASH' && !hasPermission(auth, 'accounts.withdrawals.request')) {
    fail(403, 'ACCOUNT_CLOSING_CASH_FORBIDDEN', 'Entregar el saldo en efectivo requiere el permiso de solicitar retiros.');
  }
  if (data.method === 'TRANSFER' && !hasPermission(auth, 'accounts.transfers.create')) {
    fail(403, 'ACCOUNT_CLOSING_TRANSFER_FORBIDDEN', 'Entregar el saldo a otra cuenta requiere el permiso de transferir.');
  }
  await assertDecisionAllowed(req, accountId, 'CLOSE');
  await assertDecisionAllowed(req, accountId, data.method === 'CASH' ? 'WITHDRAWAL' : 'TRANSFER');
  if (data.destinationAccountId) await assertDecisionAllowed(req, data.destinationAccountId, 'TRANSFER');
  await repository.withTenant(auth.tenantId, async client => {
    await assertCommercialAccess(client, auth.tenantId, 'CLOSURE');
    await releaseStaleClosing(client, auth, accountId);
  });
  const interestPostingId = await settleInterestFirst(auth, accountId, data);

  const closingId = await repository.withTenant(auth.tenantId, async client => {
    const existing = await lockedKey(client, auth.tenantId, data.idempotencyKey);
    if (existing) { assertSame(existing, print, accountId); return existing.id; }
    await assertCommercialAccess(client, auth.tenantId, 'CLOSURE');
    const current = await client.query<{ version: number; status: string }>(
      'SELECT version, status FROM customer_accounts WHERE tenant_id=$1 AND id=$2', [auth.tenantId, accountId]);
    if (!current.rows[0]) fail(404, 'ACCOUNT_NOT_FOUND', 'Cuenta no encontrada.');
    if (current.rows[0].status !== 'ACTIVE') fail(409, 'ACCOUNT_NOT_OPERABLE', 'Solo una cuenta activa entrega su saldo: reactívala antes de cerrarla.');
    const balance = await balanceSnapshot(client, auth.tenantId, accountId);
    if (balance.heldBalance !== null && minor(balance.heldBalance) > 0n) {
      fail(409, 'ACCOUNT_CLOSE_HOLDS_ACTIVE', 'Hay retenciones o reservas activas: libéralas, o decide o cancela sus solicitudes, antes de cerrar.');
    }
    const amount = balance.ledgerBalance;
    // La versión cambia al liquidar intereses; la intención la fija el importe esperado.
    if (minor(amount) !== minor(data.expectedAmount)) {
      fail(409, 'ACCOUNT_CLOSING_BALANCE_CHANGED', `El saldo de la cuenta cambió (${amount}): revisa el cierre y vuelve a confirmarlo.`);
    }
    const id = randomUUID();
    const zero = minor(amount) === 0n;
    const method = zero ? 'NONE' : data.method;
    let requiresApproval = false;
    // K5-B: una empresa cierra con el acto expreso ACCOUNT_CLOSE de sus firmantes y, si devuelve fondos,
    // siempre con aprobación de otra persona.
    const company = await companyHolder(client, auth.tenantId, accountId);
    const instruction = company ? requireInstruction(data.businessInstruction) : null;
    let withdrawalAccount: withdrawals.WithdrawalAccount | null = null;
    let origin: transfers.TransferAccount | null = null, destination: transfers.TransferAccount | null = null;
    if (!zero && method === 'CASH') {
      withdrawalAccount = await withdrawals.readAccount(client, auth.tenantId, accountId);
      await withdrawals.assertWithdrawable(client, auth.tenantId, withdrawalAccount, data.holderClientId, amount);
      requiresApproval = !!company || withdrawals.requiresApproval(withdrawalAccount, amount);
    } else if (!zero && method === 'TRANSFER') {
      origin = await transfers.readAccount(client, auth.tenantId, accountId);
      destination = await transfers.readAccount(client, auth.tenantId, data.destinationAccountId!);
      if (!origin.holder_client_id || destination.holder_client_id !== origin.holder_client_id) {
        fail(422, 'ACCOUNT_CLOSING_DESTINATION_NOT_HOLDER', 'El saldo solo se transfiere a otra cuenta del mismo titular.');
      }
      await transfers.assertTransferable(client, auth.tenantId, origin, destination, data.holderClientId, amount);
      requiresApproval = !!company || transfers.requiresApproval(origin, amount);
    }
    const account = withdrawalAccount ?? origin ?? await withdrawals.readAccount(client, auth.tenantId, accountId);
    await client.query(`INSERT INTO customer_account_closings(id,tenant_id,account_id,branch_id,currency,method,
        destination_account_id,amount,requires_approval,status,interest_posting_id,reason,idempotency_key,request_fingerprint,requested_by)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8::numeric,$9,'PROCESSING',$10,$11,$12,$13,$14)`,
    [id, auth.tenantId, accountId, account.branch_id, account.currency, method, method === 'TRANSFER' ? data.destinationAccountId : null,
      amount, requiresApproval, interestPostingId, data.reason, data.idempotencyKey, print, auth.userId]);
    if (company) {
      await authorize(client, { tenantId: auth.tenantId, actorId: auth.userId, accountId, clientId: company, act: 'ACCOUNT_CLOSE',
        stage: 'REQUEST', operationRef: `closing:${id}`, operationFingerprint: print, amount, currency: account.currency,
        destinationAccountId: method === 'TRANSFER' ? data.destinationAccountId : null, instruction });
    }

    let withdrawalId: string | null = null, transferId: string | null = null;
    if (method === 'CASH') {
      withdrawalId = randomUUID();
      const request = { holderClientId: data.holderClientId, amount, description: 'Entrega del saldo al cerrar la cuenta.',
        idempotencyKey: derivedKey(`${auth.tenantId}:closing-withdrawal:${data.idempotencyKey}`),
        cashSessionId: requiresApproval ? null : data.cashSessionId, deliveredLines: requiresApproval ? [] : data.deliveredLines,
        businessInstruction: instruction };
      const wprint = withdrawalFingerprint(accountId, auth.userId, request);
      if (requiresApproval) await withdrawals.requestApproval(client, auth, withdrawalAccount!, request, withdrawalId, wprint, 'ACCOUNT_CLOSE');
      else await withdrawals.withdrawDirect(client, auth, withdrawalAccount!, request, withdrawalId, wprint, 'ACCOUNT_CLOSE');
    } else if (method === 'TRANSFER') {
      transferId = randomUUID();
      const request = { holderClientId: data.holderClientId, destinationAccountId: data.destinationAccountId!, amount,
        concept: 'Traspaso del saldo al cerrar la cuenta.',
        idempotencyKey: derivedKey(`${auth.tenantId}:closing-transfer:${data.idempotencyKey}`), businessInstruction: instruction };
      const tprint = transferFingerprint(accountId, auth.userId, request);
      if (requiresApproval) await transfers.requestApproval(client, auth, origin!, destination!, request, transferId, tprint, 'ACCOUNT_CLOSE');
      else await transfers.transferDirect(client, auth, origin!, destination!, request, transferId, tprint, 'ACCOUNT_CLOSE');
    }
    if (requiresApproval) {
      const hold = await client.query<{ hold_id: string }>(method === 'CASH'
        ? 'SELECT hold_id FROM customer_account_withdrawals WHERE tenant_id=$1 AND id=$2'
        : 'SELECT hold_id FROM customer_account_transfers WHERE tenant_id=$1 AND id=$2', [auth.tenantId, withdrawalId ?? transferId]);
      await client.query(`UPDATE customer_account_closings SET status='PENDING', withdrawal_id=$3, transfer_id=$4, hold_id=$5,
          version=version+1 WHERE tenant_id=$1 AND id=$2`, [auth.tenantId, id, withdrawalId, transferId, hold.rows[0]!.hold_id]);
      await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_CLOSING_REQUESTED', 'customer-account', accountId,
        { closingId: id, method, amount, currency: account.currency, withdrawalId, transferId, interestPostingId });
    } else {
      if (company) await finalCloseAuthorization(client, auth, accountId, company, id, account.currency, print, instruction!);
      await closeAccountInTransaction(client, auth.tenantId, accountId, auth.userId, data.reason, id);
      await client.query(`UPDATE customer_account_closings SET status='COMPLETED', withdrawal_id=$3, transfer_id=$4,
          completed_by=$5, version=version+1 WHERE tenant_id=$1 AND id=$2`, [auth.tenantId, id, withdrawalId, transferId, auth.userId]);
      await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_CLOSING_COMPLETED', 'customer-account', accountId,
        { closingId: id, method, amount, currency: account.currency, withdrawalId, transferId, interestPostingId });
    }
    return id;
  });
  return { replayed: false, ...await repository.withTenant(auth.tenantId, client => closingById(client, auth, closingId)) };
}

/**
 * Completar un cierre pendiente aprobado: el cajero entrega el efectivo aprobado (si no se
 * entregó ya) y la cuenta se cierra en la misma transacción. Una transferencia aprobada ya
 * movió el saldo: solo falta cerrar.
 */
export async function completeClosing(req: Request) {
  const auth = authOf(req), data = closingCompleteSchema.parse(req.body), closingId = String(req.params.closingId);
  const peek = await repository.withTenant(auth.tenantId, client => closingById(client, auth, closingId));
  if (peek.status === 'COMPLETED') return { replayed: true, ...peek };
  await withdrawals.expireDue(auth.tenantId);
  await assertDecisionAllowed(req, String(peek.accountId), 'CLOSE');
  if (peek.withdrawalStatus === 'APPROVED') await assertDecisionAllowed(req, String(peek.accountId), 'WITHDRAWAL_EXECUTION');
  await repository.withTenant(auth.tenantId, async client => {
    await assertCommercialAccess(client, auth.tenantId, 'CLOSURE');
    const row = await lockedClosing(client, auth.tenantId, closingId);
    if (row.status !== 'PENDING') fail(409, 'ACCOUNT_CLOSING_TRANSITION_INVALID', 'El cierre ya no está pendiente.');
    if (row.version !== data.version) fail(409, 'ACCOUNT_CLOSING_VERSION_CONFLICT', 'El cierre cambió mientras lo revisabas.');
    let delivered = false;
    if (row.method === 'CASH') {
      const withdrawal = await withdrawals.lockedWithdrawal(client, auth.tenantId, row.withdrawal_id!);
      if (withdrawal.status === 'APPROVED' && !withdrawal.expired) {
        if (!hasPermission(auth, 'accounts.withdrawals.execute')) {
          fail(403, 'ACCOUNT_WITHDRAWAL_EXECUTE_FORBIDDEN', 'Entregar efectivo de un retiro requiere el permiso de entrega en caja.');
        }
        if (withdrawal.decided_by === auth.userId) {
          fail(403, 'ACCOUNT_WITHDRAWAL_APPROVER_CANNOT_EXECUTE', 'Quien aprobó el retiro no puede entregar el efectivo: corresponde a otra persona.');
        }
        if (!data.deliveredLines.length) fail(422, 'ACCOUNT_CLOSING_DENOMINATIONS_REQUIRED', 'Indica las denominaciones entregadas.');
        const execution = { version: withdrawal.version, cashSessionId: data.cashSessionId, deliveredLines: data.deliveredLines,
          idempotencyKey: derivedKey(`${auth.tenantId}:closing-delivery:${data.idempotencyKey}`) };
        await client.query(`UPDATE customer_account_closings SET status='PROCESSING', version=version+1 WHERE tenant_id=$1 AND id=$2`,
          [auth.tenantId, closingId]);
        await withdrawals.deliverApproved(client, auth, withdrawal, execution,
          executionFingerprint(withdrawal.id, auth.userId, execution));
        delivered = true;
      } else if (withdrawal.status !== 'EXECUTED') {
        withdrawals.assertPending(withdrawal, ['APPROVED']);
      }
    } else {
      const transfer = await client.query<{ status: string }>('SELECT status FROM customer_account_transfers WHERE tenant_id=$1 AND id=$2',
        [auth.tenantId, row.transfer_id]);
      if (transfer.rows[0]?.status !== 'EXECUTED') {
        fail(409, 'ACCOUNT_CLOSING_NOT_APPROVED', 'La transferencia del saldo todavía no se aprobó.');
      }
    }
    if (!delivered) {
      await client.query(`UPDATE customer_account_closings SET status='PROCESSING', version=version+1 WHERE tenant_id=$1 AND id=$2`,
        [auth.tenantId, closingId]);
    }
    const balance = await balanceSnapshot(client, auth.tenantId, row.account_id);
    if (minor(balance.ledgerBalance) !== 0n) {
      fail(409, 'ACCOUNT_CLOSING_BALANCE_CHANGED',
        `La cuenta recibió movimientos después de pedir el cierre y conserva ${balance.ledgerBalance}: entrégalos antes de cerrarla.`);
    }
    const company = await companyHolder(client, auth.tenantId, row.account_id);
    if (company) {
      const request = (await client.query<{ signers: string[]; evidence: string }>(`SELECT signer_instrument_ids AS signers, evidence_id AS evidence
          FROM business_savings_authorizations WHERE tenant_id=$1 AND stage='REQUEST' AND operation_ref=$2`,
      [auth.tenantId, `closing:${closingId}`])).rows[0];
      await finalCloseAuthorization(client, auth, row.account_id, company, closingId, row.currency, row.request_fingerprint,
        requireInstruction(request ? { signerInstrumentIds: request.signers, evidenceId: request.evidence } : null));
    }
    await closeAccountInTransaction(client, auth.tenantId, row.account_id, auth.userId, row.reason, closingId);
    await client.query(`UPDATE customer_account_closings SET status='COMPLETED', completed_by=$3, version=version+1
      WHERE tenant_id=$1 AND id=$2`, [auth.tenantId, closingId, auth.userId]);
    await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_CLOSING_COMPLETED', 'customer-account', row.account_id,
      { closingId, method: row.method, amount: row.amount, currency: row.currency, withdrawalId: row.withdrawal_id,
        transferId: row.transfer_id, requestedBy: row.requested_by });
  });
  return { replayed: false, ...await repository.withTenant(auth.tenantId, client => closingById(client, auth, closingId)) };
}

/** Cancelar un cierre cuya solicitud de entrega ya terminó sin ejecutarse. */
export async function cancelClosing(req: Request) {
  const auth = authOf(req), data = closingCancelSchema.parse(req.body), closingId = String(req.params.closingId);
  const peek = await repository.withTenant(auth.tenantId, client => closingById(client, auth, closingId));
  await assertDecisionAllowed(req, String(peek.accountId), 'CLOSE');
  await repository.withTenant(auth.tenantId, async client => {
    await assertCommercialAccess(client, auth.tenantId, 'CLOSURE');
    const row = await lockedClosing(client, auth.tenantId, closingId);
    if (row.status !== 'PENDING') fail(409, 'ACCOUNT_CLOSING_TRANSITION_INVALID', 'El cierre ya no está pendiente.');
    if (row.version !== data.version) fail(409, 'ACCOUNT_CLOSING_VERSION_CONFLICT', 'El cierre cambió mientras lo revisabas.');
    const view = await closingById(client, auth, closingId);
    if (view.stage !== 'DELIVERY_ENDED') {
      fail(409, 'ACCOUNT_CLOSING_DELIVERY_ACTIVE', view.stage === 'READY_TO_CLOSE'
        ? 'El saldo ya se entregó: completa el cierre.'
        : 'Su solicitud de entrega sigue vigente: recházala o cancélala en su bandeja antes de cancelar el cierre.');
    }
    await client.query(`UPDATE customer_account_closings SET status='CANCELLED', cancelled_by=$3, cancel_reason=$4,
        version=version+1 WHERE tenant_id=$1 AND id=$2`, [auth.tenantId, closingId, auth.userId, data.reason]);
    await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_CLOSING_CANCELLED', 'customer-account', row.account_id,
      { closingId, reason: data.reason });
  });
  return repository.withTenant(auth.tenantId, client => closingById(client, auth, closingId));
}

/** K5-B: el cierre de la cuenta de una empresa revalida el acto ACCOUNT_CLOSE en la transacción que la cierra. */
async function finalCloseAuthorization(client: PoolClient, auth: ReturnType<typeof authOf>, accountId: string, company: string,
  closingId: string, currency: string, operationFingerprint: string, instruction: BusinessInstruction) {
  await authorize(client, { tenantId: auth.tenantId, actorId: auth.userId, accountId, clientId: company, act: 'ACCOUNT_CLOSE',
    stage: 'EXECUTION', operationRef: `closing-final:${closingId}`, operationFingerprint, amount: '0.00', currency, instruction });
}
