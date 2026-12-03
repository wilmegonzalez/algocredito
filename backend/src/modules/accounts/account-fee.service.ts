import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { accountsRepository as repository } from './accounts.repository.js';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { authOf } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { FEE_EXECUTOR_ID } from '../../shared/system-actors.js';
import { allocateCommercialNumber } from '../numbering/numbering.engine.js';
import * as accountingRepository from '../accounting/accounting.repository.js';
import { recordExplicitAccountingEvent, reverseAccountingEvent } from '../accounting/accounting-ledger.service.js';
import { assertCommercialAccess, fail } from './account-gates.js';
import { assertDecisionAllowed } from './accounts.service.js';
import { balanceSnapshot, postMovement } from './account-ledger.service.js';
import { localToday } from './account-interest.service.js';
import { derivedKey } from './account-closing.rules.js';
import {
  cents, feeCancelSchema, feeDecisionSchema, feeHistorySchema, feeRefundRequestSchema, feeTermsFingerprint,
  feeTermsRequestSchema, monthEndOf, nextMonth
} from './account-fee.rules.js';
import { clientDisplayName } from '../../shared/client-display-name.js';

/**
 * Comisión de mantenimiento mensual de cuentas (188): tarifas aprobadas por otra persona,
 * cobro mensual (lo usa el proceso automático) y devolución aprobada por otra persona.
 *
 * Un cobro debita el pasivo de depósitos contra el ingreso por comisiones, con el movimiento
 * FEE_DEBIT y su comprobante MOV, en una transacción. Sin Caja. Los fondos los decide el
 * subledger (contable − retenido − mínimo): sin disponible no se cobra y queda anotado.
 */

export interface FeeAccount {
  id: string; account_number: string; status: string; restriction: string; currency: string; branch_id: string;
  product_id: string; product_name: string; activated_at: string | null; activated_on: string | null;
  holder_first_name: string | null; holder_last_name: string | null;
}

export async function feeAccount(client: PoolClient, tenantId: string, accountId: string, lock = false): Promise<FeeAccount | null> {
  const result = await client.query<FeeAccount>(`SELECT a.id, a.account_number, a.status, a.restriction, a.currency, a.branch_id,
      a.product_id, v.name AS product_name, a.activated_at,
      (a.activated_at AT TIME ZONE o.timezone)::date::text AS activated_on,
      c.first_name AS holder_first_name, c.last_name AS holder_last_name
    FROM customer_accounts a
    JOIN organizations o ON o.id = a.tenant_id
    JOIN account_product_versions v ON v.tenant_id = a.tenant_id AND v.id = a.product_version_id
    LEFT JOIN customer_account_parties p ON p.tenant_id = a.tenant_id AND p.account_id = a.id AND p.role = 'PRIMARY_HOLDER' AND p.valid_until IS NULL
    LEFT JOIN clients c ON c.tenant_id = a.tenant_id AND c.id = p.client_id
    WHERE a.tenant_id=$1 AND a.id=$2 ${lock ? 'FOR UPDATE OF a SKIP LOCKED' : ''}`, [tenantId, accountId]);
  return result.rows[0] ?? null;
}

export async function feeRoles(client: PoolClient, tenantId: string, branchId: string, currency: string) {
  const liability = await accountingRepository.resolveRole(client, { tenantId, branchId, role: 'CUSTOMER_DEPOSITS_LIABILITY', currency });
  const income = await accountingRepository.resolveRole(client, { tenantId, branchId, role: 'CUSTOMER_ACCOUNT_FEE_INCOME', currency });
  return liability && income ? { liability: liability.accountId, income: income.accountId } : null;
}

async function lockOpenPeriod(client: PoolClient, tenantId: string, date: string) {
  const period = await accountingRepository.periodForDate(client, tenantId, date);
  return !!period && ['OPEN', 'REOPENED'].includes(period.status);
}

function holder(account: FeeAccount) {
  return clientDisplayName({ firstName: account.holder_first_name, lastName: account.holder_last_name }) || null;
}

async function voucherContext(client: PoolClient, tenantId: string, actorId: string, entryId: string, branchId: string) {
  const row = (await client.query<{ company: string | null; tax_id: string | null; tax_id_type: string | null; operator: string | null;
    branch: string | null; entry_number: string }>(`SELECT coalesce(o.legal_name, o.name) AS company, o.tax_id, o.tax_id_type,
      (SELECT name FROM users WHERE id=$2) AS operator, (SELECT name FROM branches WHERE tenant_id=$1 AND id=$4) AS branch,
      (SELECT entry_number::text FROM accounting_journal_entries WHERE tenant_id=$1 AND id=$3) AS entry_number
    FROM financial_organizations_177 o WHERE o.id=$1`, [tenantId, actorId, entryId, branchId])).rows[0]!;
  return { company: { name: row.company, taxIdType: row.tax_id_type, taxId: row.tax_id }, branch: { name: row.branch },
    operator: { name: row.operator, automatic: actorId === FEE_EXECUTOR_ID }, journalEntryNumber: row.entry_number };
}

