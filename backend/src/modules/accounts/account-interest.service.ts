import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { accountsRepository as repository } from './accounts.repository.js';
import { INTEREST_EXECUTOR_ID } from '../../shared/system-actors.js';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { ACCOUNT_IN_PORTFOLIO_SQL } from './account-portfolio-scope.js';
import { assignedPortfolioOnly, authOf } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { allocateCommercialNumber } from '../numbering/numbering.engine.js';
import * as accountingRepository from '../accounting/accounting.repository.js';
import { recordExplicitAccountingEvent, reverseAccountingEvent } from '../accounting/accounting-ledger.service.js';
import { legalClassAuthorized, interestClassAuthorized, fail, resolveCommercialAccess } from './account-gates.js';
import { assertDecisionAllowed } from './accounts.service.js';
import { balanceSnapshot, postMovement } from './account-ledger.service.js';
import { interestReconciliation } from './account-deposit-reconciliation.js';
import {
  accrualSegments, addDays, daysBetween, derivedUuid, fingerprint, historySchema, INTEREST_BLOCK_LABELS, minorText, moneyMinor,
  reversalCancelSchema, reversalDecisionSchema, reversalRequestSchema, settleSchema, termsCancelSchema, termsDecisionSchema,
  termsRequestSchema
} from './account-interest.rules.js';
import { clientDisplayName } from '../../shared/client-display-name.js';

/**
 * Intereses de ahorro (fase 3A, schema 173).
 *
 * Tres conceptos separados: el interés estimado del período en curso (solo se
 * calcula), el devengado (un tramo mensual cerrado: gasto por intereses contra
 * intereses por pagar) y el acreditado (un período cerrado: intereses por pagar
 * contra el pasivo de depósitos, con el movimiento INTEREST_CREDIT y su MOV). El
 * gasto se reconoce una sola vez; la acreditación liquida la obligación.
 *
 * La base calcula el bruto de cada tramo (`customer_account_interest_gross_173`)
 * y lo recalcula al insertar el devengo; este servicio solo traslada lo que ella
 * calcula. Ningún importe pasa por `Number`.
 *
 * Orden de bloqueos en cada paso: período contable (compartido) → cuenta, el
 * mismo que Caja y Contabilidad. Lo automático lo registra el ejecutor técnico
 * de 173; la liquidación anticipada antes de cerrar una cuenta, una persona.
 */

export interface InterestAccount {
  id: string; account_number: string; status: string; restriction: string; currency: string; branch_id: string;
  product_id: string; product_name: string; regulatory_class: string; accrues_interest: boolean;
  holder_first_name: string | null; holder_last_name: string | null;
}

export class InterestBlocked extends Error {
  constructor(readonly reason: keyof typeof INTEREST_BLOCK_LABELS, message?: string) {
    super(message ?? INTEREST_BLOCK_LABELS[reason]);
  }
}

export async function localToday(client: PoolClient, tenantId: string) {
  return (await client.query<{ today: string }>('SELECT account_interest_today_173($1)::text AS today', [tenantId])).rows[0]!.today;
}

const ACCOUNT_FIELDS = `a.id, a.account_number, a.status, a.restriction, a.currency, a.branch_id, a.product_id,
  v.name AS product_name, t.regulatory_class, t.accrues_interest, c.first_name AS holder_first_name,
  c.last_name AS holder_last_name`;
const ACCOUNT_FROM = `customer_accounts a
  JOIN account_product_versions v ON v.tenant_id = a.tenant_id AND v.id = a.product_version_id
  JOIN account_product_types t ON t.code = a.product_type
  LEFT JOIN customer_account_parties h ON h.tenant_id = a.tenant_id AND h.account_id = a.id
       AND h.role = 'PRIMARY_HOLDER' AND h.valid_until IS NULL
  LEFT JOIN clients c ON c.tenant_id = h.tenant_id AND c.id = h.client_id`;

/** Cuenta visible para el contexto (RLS de empresa y sucursal); `lock` la bloquea antes de escribir. */
export async function interestAccount(client: PoolClient, tenantId: string, accountId: string,
  lock: 'NONE' | 'UPDATE' | 'SKIP_LOCKED' = 'NONE') {
  if (lock !== 'NONE') {
    const locked = await client.query(`SELECT id FROM customer_accounts WHERE tenant_id=$1 AND id=$2
      FOR UPDATE${lock === 'SKIP_LOCKED' ? ' SKIP LOCKED' : ''}`, [tenantId, accountId]);
    if (!locked.rowCount) return null;
  }
  const result = await client.query<InterestAccount>(`SELECT ${ACCOUNT_FIELDS} FROM ${ACCOUNT_FROM}
    WHERE a.tenant_id = $1 AND a.id = $2`, [tenantId, accountId]);
  return result.rows[0] ?? null;
}

/** Cuentas por rol para la sucursal y moneda de la cuenta; sin las tres no hay devengo ni acreditación. */
export async function interestRoles(client: PoolClient, tenantId: string, branchId: string, currency: string) {
  const [expense, payable, liability] = await Promise.all([
    accountingRepository.resolveRole(client, { tenantId, branchId, role: 'CUSTOMER_SAVINGS_INTEREST_EXPENSE', currency }),
    accountingRepository.resolveRole(client, { tenantId, branchId, role: 'CUSTOMER_SAVINGS_INTEREST_PAYABLE', currency }),
    accountingRepository.resolveRole(client, { tenantId, branchId, role: 'CUSTOMER_DEPOSITS_LIABILITY', currency })
  ]);
  if (!expense || !payable || !liability) return null;
  return { expense: expense.accountId as string, payable: payable.accountId as string, liability: liability.accountId as string };
}

async function scalar(client: PoolClient, sql: string, values: unknown[]) {
  return (await client.query<{ value: string | null }>(sql, values)).rows[0]?.value ?? null;
}
export const accrualCursor = (client: PoolClient, tenantId: string, accountId: string) =>
  scalar(client, 'SELECT customer_account_interest_accrual_cursor_173($1,$2)::text AS value', [tenantId, accountId]);
export async function postingCursor(client: PoolClient, tenantId: string, accountId: string) {
  const externalCash = (await client.query<{ installed: boolean }>(
    "SELECT to_regprocedure('public.external_interest_cursor_226(uuid,uuid)') IS NOT NULL AS installed"
  )).rows[0]?.installed;
  if (externalCash) return scalar(client, 'SELECT public.external_interest_cursor_226($1,$2)::text AS value', [tenantId, accountId]);
  return scalar(client, `SELECT coalesce((SELECT max(period_end) + 1 FROM customer_account_interest_postings
      WHERE tenant_id=$1 AND account_id=$2), (SELECT min(period_start) FROM customer_account_interest_accruals
      WHERE tenant_id=$1 AND account_id=$2))::text AS value`, [tenantId, accountId]);
}
export const grossInterest = async (client: PoolClient, tenantId: string, accountId: string, from: string, to: string) =>
  (await scalar(client, 'SELECT customer_account_interest_gross_173($1,$2,$3::date,$4::date)::text AS value',
    [tenantId, accountId, from, to])) ?? '0';
const roundedText = async (client: PoolClient, gross: string) =>
  (await scalar(client, 'SELECT round($1::numeric, 2)::numeric(18,2)::text AS value', [gross]))!;
export const postingPeriodEnd = async (client: PoolClient, tenantId: string, productId: string, day: string) =>
  (await scalar(client, 'SELECT customer_account_interest_period_end_173($1,$2,$3::date)::text AS value', [tenantId, productId, day]))!;

/**
 * El paso cambió entre la lectura y el bloqueo de la cuenta (otra instancia lo
 * hizo): la transacción se deshace entera, incluido el MOV reservado, y se vuelve
 * a planificar. Nunca se confirma un número sin su comprobante.
 */
export class InterestChanged extends Error {
  constructor() { super('ACCOUNT_INTEREST_CHANGED'); }
}

/** Suma exacta de los devengos de un período de acreditación. */
export async function creditAmount(client: PoolClient, tenantId: string, accountId: string, start: string, end: string) {
  return (await scalar(client, `SELECT coalesce(sum(amount), 0)::numeric(18,2)::text AS value
      FROM customer_account_interest_accruals WHERE tenant_id=$1 AND account_id=$2 AND period_start >= $3::date
       AND period_end <= $4::date`, [tenantId, accountId, start, end]))!;
}

/**
 * Reserva el MOV antes de bloquear la cuenta, como el retiro y el depósito: así
 * dos operaciones nunca esperan una el número de la otra mientras la otra espera
 * la cuenta. Sin importe no se reserva nada.
 */
export async function reserveVoucher(client: PoolClient, tenantId: string, amount: string, today: string) {
  return moneyMinor(amount) > 0n ? allocateCommercialNumber(client, tenantId, 'ACCOUNT_VOUCHER', today) : null;
}

/** Lo que acreditaría una liquidación anticipada hoy: devengado sin acreditar más los tramos pendientes hasta ayer. */
async function settlementAmount(client: PoolClient, tenantId: string, accountId: string, yesterday: string) {
  const postingStart = await postingCursor(client, tenantId, accountId);
  let total = postingStart ? moneyMinor(await creditAmount(client, tenantId, accountId, postingStart, yesterday)) : 0n;
  const cursor = await accrualCursor(client, tenantId, accountId);
  if (cursor) {
    for (const segment of accrualSegments(cursor, yesterday, yesterday)) {
      total += moneyMinor(await roundedText(client, await grossInterest(client, tenantId, accountId, segment.start, segment.end)));
    }
  }
  return minorText(total);
}

/** El período contable de la fecha, compartido antes de bloquear la cuenta. */
export async function lockAccountingDate(client: PoolClient, tenantId: string, date: string) {
  const period = await accountingRepository.periodForDate(client, tenantId, date);
  if (!period || !['OPEN', 'REOPENED'].includes(period.status)) throw new InterestBlocked('ACCOUNTING_PERIOD_CLOSED');
}

export function creditable(account: InterestAccount) {
  return account.status === 'ACTIVE' && !['NO_CREDITS', 'TOTAL'].includes(account.restriction);
}

/** Un tramo de devengo: la base recalcula el bruto; con importe, su asiento gasto / intereses por pagar. */
export async function accrueSegment(client: PoolClient, input: {
  tenantId: string; account: InterestAccount; start: string; end: string; kind: 'REGULAR' | 'EARLY'; actorId: string;
  roles: NonNullable<Awaited<ReturnType<typeof interestRoles>>>;
}) {
  const { account } = input;
  const gross = await grossInterest(client, input.tenantId, account.id, input.start, input.end);
  const amount = await roundedText(client, gross);
  const positive = moneyMinor(amount) > 0n;
  const inserted = await client.query<{ id: string }>(`INSERT INTO customer_account_interest_accruals(tenant_id,account_id,
      product_id,branch_id,currency,kind,period_start,period_end,days,gross_interest,amount,status,created_by)
    VALUES($1,$2,$3,$4,$5,$6,$7::date,$8::date,($8::date - $7::date) + 1,$9::numeric,$10::numeric,$11,$12) RETURNING id`,
  [input.tenantId, account.id, account.product_id, account.branch_id, account.currency, input.kind, input.start, input.end,
    gross, amount, positive ? 'PROCESSING' : 'ACCRUED', input.actorId]);
  const accrualId = inserted.rows[0]!.id;
  if (positive) {
    const accounting = await recordExplicitAccountingEvent(client, {
      tenantId: input.tenantId, operationType: 'ACCOUNT_INTEREST_ACCRUAL', sourceType: 'customer_account_interest_accrual',
      sourceId: accrualId, branchId: account.branch_id, currency: account.currency, amount, operationalDate: input.end,
      description: `Intereses de ahorro devengados, cuenta ${account.account_number}, ${input.start} a ${input.end}.`,
      actorId: input.actorId,
      lines: [
        { accountId: input.roles.expense, direction: 'DEBIT', amount, branchId: account.branch_id,
          description: `Gasto por intereses de ahorro, cuenta ${account.account_number}` },
        { accountId: input.roles.payable, direction: 'CREDIT', amount, branchId: account.branch_id,
          description: `Intereses por pagar, cuenta ${account.account_number}` }
      ]
    });
    if (!accounting.posted || !accounting.eventId || !accounting.entryId) {
      fail(409, 'ACCOUNT_INTEREST_ACCOUNTING_NOT_POSTED', 'El devengo de intereses no se pudo contabilizar; no se registró.');
    }
    await client.query(`UPDATE customer_account_interest_accruals SET status='ACCRUED', accounting_event_id=$3,
        journal_entry_id=$4, version=version+1 WHERE tenant_id=$1 AND id=$2`,
    [input.tenantId, accrualId, accounting.eventId, accounting.entryId]);
  }
  await audit(client, input.tenantId, input.actorId, 'ACCOUNT_INTEREST_ACCRUED', 'customer-account', account.id,
    { accrualId, periodStart: input.start, periodEnd: input.end, amount, currency: account.currency, kind: input.kind });
  return { id: accrualId, amount };
}

async function rateSummary(client: PoolClient, tenantId: string, accountId: string, from: string, to: string) {
  return (await client.query<{ annual_rate: string; day_count: string; days: number }>(`SELECT annual_rate::text,
      day_count, count(*)::int AS days FROM customer_account_interest_daily_173($1,$2,$3::date,$4::date)
     WHERE remunerated GROUP BY annual_rate, day_count ORDER BY min(day)`, [tenantId, accountId, from, to])).rows
    .map(row => ({ annualRate: row.annual_rate, dayCount: row.day_count, days: row.days }));
}

function holder(account: InterestAccount) {
  return clientDisplayName({ firstName: account.holder_first_name, lastName: account.holder_last_name }) || null;
}

/** Datos del comprobante MOV: empresa, sucursal, operador (o el proceso automático), asiento y registro. */
async function voucherContext(client: PoolClient, tenantId: string, actorId: string, entryId: string, branchId: string) {
  const row = (await client.query<{ company: string | null; tax_id: string | null; tax_id_type: string | null; operator: string | null;
    branch: string | null; entry_number: string; recorded_at: string }>(`SELECT coalesce(o.legal_name, o.name) AS company,
      o.tax_id, o.tax_id_type, (SELECT name FROM users WHERE id=$2) AS operator,
      (SELECT name FROM branches WHERE tenant_id=$1 AND id=$4) AS branch,
      (SELECT entry_number::text FROM accounting_journal_entries WHERE tenant_id=$1 AND id=$3) AS entry_number,
      to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS recorded_at
    FROM financial_organizations_177 o WHERE o.id=$1`, [tenantId, actorId, entryId, branchId])).rows[0]!;
  return {
    company: { name: row.company, taxIdType: row.tax_id_type, taxId: row.tax_id }, branch: { name: row.branch },
    operator: { name: row.operator, automatic: actorId === INTEREST_EXECUTOR_ID },
    journalEntryNumber: row.entry_number, recordedAt: row.recorded_at
  };
}

/**
 * Un período de acreditación: suma exacta de sus devengos. Con importe, en la
 * misma transacción: asiento intereses por pagar / pasivo, comprobante MOV y el
 * crédito INTEREST_CREDIT con ese mismo hecho. Sin importe, queda NO_INTEREST.
 */