export type ChargeOutcome = 'CHARGED' | 'WAIVED' | 'NOT_CHARGED_FUNDS' | 'NOT_CHARGED_STATUS';
/** Lo que se previó antes de bloquear la cuenta cambió: se revierte y se reintenta en otra pasada. */
export class FeeChanged extends Error {}

/**
 * Registra la comisión de un mes de una cuenta ya bloqueada, en la transacción del llamador.
 * El MOV se reserva antes de bloquear la cuenta (mismo orden que intereses y retiros), por eso
 * lo recibe el llamador: si al final no hay cobro, no se usa y se revierte con la transacción.
 */
export async function chargeMonth(client: PoolClient, input: {
  tenantId: string; account: FeeAccount; periodStart: string; today: string;
  terms: { id: string; monthly_fee: string; waiver_balance: string | null };
  roles: NonNullable<Awaited<ReturnType<typeof feeRoles>>>; voucherNumber: string | null;
}): Promise<{ id: string; status: ChargeOutcome; amount: string }> {
  const { account } = input;
  const periodEnd = monthEndOf(input.periodStart);
  const closing = (await client.query<{ balance: string }>(
    'SELECT customer_account_ledger_balance_162($1,$2,$3::date)::numeric(20,2)::text AS balance',
    [input.tenantId, account.id, periodEnd])).rows[0]!.balance;
  const waived = input.terms.waiver_balance !== null && cents(closing) >= cents(input.terms.waiver_balance);
  let status: ChargeOutcome | 'PROCESSING';
  if (waived) status = 'WAIVED';
  else if (account.status !== 'ACTIVE' || account.restriction === 'NO_DEBITS' || account.restriction === 'TOTAL') status = 'NOT_CHARGED_STATUS';
  else {
    const balance = await balanceSnapshot(client, input.tenantId, account.id);
    status = cents(balance.availableBalance ?? '0') >= cents(input.terms.monthly_fee) ? 'PROCESSING' : 'NOT_CHARGED_FUNDS';
  }
  if ((status === 'PROCESSING') !== (input.voucherNumber !== null)) throw new FeeChanged();
  const inserted = await client.query<{ id: string }>(`INSERT INTO customer_account_fee_charges(tenant_id,account_id,product_id,terms_id,
      branch_id,currency,period_start,period_end,fee,closing_balance,status,amount,operational_date,created_by)
    VALUES($1,$2,$3,$4,$5,$6,$7::date,$8::date,$9::numeric,$10::numeric,$11,$12::numeric,$13::date,$14) RETURNING id`,
  [input.tenantId, account.id, account.product_id, input.terms.id, account.branch_id, account.currency, input.periodStart, periodEnd,
    input.terms.monthly_fee, closing, status, status === 'PROCESSING' ? input.terms.monthly_fee : '0', input.today, FEE_EXECUTOR_ID]);
  const chargeId = inserted.rows[0]!.id;
  if (status !== 'PROCESSING') {
    await audit(client, input.tenantId, FEE_EXECUTOR_ID, status === 'WAIVED' ? 'ACCOUNT_FEE_WAIVED' : 'ACCOUNT_FEE_NOT_CHARGED',
      'customer-account', account.id, { chargeId, periodStart: input.periodStart, fee: input.terms.monthly_fee, closingBalance: closing, status });
    return { id: chargeId, status, amount: '0.00' };
  }
  const amount = input.terms.monthly_fee;
  const accounting = await recordExplicitAccountingEvent(client, {
    tenantId: input.tenantId, operationType: 'ACCOUNT_FEE_CHARGE', sourceType: 'customer_account_fee_charge', sourceId: chargeId,
    branchId: account.branch_id, currency: account.currency, amount, operationalDate: input.today,
    description: `Comisión de mantenimiento ${input.periodStart.slice(0, 7)}, cuenta ${account.account_number}.`,
    actorId: FEE_EXECUTOR_ID,
    lines: [
      { accountId: input.roles.liability, direction: 'DEBIT', amount, branchId: account.branch_id,
        description: `Comisión cobrada, cuenta ${account.account_number}` },
      { accountId: input.roles.income, direction: 'CREDIT', amount, branchId: account.branch_id,
        description: `Comisión de mantenimiento ${input.periodStart.slice(0, 7)}` }
    ]
  });
  if (!accounting.posted || !accounting.eventId || !accounting.entryId) {
    fail(409, 'ACCOUNT_FEE_ACCOUNTING_NOT_POSTED', 'La comisión no se pudo contabilizar; no se registró.');
  }
  const movement = await postMovement(client, {
    tenantId: input.tenantId, accountId: account.id, movementType: 'FEE_DEBIT', direction: 'DEBIT', amount,
    currency: account.currency, operationalDate: input.today, actorId: FEE_EXECUTOR_ID, sourceModule: 'accounts',
    sourceType: 'customer_account_fee_charge', sourceId: chargeId, idempotencyKey: chargeId,
    description: `Comisión de mantenimiento ${input.periodStart.slice(0, 7)}`, correlationId: chargeId,
    accountingEventId: accounting.eventId,
    documentReferences: [{ kind: 'ACCOUNT_VOUCHER', reference: input.voucherNumber! },
      { kind: 'FEE_PERIOD', reference: input.periodStart.slice(0, 7) }]
  });
  const after = await balanceSnapshot(client, input.tenantId, account.id);
  const snapshot = {
    documentType: 'ACCOUNT_FEE_CHARGE', voucherNumber: input.voucherNumber, amount, currency: account.currency,
    ...await voucherContext(client, input.tenantId, FEE_EXECUTOR_ID, accounting.entryId, account.branch_id),
    account: { accountNumber: account.account_number, productName: account.product_name, holderName: holder(account),
      ledgerBalanceAfter: after.ledgerBalance },
    period: { start: input.periodStart, end: periodEnd }, fiscal: 'Exenta (respaldo declarado en la tarifa)',
    operationalDate: input.today, chargeId
  };
  await client.query(`INSERT INTO customer_account_fee_vouchers(tenant_id,charge_id,refund_id,document_type,voucher_number,snapshot,
      snapshot_sha256,issued_by) VALUES($1,$2,NULL,'ACCOUNT_FEE_CHARGE',$3,$4::jsonb,repeat('0',64),$5)`,
  [input.tenantId, chargeId, input.voucherNumber, JSON.stringify(snapshot), FEE_EXECUTOR_ID]);
  await client.query(`UPDATE customer_account_fee_charges SET status='CHARGED', movement_id=$3, accounting_event_id=$4,
      journal_entry_id=$5, voucher_number=$6, version=version+1 WHERE tenant_id=$1 AND id=$2`,
  [input.tenantId, chargeId, movement.id, accounting.eventId, accounting.entryId, input.voucherNumber]);
  await audit(client, input.tenantId, FEE_EXECUTOR_ID, 'ACCOUNT_FEE_CHARGED', 'customer-account', account.id,
    { chargeId, periodStart: input.periodStart, amount, currency: account.currency, voucherNumber: input.voucherNumber,
      accountingEventId: accounting.eventId, accountMovementId: movement.id });
  return { id: chargeId, status: 'CHARGED', amount };
}

// ------------------------------------------------------------------ tarifas

const TERMS_FIELDS = `t.id, t.product_id AS "productId", t.monthly_fee::text AS "monthlyFee", t.waiver_balance::text AS "waiverBalance",
  t.tax_treatment AS "taxTreatment", t.tax_basis AS "taxBasis", t.effective_from::text AS "effectiveFrom", t.status,
  t.request_reason AS "requestReason", t.requested_at AS "requestedAt", rq.name AS "requestedByName", t.requested_by AS "requestedBy",
  t.decided_at AS "decidedAt", dc.name AS "decidedByName", t.decision_reason AS "decisionReason", t.version`;
const TERMS_FROM = `account_product_fee_terms t LEFT JOIN users rq ON rq.id = t.requested_by LEFT JOIN users dc ON dc.id = t.decided_by`;
type TermsRow = Record<string, unknown> & { id: string; status: string; requestedBy: string; version: number; productId: string };

function termsView(row: TermsRow, auth: ReturnType<typeof authOf>) {
  const { requestedBy, ...rest } = row;
  const pending = row.status === 'PENDING';
  return { ...rest, capabilities: {
    canDecide: pending && requestedBy !== auth.userId && hasPermission(auth, 'accounts.fees.approve'),
    canCancel: pending && requestedBy === auth.userId,
    selfDecisionBlocked: pending && requestedBy === auth.userId
  } };
}

export async function productFeeTerms(req: Request) {
  const auth = authOf(req), productId = String(req.params.productId);
  return repository.withTenant(auth.tenantId, async client => {
    const product = await client.query('SELECT 1 FROM account_products WHERE tenant_id=$1 AND id=$2', [auth.tenantId, productId]);
    if (!product.rowCount) fail(404, 'ACCOUNT_PRODUCT_NOT_FOUND', 'El producto no existe.');
    const today = await localToday(client, auth.tenantId);
    const rows = (await client.query<TermsRow>(`SELECT ${TERMS_FIELDS} FROM ${TERMS_FROM} WHERE t.tenant_id=$1 AND t.product_id=$2
      ORDER BY t.requested_at DESC LIMIT 30`, [auth.tenantId, productId])).rows;
    const approved = rows.filter(row => row.status === 'APPROVED')
      .sort((a, b) => String(b.effectiveFrom).localeCompare(String(a.effectiveFrom)));
    const current = approved.find(row => String(row.effectiveFrom) <= today) ?? null;
    const next = [...approved].reverse().find(row => String(row.effectiveFrom) > today) ?? null;
    return { today, firstAllowed: today.endsWith('-01') ? today : nextMonth(`${today.slice(0, 7)}-01`), current: current && termsView(current, auth), next: next && termsView(next, auth),
      pending: rows.filter(row => row.status === 'PENDING').map(row => termsView(row, auth)),
      history: rows.map(row => termsView(row, auth)),
      capabilities: { canRequest: hasPermission(auth, 'accounts.fees.manage') } };
  });
}