export async function creditPeriod(client: PoolClient, input: {
  tenantId: string; account: InterestAccount; start: string; end: string; kind: 'REGULAR' | 'EARLY'; actorId: string;
  today: string; roles: NonNullable<Awaited<ReturnType<typeof interestRoles>>>;
  /** MOV reservado antes de bloquear la cuenta (mismo orden que los retiros); null si no hay importe. */
  voucherNumber: string | null;
}) {
  const { account } = input;
  const amount = await creditAmount(client, input.tenantId, account.id, input.start, input.end);
  const positive = moneyMinor(amount) > 0n;
  if (positive !== (input.voucherNumber !== null)) throw new InterestChanged();
  const inserted = await client.query<{ id: string }>(`INSERT INTO customer_account_interest_postings(tenant_id,account_id,
      product_id,branch_id,currency,kind,period_start,period_end,amount,status,operational_date,created_by)
    VALUES($1,$2,$3,$4,$5,$6,$7::date,$8::date,$9::numeric,$10,$11::date,$12) RETURNING id`,
  [input.tenantId, account.id, account.product_id, account.branch_id, account.currency, input.kind, input.start, input.end,
    amount, positive ? 'PROCESSING' : 'NO_INTEREST', input.today, input.actorId]);
  const postingId = inserted.rows[0]!.id;
  let pieces: { eventId: string; entryId: string; voucherNumber: string; movementId: string } | null = null;
  if (positive) {
    const accounting = await recordExplicitAccountingEvent(client, {
      tenantId: input.tenantId, operationType: 'ACCOUNT_INTEREST_CREDIT', sourceType: 'customer_account_interest_posting',
      sourceId: postingId, branchId: account.branch_id, currency: account.currency, amount, operationalDate: input.today,
      description: `Intereses de ahorro acreditados, cuenta ${account.account_number}, ${input.start} a ${input.end}.`,
      actorId: input.actorId,
      lines: [
        { accountId: input.roles.payable, direction: 'DEBIT', amount, branchId: account.branch_id,
          description: `Liquidación de intereses por pagar, cuenta ${account.account_number}` },
        { accountId: input.roles.liability, direction: 'CREDIT', amount, branchId: account.branch_id,
          description: `Interés acreditado, cuenta ${account.account_number}` }
      ]
    });
    if (!accounting.posted || !accounting.eventId || !accounting.entryId) {
      fail(409, 'ACCOUNT_INTEREST_ACCOUNTING_NOT_POSTED', 'La acreditación de intereses no se pudo contabilizar; no se registró.');
    }
    const voucherNumber = input.voucherNumber!;
    const movement = await postMovement(client, {
      tenantId: input.tenantId, accountId: account.id, movementType: 'INTEREST_CREDIT', direction: 'CREDIT', amount,
      currency: account.currency, operationalDate: input.today, actorId: input.actorId, sourceModule: 'accounts',
      sourceType: 'customer_account_interest_posting', sourceId: postingId, idempotencyKey: postingId,
      description: `Intereses ${input.start} a ${input.end}`.slice(0, 500), correlationId: postingId,
      accountingEventId: accounting.eventId,
      documentReferences: [{ kind: 'ACCOUNT_VOUCHER', reference: voucherNumber },
        { kind: 'INTEREST_PERIOD', reference: `${input.start}/${input.end}` }]
    });
    const balance = await balanceSnapshot(client, input.tenantId, account.id);
    const snapshot = {
      documentType: 'ACCOUNT_INTEREST_CREDIT', voucherNumber, amount, currency: account.currency,
      ...await voucherContext(client, input.tenantId, input.actorId, accounting.entryId, account.branch_id),
      account: { accountNumber: account.account_number, productName: account.product_name, holderName: holder(account),
        ledgerBalanceAfter: balance.ledgerBalance },
      period: { start: input.start, end: input.end, kind: input.kind },
      rates: await rateSummary(client, input.tenantId, account.id, input.start, input.end),
      operationalDate: input.today, postingId
    };
    await client.query(`INSERT INTO customer_account_interest_vouchers(tenant_id,posting_id,reversal_id,document_type,
        voucher_number,snapshot,snapshot_sha256,issued_by) VALUES($1,$2,NULL,'ACCOUNT_INTEREST_CREDIT',$3,$4::jsonb,repeat('0',64),$5)`,
    [input.tenantId, postingId, voucherNumber, JSON.stringify(snapshot), input.actorId]);
    pieces = { eventId: accounting.eventId, entryId: accounting.entryId, voucherNumber, movementId: movement.id };
  }
  // Los devengos se enlazan mientras la acreditación sigue en curso (la guarda lo exige).
  await client.query(`UPDATE customer_account_interest_accruals SET status='CREDITED', posting_id=$2, version=version+1
     WHERE tenant_id=$1 AND account_id=$3 AND period_start >= $4::date AND period_end <= $5::date AND status='ACCRUED'`,
  [input.tenantId, postingId, account.id, input.start, input.end]);
  if (pieces) {
    await client.query(`UPDATE customer_account_interest_postings SET status='CREDITED', movement_id=$3, accounting_event_id=$4,
        journal_entry_id=$5, voucher_number=$6, version=version+1 WHERE tenant_id=$1 AND id=$2`,
    [input.tenantId, postingId, pieces.movementId, pieces.eventId, pieces.entryId, pieces.voucherNumber]);
  }
  await audit(client, input.tenantId, input.actorId, positive ? 'ACCOUNT_INTEREST_CREDITED' : 'ACCOUNT_INTEREST_NO_INTEREST',
    'customer-account', account.id, { postingId, periodStart: input.start, periodEnd: input.end, amount,
      currency: account.currency, kind: input.kind, voucherNumber: pieces?.voucherNumber ?? null,
      accountingEventId: pieces?.eventId ?? null, accountMovementId: pieces?.movementId ?? null });
  return { id: postingId, amount, ...pieces };
}

// ------------------------------------------------------------------ condiciones

const TERMS_FIELDS = `t.id, t.product_id AS "productId", t.remunerated, t.annual_rate::text AS "annualRate", t.day_count AS "dayCount",
  t.balance_basis AS "balanceBasis", t.min_balance::text AS "minBalance", t.posting_frequency AS "postingFrequency",
  t.suspended_policy AS "suspendedPolicy", t.tax_treatment AS "taxTreatment", t.tax_basis AS "taxBasis",
  t.effective_from::text AS "effectiveFrom", t.status, t.request_reason AS "requestReason", t.requested_at AS "requestedAt",
  rq.name AS "requestedByName", t.requested_by AS "requestedBy", t.decided_at AS "decidedAt", dc.name AS "decidedByName",
  t.decision_reason AS "decisionReason", t.cancelled_at AS "cancelledAt", t.version`;
const TERMS_FROM = `account_product_interest_terms t
  LEFT JOIN users rq ON rq.id = t.requested_by LEFT JOIN users dc ON dc.id = t.decided_by`;

type TermsRow = Record<string, unknown> & { id: string; status: string; requestedBy: string; effectiveFrom: string; version: number };

function termsView(row: TermsRow, userId: string, auth: ReturnType<typeof authOf>) {
  const { requestedBy, ...rest } = row;
  const pending = row.status === 'PENDING';
  return { ...rest, capabilities: {
    canDecide: pending && requestedBy !== userId && hasPermission(auth, 'accounts.interest.approve'),
    canCancel: pending && requestedBy === userId,
    selfDecisionBlocked: pending && requestedBy === userId
  } };
}

async function productRow(client: PoolClient, tenantId: string, productId: string) {
  const result = await client.query<{ id: string; name: string; accrues_interest: boolean; regulatory_class: string }>(
    `SELECT p.id, v.name, t.accrues_interest, t.regulatory_class FROM account_products p
       JOIN account_product_versions v ON v.tenant_id = p.tenant_id AND v.product_id = p.id AND v.version = p.current_version
       JOIN account_product_types t ON t.code = p.product_type WHERE p.tenant_id=$1 AND p.id=$2`, [tenantId, productId]);
  if (!result.rows[0]) fail(404, 'ACCOUNT_PRODUCT_NOT_FOUND', 'El producto no existe.');
  return result.rows[0];
}

export async function productInterestTerms(req: Request) {
  const auth = authOf(req);
  const productId = String(req.params.productId);
  return repository.withTenant(auth.tenantId, async client => {
    const product = await productRow(client, auth.tenantId, productId);
    const today = await localToday(client, auth.tenantId);
    const rows = (await client.query<TermsRow>(`SELECT ${TERMS_FIELDS} FROM ${TERMS_FROM}
      WHERE t.tenant_id=$1 AND t.product_id=$2 ORDER BY t.effective_from DESC, t.requested_at DESC LIMIT 100`,
    [auth.tenantId, productId])).rows;
    const approved = rows.filter(row => row.status === 'APPROVED');
    const current = approved.find(row => row.effectiveFrom <= today) ?? null;
    const scheduled = approved.filter(row => row.effectiveFrom > today);
    return {
      product: { id: product.id, name: product.name, accruesInterest: product.accrues_interest },
      today,
      current: current ? termsView(current, auth.userId, auth) : null,
      scheduled: scheduled.map(row => termsView(row, auth.userId, auth)),
      pending: rows.filter(row => row.status === 'PENDING').map(row => termsView(row, auth.userId, auth)),
      history: rows.map(row => termsView(row, auth.userId, auth)),
      capabilities: { canRequest: product.accrues_interest && hasPermission(auth, 'accounts.interest.manage'),
        canApprove: hasPermission(auth, 'accounts.interest.approve') }
    };
  });
}