export async function requestFeeTerms(req: Request) {
  const auth = authOf(req), productId = String(req.params.productId), data = feeTermsRequestSchema.parse(req.body);
  const print = feeTermsFingerprint(productId, auth.userId, data);
  return repository.withTenant(auth.tenantId, async client => {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 188))', [`${auth.tenantId}:fee-terms:${data.idempotencyKey}`]);
    const existing = await client.query<{ id: string; request_fingerprint: string }>(
      'SELECT id, request_fingerprint FROM account_product_fee_terms WHERE tenant_id=$1 AND idempotency_key=$2', [auth.tenantId, data.idempotencyKey]);
    if (existing.rows[0]) {
      if (existing.rows[0].request_fingerprint !== print) fail(409, 'IDEMPOTENCY_CONFLICT', 'Esa clave ya se usó para otra tarifa.');
      const row = (await client.query<TermsRow>(`SELECT ${TERMS_FIELDS} FROM ${TERMS_FROM} WHERE t.tenant_id=$1 AND t.id=$2`,
        [auth.tenantId, existing.rows[0].id])).rows[0]!;
      return { replayed: true, ...termsView(row, auth) };
    }
    await assertCommercialAccess(client, auth.tenantId);
    const product = await client.query('SELECT 1 FROM account_products WHERE tenant_id=$1 AND id=$2', [auth.tenantId, productId]);
    if (!product.rowCount) fail(404, 'ACCOUNT_PRODUCT_NOT_FOUND', 'El producto no existe.');
    const today = await localToday(client, auth.tenantId);
    if (data.effectiveFrom < today) {
      fail(422, 'ACCOUNT_FEE_TERMS_RETROACTIVE', 'La tarifa no puede regir desde un mes ya empezado: elige el primer día de un mes futuro.');
    }
    const pending = await client.query('SELECT 1 FROM account_product_fee_terms WHERE tenant_id=$1 AND product_id=$2 AND status=\'PENDING\'',
      [auth.tenantId, productId]);
    if (pending.rowCount) fail(409, 'ACCOUNT_FEE_TERMS_PENDING', 'El producto ya tiene una tarifa pendiente de decisión.');
    const id = randomUUID();
    await client.query(`INSERT INTO account_product_fee_terms(id,tenant_id,product_id,monthly_fee,waiver_balance,tax_treatment,tax_basis,
        effective_from,request_reason,requested_by,idempotency_key,request_fingerprint)
      VALUES($1,$2,$3,$4::numeric,$5::numeric,$6,$7,$8::date,$9,$10,$11,$12)`,
    [id, auth.tenantId, productId, data.monthlyFee, data.waiverBalance, data.taxTreatment, data.taxBasis, data.effectiveFrom,
      data.reason, auth.userId, data.idempotencyKey, print]);
    await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_FEE_TERMS_REQUESTED', 'account-product', productId,
      { termsId: id, monthlyFee: data.monthlyFee, waiverBalance: data.waiverBalance, effectiveFrom: data.effectiveFrom });
    const row = (await client.query<TermsRow>(`SELECT ${TERMS_FIELDS} FROM ${TERMS_FROM} WHERE t.tenant_id=$1 AND t.id=$2`,
      [auth.tenantId, id])).rows[0]!;
    return { replayed: false, ...termsView(row, auth) };
  });
}

export async function pendingFeeTerms(req: Request) {
  const auth = authOf(req);
  return repository.withTenant(auth.tenantId, async client => {
    const rows = (await client.query<TermsRow & { productName: string }>(`SELECT ${TERMS_FIELDS}, v.name AS "productName"
      FROM ${TERMS_FROM} JOIN account_products p ON p.tenant_id=t.tenant_id AND p.id=t.product_id
      JOIN account_product_versions v ON v.tenant_id=p.tenant_id AND v.product_id=p.id AND v.version=p.current_version
      WHERE t.tenant_id=$1 AND t.status='PENDING' ORDER BY t.requested_at`, [auth.tenantId])).rows;
    return { items: rows.map(row => termsView(row, auth)) };
  });
}

async function lockedTerms(client: PoolClient, tenantId: string, termsId: string) {
  const row = (await client.query<{ id: string; product_id: string; status: string; requested_by: string; version: number }>(
    'SELECT id, product_id, status, requested_by, version FROM account_product_fee_terms WHERE tenant_id=$1 AND id=$2 FOR UPDATE',
    [tenantId, termsId])).rows[0];
  if (!row) fail(404, 'ACCOUNT_FEE_TERMS_NOT_FOUND', 'Tarifa no encontrada.');
  return row;
}

export async function decideFeeTerms(req: Request, decision: 'APPROVED' | 'REJECTED') {
  const auth = authOf(req), termsId = String(req.params.termsId), data = feeDecisionSchema.parse(req.body);
  if (decision === 'REJECTED' && (data.reason ?? '').length < 3) {
    fail(422, 'ACCOUNT_FEE_DECISION_REASON_REQUIRED', 'Indica el motivo del rechazo.');
  }
  return repository.withTenant(auth.tenantId, async client => {
    const row = await lockedTerms(client, auth.tenantId, termsId);
    if (row.requested_by === auth.userId) {
      fail(403, 'ACCOUNT_FEE_SELF_DECISION', 'Quien solicita la tarifa no la decide: corresponde a otra persona.');
    }
    if (row.status !== 'PENDING' || row.version !== data.version) {
      fail(409, 'ACCOUNT_FEE_TERMS_CHANGED', 'La tarifa cambió o ya se decidió: vuelve a cargarla.');
    }
    await client.query(`UPDATE account_product_fee_terms SET status=$3, decided_by=$4, decision_reason=$5, version=version+1
      WHERE tenant_id=$1 AND id=$2`, [auth.tenantId, termsId, decision, auth.userId, data.reason]);
    await audit(client, auth.tenantId, auth.userId, decision === 'APPROVED' ? 'ACCOUNT_FEE_TERMS_APPROVED' : 'ACCOUNT_FEE_TERMS_REJECTED',
      'account-product', row.product_id, { termsId, reason: data.reason });
    const view = (await client.query<TermsRow>(`SELECT ${TERMS_FIELDS} FROM ${TERMS_FROM} WHERE t.tenant_id=$1 AND t.id=$2`,
      [auth.tenantId, termsId])).rows[0]!;
    return termsView(view, auth);
  });
}

export async function cancelFeeTerms(req: Request) {
  const auth = authOf(req), termsId = String(req.params.termsId), data = feeCancelSchema.parse(req.body);
  return repository.withTenant(auth.tenantId, async client => {
    const row = await lockedTerms(client, auth.tenantId, termsId);
    if (row.requested_by !== auth.userId) fail(403, 'ACCOUNT_FEE_CANCEL_FORBIDDEN', 'Solo quien solicitó la tarifa puede cancelarla.');
    if (row.status !== 'PENDING' || row.version !== data.version) {
      fail(409, 'ACCOUNT_FEE_TERMS_CHANGED', 'La tarifa cambió o ya se decidió: vuelve a cargarla.');
    }
    await client.query(`UPDATE account_product_fee_terms SET status='CANCELLED', cancelled_by=$3, version=version+1
      WHERE tenant_id=$1 AND id=$2`, [auth.tenantId, termsId, auth.userId]);
    await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_FEE_TERMS_CANCELLED', 'account-product', row.product_id,
      { termsId, reason: data.reason });
    return { id: termsId, status: 'CANCELLED' };
  });
}

// ------------------------------------------------------------------ historial de una cuenta

export async function accountFees(req: Request) {
  const auth = authOf(req), accountId = String(req.params.accountId), query = feeHistorySchema.parse(req.query ?? {});
  return repository.withTenant(auth.tenantId, async client => {
    const account = await feeAccount(client, auth.tenantId, accountId);
    if (!account) fail(404, 'ACCOUNT_NOT_FOUND', 'Cuenta no encontrada.');
    const today = await localToday(client, auth.tenantId);
    const terms = (await client.query<{ monthlyFee: string; waiverBalance: string | null; effectiveFrom: string }>(
      `SELECT monthly_fee::text AS "monthlyFee", waiver_balance::text AS "waiverBalance", effective_from::text AS "effectiveFrom"
         FROM account_fee_terms_on_188($1,$2,$3::date)`, [auth.tenantId, account.product_id, `${today.slice(0, 7)}-01`])).rows[0] ?? null;
    const total = (await client.query<{ n: string }>('SELECT count(*)::text AS n FROM customer_account_fee_charges WHERE tenant_id=$1 AND account_id=$2',
      [auth.tenantId, accountId])).rows[0]!.n;
    const items = (await client.query<Record<string, unknown> & { refundRequestedBy: string | null; refundStatus: string | null; status: string }>(
      `SELECT c.id, c.period_start::text AS "periodStart", c.period_end::text AS "periodEnd", c.fee::text AS fee,
         c.amount::text AS amount, c.currency, c.status, c.closing_balance::text AS "closingBalance", c.operational_date::text AS "chargedOn",
         c.voucher_number AS "voucherNumber", r.id AS "refundId", r.status AS "refundStatus", r.reason AS "refundReason",
         r.version AS "refundVersion", r.requested_by AS "refundRequestedBy", ru.name AS "refundRequestedByName",
         r.voucher_number AS "refundVoucherNumber"
       FROM customer_account_fee_charges c
       LEFT JOIN LATERAL (SELECT x.* FROM customer_account_fee_refunds x WHERE x.tenant_id=c.tenant_id AND x.charge_id=c.id
         ORDER BY x.requested_at DESC LIMIT 1) r ON true
       LEFT JOIN users ru ON ru.id = r.requested_by
      WHERE c.tenant_id=$1 AND c.account_id=$2 ORDER BY c.period_start DESC LIMIT $3 OFFSET $4`,
    [auth.tenantId, accountId, query.pageSize, (query.page - 1) * query.pageSize])).rows;
    return {
      terms, total: Number(total), page: query.page, pageSize: query.pageSize,
      items: items.map(({ refundRequestedBy, ...row }) => ({ ...row, capabilities: {
        canRequestRefund: row.status === 'CHARGED' && !['PENDING', 'EXECUTED'].includes(row.refundStatus ?? '')
          && hasPermission(auth, 'accounts.fees.manage'),
        canDecideRefund: row.refundStatus === 'PENDING' && refundRequestedBy !== auth.userId && hasPermission(auth, 'accounts.fees.approve'),
        canCancelRefund: row.refundStatus === 'PENDING' && refundRequestedBy === auth.userId,
        selfDecisionBlocked: row.refundStatus === 'PENDING' && refundRequestedBy === auth.userId
      } }))
    };
  });
}