export async function requestInterestTerms(req: Request) {
  const auth = authOf(req);
  const productId = String(req.params.productId);
  const data = termsRequestSchema.parse(req.body);
  const print = fingerprint([productId, auth.userId, data.remunerated, data.annualRate, data.dayCount, data.balanceBasis,
    data.minBalance, data.postingFrequency, data.suspendedPolicy, data.taxTreatment, data.taxBasis, data.effectiveFrom, data.reason]);
  return repository.withTenant(auth.tenantId, async client => {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 173))', [`${auth.tenantId}:interest-terms:${data.idempotencyKey}`]);
    const existing = await client.query<{ id: string; request_fingerprint: string }>(
      'SELECT id, request_fingerprint FROM account_product_interest_terms WHERE tenant_id=$1 AND idempotency_key=$2',
      [auth.tenantId, data.idempotencyKey]);
    if (existing.rows[0]) {
      if (existing.rows[0].request_fingerprint !== print) fail(409, 'IDEMPOTENCY_CONFLICT', 'Esa clave ya se usó para otra solicitud.');
      return { id: existing.rows[0].id, replayed: true };
    }
    const product = await productRow(client, auth.tenantId, productId);
    if (data.remunerated && !product.accrues_interest) {
      fail(409, 'ACCOUNT_PRODUCT_EXCEEDS_TYPE', 'El tipo de este producto no admite intereses.');
    }
    const inserted = await client.query<{ id: string }>(`INSERT INTO account_product_interest_terms(tenant_id,product_id,
        remunerated,annual_rate,day_count,balance_basis,min_balance,posting_frequency,suspended_policy,tax_treatment,tax_basis,
        effective_from,request_reason,requested_by,idempotency_key,request_fingerprint)
      VALUES($1,$2,$3,$4::numeric,$5,$6,$7::numeric,$8,$9,$10,$11,$12::date,$13,$14,$15,$16) RETURNING id`,
    [auth.tenantId, productId, data.remunerated, data.annualRate, data.dayCount, data.balanceBasis, data.minBalance,
      data.postingFrequency, data.suspendedPolicy, data.taxTreatment, data.taxBasis, data.effectiveFrom, data.reason,
      auth.userId, data.idempotencyKey, print]);
    await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_INTEREST_TERMS_REQUESTED', 'account-product', productId, {
      termsId: inserted.rows[0]!.id, remunerated: data.remunerated, annualRate: data.annualRate, dayCount: data.dayCount,
      balanceBasis: data.balanceBasis, minBalance: data.minBalance, postingFrequency: data.postingFrequency,
      suspendedPolicy: data.suspendedPolicy, effectiveFrom: data.effectiveFrom });
    return { id: inserted.rows[0]!.id, replayed: false };
  });
}

export async function pendingInterestTerms(req: Request) {
  const auth = authOf(req);
  return repository.withTenant(auth.tenantId, async client => {
    const rows = (await client.query<TermsRow & { productName: string }>(`SELECT ${TERMS_FIELDS}, v.name AS "productName"
      FROM ${TERMS_FROM} JOIN account_products p ON p.tenant_id = t.tenant_id AND p.id = t.product_id
      JOIN account_product_versions v ON v.tenant_id = p.tenant_id AND v.product_id = p.id AND v.version = p.current_version
      WHERE t.tenant_id=$1 AND t.status='PENDING' ORDER BY t.requested_at`, [auth.tenantId])).rows;
    return { items: rows.map(row => termsView(row, auth.userId, auth)) };
  });
}

export async function decideInterestTerms(req: Request, decision: 'APPROVED' | 'REJECTED') {
  const auth = authOf(req);
  const termsId = String(req.params.termsId);
  const data = termsDecisionSchema.parse(req.body ?? {});
  if (decision === 'REJECTED' && (data.reason ?? '').trim().length < 3) {
    fail(400, 'ACCOUNT_INTEREST_REASON_REQUIRED', 'Indica el motivo del rechazo.');
  }
  return repository.withTenant(auth.tenantId, async client => {
    const row = (await client.query<{ requested_by: string; status: string; version: number; product_id: string }>(
      `SELECT requested_by, status, version, product_id FROM account_product_interest_terms
        WHERE tenant_id=$1 AND id=$2 FOR UPDATE`, [auth.tenantId, termsId])).rows[0];
    if (!row) fail(404, 'ACCOUNT_INTEREST_TERMS_NOT_FOUND', 'La solicitud de condiciones no existe.');
    if (row.requested_by === auth.userId) {
      fail(403, 'ACCOUNT_INTEREST_SELF_DECISION', 'Quien solicita las condiciones no las decide: corresponde a otra persona.');
    }
    if (row.status !== 'PENDING' || row.version !== data.version) {
      fail(409, 'ACCOUNT_INTEREST_TERMS_CHANGED', 'La solicitud cambió o ya se decidió: vuelve a cargarla.');
    }
    if (decision === 'APPROVED') {
      const access = await resolveCommercialAccess(client, auth.tenantId);
      if (!access.available) fail(403, 'ACCOUNTS_MODULE_UNAVAILABLE', INTEREST_BLOCK_LABELS.COMMERCIAL_UNAVAILABLE);
    }
    await client.query(`UPDATE account_product_interest_terms SET status=$3, decided_by=$4, decision_reason=$5,
        decided_at=CURRENT_TIMESTAMP, version=version+1 WHERE tenant_id=$1 AND id=$2`,
    [auth.tenantId, termsId, decision, auth.userId, data.reason?.trim() || null]);
    await audit(client, auth.tenantId, auth.userId,
      decision === 'APPROVED' ? 'ACCOUNT_INTEREST_TERMS_APPROVED' : 'ACCOUNT_INTEREST_TERMS_REJECTED',
      'account-product', row.product_id, { termsId, reason: data.reason ?? null });
    return { id: termsId, status: decision };
  });
}

export async function cancelInterestTerms(req: Request) {
  const auth = authOf(req);
  const termsId = String(req.params.termsId);
  const data = termsCancelSchema.parse(req.body);
  return repository.withTenant(auth.tenantId, async client => {
    const row = (await client.query<{ requested_by: string; status: string; version: number; product_id: string }>(
      `SELECT requested_by, status, version, product_id FROM account_product_interest_terms
        WHERE tenant_id=$1 AND id=$2 FOR UPDATE`, [auth.tenantId, termsId])).rows[0];
    if (!row) fail(404, 'ACCOUNT_INTEREST_TERMS_NOT_FOUND', 'La solicitud de condiciones no existe.');
    if (row.requested_by !== auth.userId) fail(403, 'ACCOUNT_INTEREST_CANCEL_FORBIDDEN', 'Solo quien la solicitó la cancela.');
    if (row.status !== 'PENDING' || row.version !== data.version) {
      fail(409, 'ACCOUNT_INTEREST_TERMS_CHANGED', 'La solicitud cambió o ya se decidió: vuelve a cargarla.');
    }
    await client.query(`UPDATE account_product_interest_terms SET status='CANCELLED', cancelled_by=$3,
        cancelled_at=CURRENT_TIMESTAMP, decision_reason=$4, version=version+1 WHERE tenant_id=$1 AND id=$2`,
    [auth.tenantId, termsId, auth.userId, data.reason]);
    await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_INTEREST_TERMS_CANCELLED', 'account-product', row.product_id,
      { termsId, reason: data.reason });
    return { id: termsId, status: 'CANCELLED' };
  });
}

// ------------------------------------------------------------------ consulta por cuenta