// ------------------------------------------------------------------ devoluciones

export async function requestFeeRefund(req: Request) {
  const auth = authOf(req), chargeId = String(req.params.chargeId), data = feeRefundRequestSchema.parse(req.body);
  const charge = await repository.withTenant(auth.tenantId, client => client.query<{ account_id: string }>(
    'SELECT account_id FROM customer_account_fee_charges WHERE tenant_id=$1 AND id=$2', [auth.tenantId, chargeId]));
  if (!charge.rows[0]) fail(404, 'ACCOUNT_FEE_CHARGE_NOT_FOUND', 'Comisión no encontrada.');
  await assertDecisionAllowed(req, charge.rows[0].account_id, 'FEE_REFUND');
  return repository.withTenant(auth.tenantId, async client => {
    await assertCommercialAccess(client, auth.tenantId, 'REVERSAL');
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 188))', [`${auth.tenantId}:fee-refund:${data.idempotencyKey}`]);
    const existing = await client.query<{ id: string; charge_id: string; status: string }>(
      'SELECT id, charge_id, status FROM customer_account_fee_refunds WHERE tenant_id=$1 AND idempotency_key=$2', [auth.tenantId, data.idempotencyKey]);
    if (existing.rows[0]) {
      if (existing.rows[0].charge_id !== chargeId) fail(409, 'IDEMPOTENCY_CONFLICT', 'Esa clave ya se usó para otra devolución.');
      return { replayed: true, id: existing.rows[0].id, status: existing.rows[0].status };
    }
    const row = (await client.query<{ account_id: string; branch_id: string; currency: string; amount: string; status: string }>(
      `SELECT account_id, branch_id, currency, amount::text, status FROM customer_account_fee_charges WHERE tenant_id=$1 AND id=$2 FOR UPDATE`,
      [auth.tenantId, chargeId])).rows[0]!;
    if (row.status !== 'CHARGED') fail(409, 'ACCOUNT_FEE_NOT_REFUNDABLE', 'Solo una comisión cobrada se puede devolver.');
    const live = await client.query(`SELECT 1 FROM customer_account_fee_refunds WHERE tenant_id=$1 AND charge_id=$2
      AND status IN ('PENDING','PROCESSING','EXECUTED')`, [auth.tenantId, chargeId]);
    if (live.rowCount) fail(409, 'ACCOUNT_FEE_REFUND_EXISTS', 'Esta comisión ya tiene una devolución pedida o hecha.');
    const id = randomUUID();
    await client.query(`INSERT INTO customer_account_fee_refunds(id,tenant_id,charge_id,account_id,branch_id,currency,amount,reason,
        requested_by,idempotency_key) VALUES($1,$2,$3,$4,$5,$6,$7::numeric,$8,$9,$10)`,
    [id, auth.tenantId, chargeId, row.account_id, row.branch_id, row.currency, row.amount, data.reason, auth.userId, data.idempotencyKey]);
    await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_FEE_REFUND_REQUESTED', 'customer-account', row.account_id,
      { refundId: id, chargeId, amount: row.amount, reason: data.reason });
    return { replayed: false, id, status: 'PENDING' };
  });
}

export async function pendingFeeRefunds(req: Request) {
  const auth = authOf(req);
  return repository.withTenant(auth.tenantId, async client => {
    const rows = (await client.query<Record<string, unknown> & { requestedBy: string }>(`SELECT r.id, r.charge_id AS "chargeId",
        r.account_id AS "accountId", a.account_number AS "accountNumber", r.amount::text AS amount, r.currency, r.reason,
        r.requested_at AS "requestedAt", u.name AS "requestedByName", r.requested_by AS "requestedBy", r.version,
        c.period_start::text AS "periodStart", c.voucher_number AS "voucherNumber"
      FROM customer_account_fee_refunds r
      JOIN customer_account_fee_charges c ON c.tenant_id=r.tenant_id AND c.id=r.charge_id
      JOIN customer_accounts a ON a.tenant_id=r.tenant_id AND a.id=r.account_id
      LEFT JOIN users u ON u.id=r.requested_by
      WHERE r.tenant_id=$1 AND r.status='PENDING' ORDER BY r.requested_at`, [auth.tenantId])).rows;
    return { items: rows.map(({ requestedBy, ...row }) => ({ ...row, capabilities: {
      canDecide: requestedBy !== auth.userId && hasPermission(auth, 'accounts.fees.approve'),
      selfDecisionBlocked: requestedBy === auth.userId } })) };
  });
}

export async function decideFeeRefund(req: Request, decision: 'APPROVE' | 'REJECT') {
  const auth = authOf(req), refundId = String(req.params.refundId), data = feeDecisionSchema.parse(req.body);
  if (decision === 'REJECT' && (data.reason ?? '').length < 3) {
    fail(422, 'ACCOUNT_FEE_DECISION_REASON_REQUIRED', 'Indica el motivo del rechazo.');
  }
  const peek = (await repository.withTenant(auth.tenantId, client => client.query<{ account_id: string; requested_by: string }>(
    'SELECT account_id, requested_by FROM customer_account_fee_refunds WHERE tenant_id=$1 AND id=$2', [auth.tenantId, refundId]))).rows[0];
  if (!peek) fail(404, 'ACCOUNT_FEE_REFUND_NOT_FOUND', 'Devolución no encontrada.');
  if (peek.requested_by === auth.userId) {
    fail(403, 'ACCOUNT_FEE_SELF_DECISION', 'Quien pide la devolución no la decide: corresponde a otra persona.');
  }
  await assertDecisionAllowed(req, peek.account_id, 'FEE_REFUND');
  return repository.withTenant(auth.tenantId, async client => {
    await assertCommercialAccess(client, auth.tenantId, 'REVERSAL');
    const today = await localToday(client, auth.tenantId);
    if (decision === 'APPROVE' && !await lockOpenPeriod(client, auth.tenantId, today)) {
      fail(409, 'ACCOUNTING_PERIOD_CLOSED', 'El período contable de hoy no admite operaciones.');
    }
    // El MOV se reserva antes de bloquear la cuenta (mismo orden que intereses y retiros).
    const voucherNumber = decision === 'APPROVE' ? await allocateCommercialNumber(client, auth.tenantId, 'ACCOUNT_VOUCHER', today) : null;
    const account = await feeAccount(client, auth.tenantId, peek.account_id);
    if (!account) fail(404, 'ACCOUNT_NOT_FOUND', 'Cuenta no encontrada.');
    await client.query('SELECT id FROM customer_accounts WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [auth.tenantId, account.id]);
    const row = (await client.query<{ charge_id: string; status: string; version: number; amount: string; currency: string; reason: string }>(
      `SELECT charge_id, status, version, amount::text, currency, reason FROM customer_account_fee_refunds WHERE tenant_id=$1 AND id=$2 FOR UPDATE`,
      [auth.tenantId, refundId])).rows[0]!;
    if (row.status !== 'PENDING' || row.version !== data.version) {
      fail(409, 'ACCOUNT_FEE_REFUND_CHANGED', 'La devolución cambió o ya se decidió: vuelve a cargarla.');
    }
    if (decision === 'REJECT') {
      await client.query(`UPDATE customer_account_fee_refunds SET status='REJECTED', decided_by=$3, decision_reason=$4, version=version+1
        WHERE tenant_id=$1 AND id=$2`, [auth.tenantId, refundId, auth.userId, data.reason]);
      await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_FEE_REFUND_REJECTED', 'customer-account', account.id,
        { refundId, chargeId: row.charge_id, reason: data.reason });
      return { id: refundId, status: 'REJECTED' };
    }
    if (!['ACTIVE', 'SUSPENDED'].includes(account.status) || account.restriction === 'NO_CREDITS' || account.restriction === 'TOTAL') {
      fail(409, 'ACCOUNT_FEE_REFUND_NOT_CREDITABLE', 'La cuenta no admite créditos en su estado o restricción actual: no se puede devolver.');
    }
    await client.query(`UPDATE customer_account_fee_refunds SET status='PROCESSING', decided_by=$3, decision_reason=$4, version=version+1
      WHERE tenant_id=$1 AND id=$2`, [auth.tenantId, refundId, auth.userId, data.reason]);
    const charge = (await client.query<{ movement_id: string; voucher_number: string; period_start: string }>(
      `SELECT movement_id, voucher_number, period_start::text FROM customer_account_fee_charges WHERE tenant_id=$1 AND id=$2 FOR UPDATE`,
      [auth.tenantId, row.charge_id])).rows[0]!;
    const inverse = await reverseAccountingEvent(client, { tenantId: auth.tenantId, operationType: 'ACCOUNT_FEE_CHARGE',
      sourceType: 'customer_account_fee_charge', sourceId: row.charge_id, operationalDate: today,
      reason: `Devolución de comisión: ${row.reason}`.slice(0, 480), actorId: auth.userId });
    if (!inverse.reversed || !inverse.reversalEventId || !inverse.reversalEntryId) {
      fail(409, 'ACCOUNT_FEE_ACCOUNTING_NOT_POSTED', 'La devolución no se pudo contabilizar; no se registró.');
    }
    const movement = await postMovement(client, {
      tenantId: auth.tenantId, accountId: account.id, movementType: 'FEE_DEBIT', direction: 'CREDIT', amount: row.amount,
      currency: row.currency, operationalDate: today, actorId: auth.userId, sourceModule: 'accounts',
      sourceType: 'customer_account_fee_refund', sourceId: refundId, idempotencyKey: derivedKey(`${refundId}:compensation`),
      description: `Devolución de comisión ${charge.period_start.slice(0, 7)}`, correlationId: refundId,
      accountingEventId: inverse.reversalEventId, reversalOf: charge.movement_id,
      documentReferences: [{ kind: 'ACCOUNT_VOUCHER', reference: voucherNumber! }, { kind: 'REVERSAL_OF_VOUCHER', reference: charge.voucher_number }]
    });
    await client.query(`UPDATE customer_account_fee_charges SET status='REVERSED', version=version+1 WHERE tenant_id=$1 AND id=$2`,
      [auth.tenantId, row.charge_id]);
    const after = await balanceSnapshot(client, auth.tenantId, account.id);
    const snapshot = {
      documentType: 'ACCOUNT_FEE_REFUND', voucherNumber, amount: row.amount, currency: row.currency,
      ...await voucherContext(client, auth.tenantId, auth.userId, inverse.reversalEntryId, account.branch_id),
      account: { accountNumber: account.account_number, productName: account.product_name, holderName: holder(account),
        ledgerBalanceAfter: after.ledgerBalance },
      period: { start: charge.period_start }, originalVoucherNumber: charge.voucher_number, reason: row.reason,
      operationalDate: today, chargeId: row.charge_id, refundId
    };
    await client.query(`INSERT INTO customer_account_fee_vouchers(tenant_id,charge_id,refund_id,document_type,voucher_number,snapshot,
        snapshot_sha256,issued_by) VALUES($1,$2,$3,'ACCOUNT_FEE_REFUND',$4,$5::jsonb,repeat('0',64),$6)`,
    [auth.tenantId, row.charge_id, refundId, voucherNumber, JSON.stringify(snapshot), auth.userId]);
    await client.query(`UPDATE customer_account_fee_refunds SET status='EXECUTED', operational_date=$3::date, movement_id=$4,
        accounting_event_id=$5, journal_entry_id=$6, voucher_number=$7, version=version+1 WHERE tenant_id=$1 AND id=$2`,
    [auth.tenantId, refundId, today, movement.id, inverse.reversalEventId, inverse.reversalEntryId, voucherNumber]);
    await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_FEE_REFUNDED', 'customer-account', account.id,
      { refundId, chargeId: row.charge_id, amount: row.amount, currency: row.currency, voucherNumber,
        accountingEventId: inverse.reversalEventId, accountMovementId: movement.id });
    return { id: refundId, status: 'EXECUTED', voucherNumber };
  });
}