async function blockReason(client: PoolClient, tenantId: string, account: InterestAccount) {
  if (!(await resolveCommercialAccess(client, tenantId, 'RETURN')).available) return 'COMMERCIAL_UNAVAILABLE' as const;
  if (!(await legalClassAuthorized(client, tenantId, account.regulatory_class))) return 'AUTHORIZATION_REQUIRED' as const;
  if (!(await interestClassAuthorized(client,tenantId,account.regulatory_class))) return 'FISCAL_TREATMENT_UNSUPPORTED' as const;
  if (!(await interestRoles(client, tenantId, account.branch_id, account.currency))) return 'ACCOUNTING_NOT_CONFIGURED' as const;
  return null;
}

const POSTING_FIELDS = `p.id, p.kind, p.period_start::text AS "periodStart", p.period_end::text AS "periodEnd", p.amount::text AS amount,
  p.currency, p.status, p.operational_date::text AS "creditedOn", p.voucher_number AS "voucherNumber",
  p.movement_id AS "movementId", e.entry_number::text AS "journalEntryNumber", p.created_at AS "createdAt",
  r.id AS "reversalId", r.status AS "reversalStatus", r.voucher_number AS "reversalVoucherNumber",
  r.reason AS "reversalReason", r.version AS "reversalVersion", r.requested_by AS "reversalRequestedBy"`;
const POSTING_FROM = `customer_account_interest_postings p
  LEFT JOIN accounting_journal_entries e ON e.tenant_id = p.tenant_id AND e.id = p.journal_entry_id
  LEFT JOIN LATERAL (SELECT x.* FROM customer_account_interest_reversals x WHERE x.tenant_id = p.tenant_id
     AND x.posting_id = p.id ORDER BY x.requested_at DESC LIMIT 1) r ON true`;

export async function accountInterest(req: Request) {
  const auth = authOf(req);
  const accountId = String(req.params.accountId);
  const query = historySchema.parse(req.query);
  return repository.withTenant(auth.tenantId, async client => {
    const account = await interestAccount(client, auth.tenantId, accountId);
    if (!account) fail(404, 'ACCOUNT_NOT_FOUND', 'La cuenta no existe.');
    const today = await localToday(client, auth.tenantId);
    const terms = (await client.query<TermsRow>(`SELECT ${TERMS_FIELDS} FROM ${TERMS_FROM}
      WHERE t.tenant_id=$1 AND t.product_id=$2 AND t.status='APPROVED' ORDER BY t.effective_from DESC LIMIT 20`,
    [auth.tenantId, account.product_id])).rows;
    const current = terms.find(row => row.effectiveFrom <= today) ?? null;
    const next = [...terms].reverse().find(row => row.effectiveFrom > today) ?? null;
    const start = await scalar(client, 'SELECT customer_account_interest_start_173($1,$2)::text AS value', [auth.tenantId, accountId]);
    const cursor = await accrualCursor(client, auth.tenantId, accountId);
    const credited = (await client.query<{ total: string; last: string | null }>(`SELECT coalesce(sum(amount)
        FILTER (WHERE status='CREDITED'), 0)::numeric(20,2)::text AS total, max(operational_date) FILTER (WHERE status='CREDITED')::text AS last
        FROM customer_account_interest_postings WHERE tenant_id=$1 AND account_id=$2`, [auth.tenantId, accountId])).rows[0]!;
    const externalCash = (await client.query<{ installed: boolean }>(
      "SELECT to_regclass('public.external_interest_cash_postings_226') IS NOT NULL AS installed"
    )).rows[0]?.installed;
    const externalBank = externalCash && (await client.query<{installed:boolean}>(
      "SELECT to_regclass('public.interest_bank_facts_227') IS NOT NULL AS installed"
    )).rows[0]?.installed;
    const accrued = (await scalar(client, `SELECT (coalesce(sum(amount),0)
        ${externalCash ? `- coalesce((SELECT sum(CASE p.kind WHEN 'PAYMENT' THEN p.gross ELSE -p.gross END)
          FROM external_interest_cash_postings_226 p WHERE (p.tenant_id,p.account_id)=($1,$2)),0)` : ''}
        ${externalBank ? `- coalesce((SELECT sum(CASE p.kind WHEN 'PAYMENT' THEN p.gross ELSE -p.gross END)
          FROM interest_bank_facts_227 p WHERE (p.tenant_id,p.account_id)=($1,$2)),0)` : ''}
        )::numeric(20,2)::text AS value
        FROM customer_account_interest_accruals WHERE tenant_id=$1 AND account_id=$2 AND status IN ('PROCESSING','ACCRUED')`,
    [auth.tenantId, accountId]))!;
    // Estimado: lo calculado desde el último devengo hasta hoy (saldo actual al cierre de hoy). No es saldo ni disponible.
    const estimated = cursor && cursor <= today
      ? await roundedText(client, await grossInterest(client, auth.tenantId, accountId, cursor, today)) : '0.00';
    const postingStart = await postingCursor(client, auth.tenantId, accountId) ?? start;
    const nextCredit = postingStart && account.status !== 'CLOSED' && current?.remunerated
      ? addDays(await postingPeriodEnd(client, auth.tenantId, account.product_id, postingStart), 1) : null;
    const total = (await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM customer_account_interest_postings
        WHERE tenant_id=$1 AND account_id=$2`, [auth.tenantId, accountId])).rows[0]!.n;
    const history = (await client.query<Record<string, unknown> & { status: string; reversalStatus: string | null;
      reversalRequestedBy: string | null }>(`SELECT ${POSTING_FIELDS} FROM ${POSTING_FROM}
      WHERE p.tenant_id=$1 AND p.account_id=$2 ORDER BY p.period_start DESC LIMIT $3 OFFSET $4`,
    [auth.tenantId, accountId, query.pageSize, (query.page - 1) * query.pageSize])).rows;
    const reason = await blockReason(client, auth.tenantId, account);
    const pendingInterest = moneyMinor(accrued) > 0n || moneyMinor(estimated) > 0n;
    const canReverse = hasPermission(auth, 'accounts.interest.reverse');
    return {
      accountId, currency: account.currency, today,
      remunerated: Boolean(current?.remunerated), firstAccrualDay: start,
      currentTerms: current ? termsView(current, auth.userId, auth) : null,
      nextTerms: next ? termsView(next, auth.userId, auth) : null,
      creditedTotal: credited.total, lastCreditedOn: credited.last,
      accruedPending: accrued, estimatedSinceLastAccrual: estimated, estimatedFrom: cursor,
      nextCreditDate: nextCredit,
      blocked: reason ? { reason, message: INTEREST_BLOCK_LABELS[reason] } : (!creditable(account) && account.status !== 'CLOSED'
        ? { reason: 'ACCOUNT_NOT_CREDITABLE', message: INTEREST_BLOCK_LABELS.ACCOUNT_NOT_CREDITABLE } : null),
      history: history.map(({ reversalRequestedBy, ...row }) => ({ ...row, capabilities: {
        canRequestReversal: canReverse && row.status === 'CREDITED' && !['PENDING', 'REVIEW_REQUIRED'].includes(row.reversalStatus ?? ''),
        canDecideReversal: row.reversalStatus === 'PENDING' && reversalRequestedBy !== auth.userId
          && hasPermission(auth, 'accounts.interest.approve'),
        canCancelReversal: ['PENDING', 'REVIEW_REQUIRED'].includes(row.reversalStatus ?? '')
          && (reversalRequestedBy === auth.userId || hasPermission(auth, 'accounts.interest.approve'))
      } })),
      total, page: query.page, pageSize: query.pageSize,
      capabilities: {
        canSettle: hasPermission(auth, 'accounts.interest.manage') && account.status === 'ACTIVE' && creditable(account)
          && pendingInterest && !reason
      }
    };
  });
}

export async function accountInterestDaily(req: Request) {
  const auth = authOf(req);
  const accountId = String(req.params.accountId);
  const from = String(req.query.from ?? ''), to = String(req.query.to ?? '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) {
    fail(400, 'ACCOUNT_INTEREST_RANGE_INVALID', 'Indica un rango de fechas válido.');
  }
  return repository.withTenant(auth.tenantId, async client => {
    const account = await interestAccount(client, auth.tenantId, accountId);
    if (!account) fail(404, 'ACCOUNT_NOT_FOUND', 'La cuenta no existe.');
    if (daysBetween(from, to) > 366) {
      fail(400, 'ACCOUNT_INTEREST_RANGE_TOO_LONG', 'Consulta como máximo un año a la vez.');
    }
    const rows = (await client.query(`SELECT day::text, ledger_balance::text AS "ledgerBalance", held_balance::text AS "heldBalance",
        eligible_balance::text AS "eligibleBalance", account_status AS "accountStatus", remunerated, annual_rate::text AS "annualRate",
        day_count AS "dayCount", daily_interest::text AS "dailyInterest"
      FROM customer_account_interest_daily_173($1,$2,$3::date,$4::date)`, [auth.tenantId, accountId, from, to])).rows;
    const gross = await grossInterest(client, auth.tenantId, accountId, from, to);
    return { accountId, from, to, items: rows, gross, rounded: await roundedText(client, gross) };
  });
}

// ------------------------------------------------------------------ liquidación anticipada

/**
 * Devenga hasta ayer y acredita hoy (kind EARLY), por una persona con
 * `accounts.interest.manage`, para poder cerrar la cuenta sin interés pendiente.
 */
export async function settleAccountInterest(req: Request) {
  const auth = authOf(req);
  const accountId = String(req.params.accountId);
  const data = settleSchema.parse(req.body);
  await assertDecisionAllowed(req, accountId, 'INTEREST_SETTLEMENT');
  return repository.withTenant(auth.tenantId, async client => {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 173))', [`${auth.tenantId}:interest-settle:${data.idempotencyKey}`]);
    const replay = await client.query<{ entity_id: string; metadata: { postingId: string; accountId: string } }>(
      `SELECT entity_id, metadata FROM audit_logs WHERE tenant_id=$1 AND action='ACCOUNT_INTEREST_SETTLED'
        AND metadata->>'idempotencyKey' = $2 LIMIT 1`, [auth.tenantId, data.idempotencyKey]);
    if (replay.rows[0]) {
      if (replay.rows[0].metadata.accountId !== accountId) fail(409, 'IDEMPOTENCY_CONFLICT', 'Esa clave ya se usó para otra cuenta.');
      return { replayed: true, postingId: replay.rows[0].metadata.postingId };
    }
    return settleInterestInTransaction(client, auth, accountId, data);
  });
}

/**
 * Liquidación anticipada hasta ayer en la transacción del llamador (sin replay; lo hace
 * quien llama). También la usa el cierre en un paso (187) antes de entregar el saldo.
 */
export async function settleInterestInTransaction(client: PoolClient, auth: ReturnType<typeof authOf>, accountId: string,
  data: { reason: string; idempotencyKey: string }) {
  const today = await localToday(client, auth.tenantId);
  const yesterday = addDays(today, -1);
  const peek = await interestAccount(client, auth.tenantId, accountId);
  if (!peek) fail(404, 'ACCOUNT_NOT_FOUND', 'La cuenta no existe.');
  const reason = await blockReason(client, auth.tenantId, peek);
  if (reason) fail(409, `ACCOUNT_INTEREST_${reason}`, INTEREST_BLOCK_LABELS[reason]);
  try { await lockAccountingDate(client, auth.tenantId, today); } catch (error) {
    if (error instanceof InterestBlocked) fail(409, 'ACCOUNTING_PERIOD_CLOSED', 'El período contable de hoy no admite operaciones.');
    throw error;
  }
  const expected = await settlementAmount(client, auth.tenantId, accountId, yesterday);
  const voucherNumber = await reserveVoucher(client, auth.tenantId, expected, today);
  const account = (await interestAccount(client, auth.tenantId, accountId, 'UPDATE'))!;
  if (!creditable(account)) fail(409, 'ACCOUNT_INTEREST_ACCOUNT_NOT_CREDITABLE', INTEREST_BLOCK_LABELS.ACCOUNT_NOT_CREDITABLE);
  if (await settlementAmount(client, auth.tenantId, accountId, yesterday) !== expected) {
    fail(409, 'ACCOUNT_INTEREST_CHANGED', 'Los intereses de la cuenta cambiaron mientras se liquidaban: vuelve a intentarlo.');
  }
  const roles = (await interestRoles(client, auth.tenantId, account.branch_id, account.currency))!;
  const cursor = await accrualCursor(client, auth.tenantId, accountId);
  if (cursor) {
    for (const segment of accrualSegments(cursor, yesterday, yesterday)) {
      await lockAccountingDate(client, auth.tenantId, segment.end).catch(error => {
        if (error instanceof InterestBlocked) fail(409, 'ACCOUNTING_PERIOD_CLOSED', `El período contable de ${segment.end} no admite el devengo.`);
        throw error;
      });
      await accrueSegment(client, { tenantId: auth.tenantId, account, start: segment.start, end: segment.end,
        kind: 'EARLY', actorId: auth.userId, roles });
    }
  }
  const postingStart = await postingCursor(client, auth.tenantId, accountId);
  if (!postingStart || postingStart > yesterday) {
    fail(409, 'ACCOUNT_INTEREST_NOTHING_TO_SETTLE', 'No hay intereses pendientes de liquidar hasta ayer.');
  }
  const posting = await creditPeriod(client, { tenantId: auth.tenantId, account, start: postingStart, end: yesterday,
    kind: 'EARLY', actorId: auth.userId, today, roles, voucherNumber });
  await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_INTEREST_SETTLED', 'customer-account', accountId,
    { postingId: posting.id, accountId, amount: posting.amount, reason: data.reason, idempotencyKey: data.idempotencyKey,
      periodStart: postingStart, periodEnd: yesterday });
  return { replayed: false, postingId: posting.id, amount: posting.amount, voucherNumber: posting.voucherNumber ?? null };
}

/** Intereses por liquidar hasta ayer (devengado sin acreditar más lo aún no devengado). */
export async function pendingInterestUntilYesterday(client: PoolClient, tenantId: string, accountId: string) {
  return settlementAmount(client, tenantId, accountId, addDays(await localToday(client, tenantId), -1));
}

// ------------------------------------------------------------------ reversos

interface ReversalRow {
  id: string; posting_id: string; account_id: string; status: string; amount: string; currency: string;
  requested_by: string; decided_by: string | null; version: number; reason: string;
}

export async function requestInterestReversal(req: Request) {
  const auth = authOf(req);
  const postingId = String(req.params.postingId);
  const data = reversalRequestSchema.parse(req.body);
  return repository.withTenant(auth.tenantId, async client => {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 173))', [`${auth.tenantId}:interest-reversal:${data.idempotencyKey}`]);
    const print = fingerprint([postingId, auth.userId, data.reason]);
    const existing = await client.query<{ id: string; request_fingerprint: string }>(
      'SELECT id, request_fingerprint FROM customer_account_interest_reversals WHERE tenant_id=$1 AND idempotency_key=$2',
      [auth.tenantId, data.idempotencyKey]);
    if (existing.rows[0]) {
      if (existing.rows[0].request_fingerprint !== print) fail(409, 'IDEMPOTENCY_CONFLICT', 'Esa clave ya se usó para otra solicitud.');
      return { id: existing.rows[0].id, replayed: true };
    }
    const posting = (await client.query<{ account_id: string; branch_id: string; currency: string; amount: string; status: string }>(
      `SELECT account_id, branch_id, currency, amount::text, status FROM customer_account_interest_postings
        WHERE tenant_id=$1 AND id=$2`, [auth.tenantId, postingId])).rows[0];
    if (!posting || !(await interestAccount(client, auth.tenantId, posting.account_id))) {
      fail(404, 'ACCOUNT_INTEREST_POSTING_NOT_FOUND', 'La acreditación no existe.');
    }
    if (posting.status !== 'CREDITED') fail(409, 'ACCOUNT_INTEREST_REVERSAL_INVALID', 'Solo se revierte una acreditación vigente.');
    const inserted = await client.query<{ id: string }>(`INSERT INTO customer_account_interest_reversals(tenant_id,posting_id,
        account_id,branch_id,currency,amount,reason,requested_by,idempotency_key,request_fingerprint)
      VALUES($1,$2,$3,$4,$5,$6::numeric,$7,$8,$9,$10) RETURNING id`,
    [auth.tenantId, postingId, posting.account_id, posting.branch_id, posting.currency, posting.amount, data.reason,
      auth.userId, data.idempotencyKey, print]);
    await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_INTEREST_REVERSAL_REQUESTED', 'customer-account', posting.account_id,
      { reversalId: inserted.rows[0]!.id, postingId, amount: posting.amount, currency: posting.currency, reason: data.reason });
    return { id: inserted.rows[0]!.id, replayed: false };
  });
}

async function lockedReversal(client: PoolClient, tenantId: string, reversalId: string) {
  const row = (await client.query<ReversalRow>(`SELECT id, posting_id, account_id, status, amount::text, currency, requested_by,
      decided_by, version, reason FROM customer_account_interest_reversals WHERE tenant_id=$1 AND id=$2 FOR UPDATE`,
  [tenantId, reversalId])).rows[0];
  if (!row || !(await interestAccount(client, tenantId, row.account_id))) {
    fail(404, 'ACCOUNT_INTEREST_REVERSAL_NOT_FOUND', 'La solicitud de reverso no existe.');
  }
  return row;
}

/**
 * Aprobar ejecuta en la misma transacción: asientos inversos canónicos de la
 * acreditación y de cada devengo, compensación INTEREST_CREDIT y MOV de reverso.
 * Sin disponible suficiente nace REVIEW_REQUIRED, sin dinero.
 */
export async function decideInterestReversal(req: Request, decision: 'APPROVE' | 'REJECT') {
  const auth = authOf(req);
  const reversalId = String(req.params.reversalId);
  const data = reversalDecisionSchema.parse(req.body ?? {});
  if (decision === 'REJECT' && (data.reason ?? '').trim().length < 3) {
    fail(400, 'ACCOUNT_INTEREST_REASON_REQUIRED', 'Indica el motivo del rechazo.');
  }
  const peek = await repository.withTenant(auth.tenantId, client => lockedReversal(client, auth.tenantId, reversalId));
  if (peek.requested_by === auth.userId) {
    fail(403, 'ACCOUNT_INTEREST_SELF_DECISION', 'Quien solicita el reverso no lo decide: corresponde a otra persona.');
  }
  await assertDecisionAllowed(req, peek.account_id, 'INTEREST_REVERSAL');
  return repository.withTenant(auth.tenantId, async client => {
    const today = await localToday(client, auth.tenantId);
    if (decision === 'APPROVE') {
      try { await lockAccountingDate(client, auth.tenantId, today); } catch (error) {
        if (error instanceof InterestBlocked) fail(409, 'ACCOUNTING_PERIOD_CLOSED', 'El período contable de hoy no admite operaciones.');
        throw error;
      }
    }
    // El MOV del reverso se reserva antes de bloquear la cuenta (mismo orden que los retiros), solo si hay fondos.
    const sufficient = async () => {
      const current = await balanceSnapshot(client, auth.tenantId, peek.account_id);
      const state = await interestAccount(client, auth.tenantId, peek.account_id);
      return { balance: current, ok: moneyMinor(current.availableBalance ?? '0') >= moneyMinor(peek.amount)
        && ['ACTIVE', 'SUSPENDED'].includes(state?.status ?? '') };
    };
    const before = decision === 'APPROVE' ? await sufficient() : null;
    const voucherNumber = before?.ok ? await allocateCommercialNumber(client, auth.tenantId, 'ACCOUNT_VOUCHER', today) : null;
    const account = (await interestAccount(client, auth.tenantId, peek.account_id, 'UPDATE'))!;
    const row = await lockedReversal(client, auth.tenantId, reversalId);
    if (row.status !== 'PENDING' || row.version !== data.version) {
      fail(409, 'ACCOUNT_INTEREST_REVERSAL_CHANGED', 'La solicitud cambió o ya se decidió: vuelve a cargarla.');
    }
    if (before && (await sufficient()).ok !== before.ok) {
      fail(409, 'ACCOUNT_INTEREST_REVERSAL_CHANGED', 'El saldo de la cuenta cambió mientras se decidía: vuelve a intentarlo.');
    }
    if (decision === 'REJECT') {
      await client.query(`UPDATE customer_account_interest_reversals SET status='REJECTED', decided_by=$3, decision_reason=$4,
          version=version+1 WHERE tenant_id=$1 AND id=$2`, [auth.tenantId, reversalId, auth.userId, data.reason!.trim()]);
      await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_INTEREST_REVERSAL_REJECTED', 'customer-account', row.account_id,
        { reversalId, postingId: row.posting_id, reason: data.reason });
      return { id: reversalId, status: 'REJECTED' };
    }
    const balance = before!.balance;
    // El disponible (contable − retenido − mínimo) decide: nunca se consumen retenciones ni se deja saldo negativo.
    if (!before!.ok) {
      await client.query(`UPDATE customer_account_interest_reversals SET status='REVIEW_REQUIRED', decided_by=$3,
          decision_reason=$4, version=version+1 WHERE tenant_id=$1 AND id=$2`,
      [auth.tenantId, reversalId, auth.userId, data.reason?.trim() || null]);
      await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_INTEREST_REVERSAL_REVIEW_REQUIRED', 'customer-account', row.account_id,
        { reversalId, postingId: row.posting_id, amount: row.amount, available: balance.availableBalance });
      return { id: reversalId, status: 'REVIEW_REQUIRED' };
    }
    await client.query(`UPDATE customer_account_interest_reversals SET status='PROCESSING', decided_by=$3, decision_reason=$4,
        version=version+1 WHERE tenant_id=$1 AND id=$2`, [auth.tenantId, reversalId, auth.userId, data.reason?.trim() || null]);
    const posting = (await client.query<{ movement_id: string; voucher_number: string; period_start: string; period_end: string }>(
      `SELECT movement_id, voucher_number, period_start::text, period_end::text FROM customer_account_interest_postings
        WHERE tenant_id=$1 AND id=$2 FOR UPDATE`, [auth.tenantId, row.posting_id])).rows[0]!;
    const reasonText = `Reverso de intereses: ${row.reason}`.slice(0, 480);
    const inverse = await reverseAccountingEvent(client, { tenantId: auth.tenantId, operationType: 'ACCOUNT_INTEREST_CREDIT',
      sourceType: 'customer_account_interest_posting', sourceId: row.posting_id, operationalDate: today, reason: reasonText,
      actorId: auth.userId });
    if (!inverse.reversed || !inverse.reversalEventId || !inverse.reversalEntryId) {
      fail(409, 'ACCOUNT_INTEREST_ACCOUNTING_NOT_POSTED', 'El reverso no se pudo contabilizar; no se registró.');
    }
    const accruals = (await client.query<{ id: string; amount: string }>(`SELECT id, amount::text FROM customer_account_interest_accruals
        WHERE tenant_id=$1 AND posting_id=$2 ORDER BY period_start FOR UPDATE`, [auth.tenantId, row.posting_id])).rows;
    for (const accrual of accruals) {
      if (moneyMinor(accrual.amount) > 0n) {
        const reversed = await reverseAccountingEvent(client, { tenantId: auth.tenantId, operationType: 'ACCOUNT_INTEREST_ACCRUAL',
          sourceType: 'customer_account_interest_accrual', sourceId: accrual.id, operationalDate: today, reason: reasonText,
          actorId: auth.userId });
        if (!reversed.reversed) fail(409, 'ACCOUNT_INTEREST_ACCOUNTING_NOT_POSTED', 'El reverso del devengo no se pudo contabilizar.');
      }
    }
    const movement = await postMovement(client, {
      tenantId: auth.tenantId, accountId: row.account_id, movementType: 'INTEREST_CREDIT', direction: 'DEBIT', amount: row.amount,
      currency: row.currency, operationalDate: today, actorId: auth.userId, sourceModule: 'accounts',
      sourceType: 'customer_account_interest_reversal', sourceId: reversalId, idempotencyKey: derivedUuid(`${reversalId}:compensation`),
      description: `Reverso de intereses ${posting.period_start} a ${posting.period_end}`.slice(0, 500), correlationId: reversalId,
      accountingEventId: inverse.reversalEventId, reversalOf: posting.movement_id,
      documentReferences: [{ kind: 'ACCOUNT_VOUCHER', reference: voucherNumber! },
        { kind: 'REVERSAL_OF_VOUCHER', reference: posting.voucher_number }]
    });
    await client.query(`UPDATE customer_account_interest_accruals SET status='REVERSED', version=version+1
       WHERE tenant_id=$1 AND posting_id=$2`, [auth.tenantId, row.posting_id]);
    await client.query(`UPDATE customer_account_interest_postings SET status='REVERSED', version=version+1
       WHERE tenant_id=$1 AND id=$2`, [auth.tenantId, row.posting_id]);
    const after = await balanceSnapshot(client, auth.tenantId, row.account_id);
    const snapshot = {
      documentType: 'ACCOUNT_INTEREST_REVERSAL', voucherNumber, amount: row.amount, currency: row.currency,
      ...await voucherContext(client, auth.tenantId, auth.userId, inverse.reversalEntryId, account.branch_id),
      account: { accountNumber: account.account_number, productName: account.product_name, holderName: holder(account),
        ledgerBalanceAfter: after.ledgerBalance },
      period: { start: posting.period_start, end: posting.period_end }, originalVoucherNumber: posting.voucher_number,
      reason: row.reason, operationalDate: today, postingId: row.posting_id, reversalId
    };
    await client.query(`INSERT INTO customer_account_interest_vouchers(tenant_id,posting_id,reversal_id,document_type,
        voucher_number,snapshot,snapshot_sha256,issued_by) VALUES($1,$2,$3,'ACCOUNT_INTEREST_REVERSAL',$4,$5::jsonb,repeat('0',64),$6)`,
    [auth.tenantId, row.posting_id, reversalId, voucherNumber, JSON.stringify(snapshot), auth.userId]);
    await client.query(`UPDATE customer_account_interest_reversals SET status='EXECUTED', operational_date=$3::date, movement_id=$4,
        accounting_event_id=$5, journal_entry_id=$6, voucher_number=$7, version=version+1 WHERE tenant_id=$1 AND id=$2`,
    [auth.tenantId, reversalId, today, movement.id, inverse.reversalEventId, inverse.reversalEntryId, voucherNumber]);
    await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_INTEREST_REVERSED', 'customer-account', row.account_id,
      { reversalId, postingId: row.posting_id, amount: row.amount, currency: row.currency, voucherNumber,
        accountingEventId: inverse.reversalEventId, accountMovementId: movement.id });
    return { id: reversalId, status: 'EXECUTED', voucherNumber };
  });
}

export async function cancelInterestReversal(req: Request) {
  const auth = authOf(req);
  const reversalId = String(req.params.reversalId);
  const data = reversalCancelSchema.parse(req.body);
  return repository.withTenant(auth.tenantId, async client => {
    const row = await lockedReversal(client, auth.tenantId, reversalId);
    if (row.requested_by !== auth.userId && !hasPermission(auth, 'accounts.interest.approve')) {
      fail(403, 'ACCOUNT_INTEREST_CANCEL_FORBIDDEN', 'Cancela quien la solicitó o quien decide reversos.');
    }
    if (!['PENDING', 'REVIEW_REQUIRED'].includes(row.status) || row.version !== data.version) {
      fail(409, 'ACCOUNT_INTEREST_REVERSAL_CHANGED', 'La solicitud cambió o ya se decidió: vuelve a cargarla.');
    }
    await client.query(`UPDATE customer_account_interest_reversals SET status='CANCELLED', closed_by=$3, close_reason=$4,
        closed_at=CURRENT_TIMESTAMP, version=version+1 WHERE tenant_id=$1 AND id=$2`, [auth.tenantId, reversalId, auth.userId, data.reason]);
    await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_INTEREST_REVERSAL_CANCELLED', 'customer-account', row.account_id,
      { reversalId, postingId: row.posting_id, reason: data.reason });
    return { id: reversalId, status: 'CANCELLED' };
  });
}

export async function pendingInterestReversals(req: Request) {
  const auth = authOf(req);
  return repository.withTenant(auth.tenantId, async client => {
    const rows = (await client.query<Record<string, unknown> & { requestedBy: string; status: string }>(`SELECT r.id,
        r.posting_id AS "postingId", r.account_id AS "accountId", a.account_number AS "accountNumber", r.amount::text AS amount,
        r.currency, r.status, r.reason, r.requested_at AS "requestedAt", u.name AS "requestedByName", r.requested_by AS "requestedBy",
        r.version, p.period_start::text AS "periodStart", p.period_end::text AS "periodEnd", p.voucher_number AS "voucherNumber"
      FROM customer_account_interest_reversals r
      JOIN customer_accounts a ON a.tenant_id = r.tenant_id AND a.id = r.account_id
      JOIN customer_account_interest_postings p ON p.tenant_id = r.tenant_id AND p.id = r.posting_id
      LEFT JOIN users u ON u.id = r.requested_by
      WHERE r.tenant_id=$1 AND r.status IN ('PENDING','REVIEW_REQUIRED')
        AND ($2::uuid IS NULL OR ${ACCOUNT_IN_PORTFOLIO_SQL('a', '$2::uuid')}) ORDER BY r.requested_at`,
    [auth.tenantId, assignedPortfolioOnly(req) ? auth.userId : null])).rows;
    return { items: rows.map(({ requestedBy, ...row }) => ({ ...row, capabilities: {
      canDecide: row.status === 'PENDING' && requestedBy !== auth.userId && hasPermission(auth, 'accounts.interest.approve'),
      canCancel: requestedBy === auth.userId || hasPermission(auth, 'accounts.interest.approve')
    } })) };
  });
}

// ------------------------------------------------------------------ comprobantes y ejecuciones

export async function interestVoucher(req: Request) {
  const auth = authOf(req);
  const postingId = String(req.params.postingId);
  const type = req.query.type === 'reversal' ? 'ACCOUNT_INTEREST_REVERSAL' : 'ACCOUNT_INTEREST_CREDIT';
  return repository.withTenant(auth.tenantId, async client => {
    const row = (await client.query<{ id: string; voucher_number: string; snapshot: Record<string, unknown>; snapshot_sha256: string;
      issued_at: string; account_id: string }>(`SELECT v.id, v.voucher_number, v.snapshot, v.snapshot_sha256, v.issued_at, p.account_id
      FROM customer_account_interest_vouchers v JOIN customer_account_interest_postings p ON p.tenant_id = v.tenant_id AND p.id = v.posting_id
      WHERE v.tenant_id=$1 AND v.posting_id=$2 AND v.document_type=$3`, [auth.tenantId, postingId, type])).rows[0];
    if (!row || !(await interestAccount(client, auth.tenantId, row.account_id))) {
      fail(404, 'ACCOUNT_INTEREST_VOUCHER_NOT_FOUND', 'El comprobante no existe.');
    }
    await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_INTEREST_VOUCHER_VIEWED', 'customer-account', row.account_id,
      { postingId, voucherNumber: row.voucher_number, documentType: type });
    return { id: row.id, voucherNumber: row.voucher_number, documentType: type, snapshot: row.snapshot,
      snapshotSha256: row.snapshot_sha256, issuedAt: row.issued_at };
  });
}

export async function interestRuns(req: Request) {
  const auth = authOf(req);
  return repository.withTenant(auth.tenantId, async client => ({
    items: (await client.query(`SELECT id, worker, local_date::text AS "localDate", status, started_at AS "startedAt",
        finished_at AS "finishedAt", accounts, accruals, postings, credited_amount::text AS "creditedAmount", blocked, details,
        error_code AS "errorCode" FROM customer_account_interest_runs WHERE tenant_id=$1 ORDER BY started_at DESC LIMIT 30`,
    [auth.tenantId])).rows
  }));
}

export async function interestReconciliationReport(req: Request) {
  const auth = authOf(req);
  return repository.withTenant(auth.tenantId, client => interestReconciliation(client, auth.tenantId));
}