export async function cancelFeeRefund(req: Request) {
  const auth = authOf(req), refundId = String(req.params.refundId), data = feeCancelSchema.parse(req.body);
  return repository.withTenant(auth.tenantId, async client => {
    await assertCommercialAccess(client, auth.tenantId, 'REVERSAL');
    const row = (await client.query<{ account_id: string; charge_id: string; status: string; version: number; requested_by: string }>(
      `SELECT account_id, charge_id, status, version, requested_by FROM customer_account_fee_refunds WHERE tenant_id=$1 AND id=$2 FOR UPDATE`,
      [auth.tenantId, refundId])).rows[0];
    if (!row) fail(404, 'ACCOUNT_FEE_REFUND_NOT_FOUND', 'Devolución no encontrada.');
    if (row.requested_by !== auth.userId) fail(403, 'ACCOUNT_FEE_CANCEL_FORBIDDEN', 'Solo quien pidió la devolución puede cancelarla.');
    if (row.status !== 'PENDING' || row.version !== data.version) {
      fail(409, 'ACCOUNT_FEE_REFUND_CHANGED', 'La devolución cambió o ya se decidió: vuelve a cargarla.');
    }
    await client.query(`UPDATE customer_account_fee_refunds SET status='CANCELLED', closed_by=$3, close_reason=$4, version=version+1
      WHERE tenant_id=$1 AND id=$2`, [auth.tenantId, refundId, auth.userId, data.reason]);
    await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_FEE_REFUND_CANCELLED', 'customer-account', row.account_id,
      { refundId, chargeId: row.charge_id, reason: data.reason });
    return { id: refundId, status: 'CANCELLED' };
  });
}

export async function feeVoucher(req: Request) {
  const auth = authOf(req), chargeId = String(req.params.chargeId);
  return repository.withTenant(auth.tenantId, async client => {
    const rows = (await client.query(`SELECT document_type AS "documentType", voucher_number AS "voucherNumber", snapshot,
        snapshot_sha256 AS "snapshotSha256", issued_at AS "issuedAt" FROM customer_account_fee_vouchers
       WHERE tenant_id=$1 AND charge_id=$2 ORDER BY issued_at`, [auth.tenantId, chargeId])).rows;
    if (!rows.length) fail(404, 'ACCOUNT_VOUCHER_NOT_FOUND', 'Comprobante no encontrado.');
    return { items: rows };
  });
}
