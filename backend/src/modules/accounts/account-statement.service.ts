import type { Request, Response } from 'express';
import type { PoolClient } from 'pg';
import { accountsRepository as repository } from './accounts.repository.js';
import { z } from 'zod';
import { exportIssuedStatementData } from './account-statement-export.js';
import { authOf } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { companyWideRead } from '../../core/database/company-wide-read.js';
import { allocateCommercialNumber } from '../numbering/numbering.engine.js';
import { assertCommercialAccess, fail } from './account-gates.js';
import { renderStatementPdf, type StatementMovement, type StatementSnapshot } from './account-statement-pdf.js';
import {
  ACCOUNT_STATUS_TEXT, DOCUMENT_TYPE_TEXT, MAX_STATEMENT_MOVEMENTS, STATEMENT_TEMPLATE_VERSION, canonicalJson, issueFingerprint,
  maskIdentification, movementConcept, movementKind, referencesOf, sha256Hex, statementIssueSchema,
  statementListSchema, statementQuerySchema
} from './account-statement.rules.js';
import { clientNameSql } from '../../shared/client-display-name.js';

/**
 * Estados de cuenta (fase 2D, schema 168).
 *
 * A. Consulta: lectura del subledger (162) por período en la fecha operativa de
 *    la empresa, en un snapshot de solo lectura; el saldo inicial es el
 *    contable del día anterior y el final el del último día. Los filtros solo
 *    afectan el detalle: el resumen es siempre el del período completo.
 * B. Emisión: documento formal numerado (EDC) con snapshot inmutable, cifras
 *    comprobadas por la base contra el subledger y huellas del snapshot y del
 *    PDF. La reimpresión reconstruye el PDF del snapshot con su plantilla y lo
 *    entrega solo si su SHA-256 coincide con el registrado.
 *
 * No escribe movimientos, saldos, Caja ni Contabilidad. Un reverso aparece como
 * su propio movimiento compensatorio; el original conserva su efecto.
 */

interface AccountHead {
  id: string; currency: string; number: string | null; status: string; activated: boolean; timezone: string; today: string;
  productName: string; productCode: string; productVersion: number; branchName: string | null;
  holderName: string | null; documentType: string | null; documentNumber: string | null;
}

async function accountHead(client: PoolClient, tenantId: string, accountId: string, lock = false): Promise<AccountHead> {
  const result = await client.query<AccountHead>(`SELECT a.id, a.currency, a.account_number AS number, a.status,
      a.activated_at IS NOT NULL AS activated, o.timezone, (CURRENT_TIMESTAMP AT TIME ZONE o.timezone)::date::text AS today,
      v.name AS "productName", p.code AS "productCode", v.version AS "productVersion", b.name AS "branchName",
      nullif(btrim(${clientNameSql('c')}), '') AS "holderName",
      c.document_type AS "documentType", c.document_number AS "documentNumber"
    FROM customer_accounts a
    JOIN financial_organizations_177 o ON o.id = a.tenant_id
    JOIN account_products p ON p.tenant_id = a.tenant_id AND p.id = a.product_id
    JOIN account_product_versions v ON v.tenant_id = a.tenant_id AND v.id = a.product_version_id
    LEFT JOIN branches b ON b.tenant_id = a.tenant_id AND b.id = a.branch_id
    LEFT JOIN customer_account_parties holder ON holder.tenant_id = a.tenant_id AND holder.account_id = a.id
      AND holder.role = 'PRIMARY_HOLDER' AND holder.valid_until IS NULL
    LEFT JOIN clients c ON c.tenant_id = holder.tenant_id AND c.id = holder.client_id
    WHERE a.tenant_id = $1 AND a.id = $2 ${lock ? 'FOR SHARE OF a' : ''}`, [tenantId, accountId]);
  const row = result.rows[0];
  // Cuenta ajena, de otra sucursal o inexistente: la misma respuesta.
  if (!row) fail(404, 'ACCOUNT_NOT_FOUND', 'Cuenta no encontrada.');
  if (!row.activated) fail(409, 'ACCOUNT_STATEMENT_NOT_AVAILABLE', 'La cuenta todavía no se ha activado: no tiene estado de cuenta.');
  return row;
}

function assertPeriod(head: AccountHead, to: string) {
  if (to > head.today) fail(422, 'ACCOUNT_STATEMENT_PERIOD_FUTURE', 'El período no puede terminar después de hoy (fecha de la empresa).');
}

interface PeriodRow {
  id: string; sequence: string; movementType: string; typeLabel: string; direction: string; amount: string;
  operationalDate: string; recordedAtLocal: string; documentReferences: unknown; description: string | null;
  reversalOf: string | null; originalReferences: unknown; originalDate: string | null;
  reversedBy: string | null; reversalReferences: unknown; reversalDate: string | null;
  balanceAfter: string; position: string;
}

/**
 * Movimientos del período con su saldo posterior, en orden de fecha operativa y
 * secuencia: saldo inicial + suma acumulada. Así el saldo de la última fila es
 * exactamente el saldo final por fecha, aunque la secuencia y la fecha no
 * crezcan juntas. Una sola sentencia por lectura.
 */
const periodCte = `WITH opening AS (SELECT customer_account_ledger_balance_162($1, $2, $3::date - 1) AS value),
  period AS (
    SELECT m.id, m.sequence::text AS sequence, m.movement_type AS "movementType", t.label AS "typeLabel", m.direction,
      m.amount::text AS amount, m.operational_date::text AS "operationalDate",
      to_char(m.recorded_at AT TIME ZONE o.timezone, 'YYYY-MM-DD HH24:MI') AS "recordedAtLocal",
      m.document_references AS "documentReferences", m.description, m.reversal_of AS "reversalOf",
      original.document_references AS "originalReferences", original.operational_date::text AS "originalDate",
      reversal.id AS "reversedBy", reversal.document_references AS "reversalReferences", reversal.operational_date::text AS "reversalDate",
      ((SELECT value FROM opening) + sum(CASE WHEN m.direction = 'CREDIT' THEN m.amount ELSE -m.amount END)
        OVER (ORDER BY m.operational_date, m.sequence ROWS UNBOUNDED PRECEDING))::numeric(20,2)::text AS "balanceAfter",
      row_number() OVER (ORDER BY m.operational_date, m.sequence)::text AS position
    FROM customer_account_movements m
    JOIN account_movement_types t ON t.code = m.movement_type
    JOIN financial_organizations_177 o ON o.id = m.tenant_id
    LEFT JOIN customer_account_movements original ON original.tenant_id = m.tenant_id AND original.id = m.reversal_of
    LEFT JOIN customer_account_movements reversal ON reversal.tenant_id = m.tenant_id AND reversal.reversal_of = m.id
    WHERE m.tenant_id = $1 AND m.account_id = $2 AND m.operational_date BETWEEN $3::date AND $4::date)`;

interface Totals { opening: string; closing: string; credits: string; debits: string; count: number;
  creditCount: number; debitCount: number; lastSequence: string | null }

async function periodTotals(client: PoolClient, tenantId: string, accountId: string, from: string, to: string): Promise<Totals> {
  const result = await client.query<Totals>(`SELECT customer_account_ledger_balance_162($1, $2, $3::date - 1)::text AS opening,
      customer_account_ledger_balance_162($1, $2, $4::date)::text AS closing,
      COALESCE(sum(m.amount) FILTER (WHERE m.direction = 'CREDIT'), 0)::numeric(20,2)::text AS credits,
      COALESCE(sum(m.amount) FILTER (WHERE m.direction = 'DEBIT'), 0)::numeric(20,2)::text AS debits,
      count(*)::int AS count, (count(*) FILTER (WHERE m.direction = 'CREDIT'))::int AS "creditCount",
      (count(*) FILTER (WHERE m.direction = 'DEBIT'))::int AS "debitCount", max(m.sequence)::text AS "lastSequence"
    FROM customer_account_movements m
    WHERE m.tenant_id = $1 AND m.account_id = $2 AND m.operational_date BETWEEN $3::date AND $4::date`, [tenantId, accountId, from, to]);
  return result.rows[0]!;
}

function present(row: PeriodRow, includeNote: boolean) {
  const kind = movementKind(row.movementType, row.direction, row.reversalOf);
  const refs = referencesOf(row.documentReferences);
  return {
    id: row.id, sequence: row.sequence, operationalDate: row.operationalDate, recordedAt: row.recordedAtLocal,
    movementType: row.movementType, kind, concept: movementConcept(kind, row.typeLabel, row.documentReferences),
    direction: row.direction,
    voucher: refs.voucher, cashOperation: refs.cashOperation, counterpart: refs.counterpart,
    loanReceipt: refs.loanReceipt, loanNumber: refs.loanNumber,
    // 173: solo los movimientos de intereses llevan su período (los snapshots anteriores no cambian de forma).
    ...(refs.interestPeriod ? { interestPeriod: refs.interestPeriod } : {}),
    credit: row.direction === 'CREDIT' ? row.amount : null, debit: row.direction === 'DEBIT' ? row.amount : null,
    balanceAfter: row.balanceAfter,
    original: row.reversalOf ? { movementId: row.reversalOf, voucher: referencesOf(row.originalReferences).voucher,
      operationalDate: row.originalDate! } : null,
    reversedBy: row.reversedBy ? { movementId: row.reversedBy, voucher: referencesOf(row.reversalReferences).voucher,
      operationalDate: row.reversalDate! } : null,
    // La nota libre del operador solo se muestra al personal autorizado.
    ...(includeNote ? { note: row.description } : {})
  };
}

const natureClause: Record<string, string> = {
  ORIGINAL: 'x."reversalOf" IS NULL',
  COMPENSATION: 'x."reversalOf" IS NOT NULL',
  REVERSED: 'x."reversedBy" IS NOT NULL'
};

async function statementView(client: PoolClient, tenantId: string, accountId: string, rawQuery: unknown, staff: boolean) {
  const parsed = statementQuerySchema.parse(rawQuery ?? {});
  const head = await accountHead(client, tenantId, accountId);
  const to = parsed.to ?? head.today;
  const query = { ...parsed, to, from: parsed.from ?? `${to.slice(0, 8)}01` };
  if (query.from > query.to) fail(422, 'ACCOUNT_STATEMENT_PERIOD_INVALID', 'El final del período es anterior a su inicio.');
  assertPeriod(head, query.to);
  const totals = await periodTotals(client, tenantId, accountId, query.from, query.to);
  const where = ['true'];
  const values: unknown[] = [tenantId, accountId, query.from, query.to];
  const add = (clause: string, value: unknown) => { values.push(value); where.push(clause.replace('?', `$${values.length}`)); };
  if (query.type) add('x."movementType" = ?', query.type);
  if (query.direction) add('x.direction = ?', query.direction);
  if (query.nature) where.push(natureClause[query.nature]!);
  const condition = where.join(' AND ');
  const filtered = await client.query<{ total: number; credits: string; debits: string }>(`${periodCte}
    SELECT count(*)::int AS total,
      COALESCE(sum(x.amount::numeric) FILTER (WHERE x.direction = 'CREDIT'), 0)::numeric(20,2)::text AS credits,
      COALESCE(sum(x.amount::numeric) FILTER (WHERE x.direction = 'DEBIT'), 0)::numeric(20,2)::text AS debits
    FROM period x WHERE ${condition}`, values);
  values.push(query.pageSize, (query.page - 1) * query.pageSize);
  const rows = await client.query<PeriodRow>(`${periodCte}
    SELECT * FROM period x WHERE ${condition} ORDER BY x.position::bigint
    LIMIT $${values.length - 1} OFFSET $${values.length}`, values);
  const filters = Boolean(query.type || query.direction || query.nature);
  return {
    accountId, accountNumber: head.number, currency: head.currency, status: head.status, today: head.today,
    period: { from: query.from, to: query.to },
    summary: { openingBalance: totals.opening, totalCredits: totals.credits, totalDebits: totals.debits,
      closingBalance: totals.closing, movementCount: totals.count, creditCount: totals.creditCount, debitCount: totals.debitCount },
    filtered: filters ? filtered.rows[0] : null,
    items: rows.rows.map(row => present(row, staff)),
    total: filtered.rows[0]!.total, page: query.page, pageSize: query.pageSize,
    issuable: totals.count <= MAX_STATEMENT_MOVEMENTS, maxMovements: MAX_STATEMENT_MOVEMENTS,
    balanceBasis: 'LEDGER_BY_OPERATIONAL_DATE',
    // Las retenciones no son reconstruibles a una fecha pasada: no se informa disponible histórico.
    availableBalanceHistorical: false
  };
}

// --- Documentos emitidos ---------------------------------------------------------

const statementColumns = `s.id, s.statement_number AS "statementNumber", s.account_id AS "accountId",
  s.period_from::text AS "periodFrom", s.period_to::text AS "periodTo", s.currency,
  s.opening_balance::text AS "openingBalance", s.total_credits::text AS "totalCredits", s.total_debits::text AS "totalDebits",
  s.closing_balance::text AS "closingBalance", s.movement_count AS "movementCount", s.template_version AS "templateVersion",
  s.snapshot_sha256 AS "snapshotSha256", s.document_sha256 AS "documentSha256", s.document_pages AS "documentPages",
  s.document_bytes AS "documentBytes", s.issued_via AS "issuedVia", s.issued_at AS "issuedAt"`;

async function issuedStatements(client: PoolClient, tenantId: string, accountId: string, rawQuery: unknown, staff: boolean) {
  const query = statementListSchema.parse(rawQuery ?? {});
  const total = await client.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM customer_account_statements WHERE tenant_id = $1 AND account_id = $2', [tenantId, accountId]);
  const rows = await client.query(`SELECT ${statementColumns}${staff ? ', s.issued_by AS "issuedBy", u.name AS "issuedByName"' : ''}
      FROM customer_account_statements s LEFT JOIN users u ON u.id = s.issued_by
     WHERE s.tenant_id = $1 AND s.account_id = $2 ORDER BY s.issued_at DESC, s.id LIMIT $3 OFFSET $4`,
  [tenantId, accountId, query.pageSize, (query.page - 1) * query.pageSize]);
  return { items: rows.rows, total: total.rows[0]!.n, page: query.page, pageSize: query.pageSize };
}

interface StoredStatement {
  id: string; accountId: string; statementNumber: string; templateVersion: string; snapshot: StatementSnapshot;
  snapshotSha256: string; documentSha256: string; documentPages: number; documentBytes: number;
}

async function storedStatement(client: PoolClient, tenantId: string, statementId: string, accountId?: string) {
  const result = await client.query<StoredStatement>(`SELECT s.id, s.account_id AS "accountId", s.statement_number AS "statementNumber",
      s.template_version AS "templateVersion", s.snapshot, s.snapshot_sha256 AS "snapshotSha256", s.document_sha256 AS "documentSha256",
      s.document_pages AS "documentPages", s.document_bytes AS "documentBytes"
    FROM customer_account_statements s
    JOIN customer_accounts a ON a.tenant_id = s.tenant_id AND a.id = s.account_id
    WHERE s.tenant_id = $1 AND s.id = $2 AND ($3::uuid IS NULL OR s.account_id = $3::uuid)`, [tenantId, statementId, accountId ?? null]);
  const row = result.rows[0];
  if (!row) fail(404, 'ACCOUNT_STATEMENT_NOT_FOUND', 'Estado de cuenta no encontrado.');
  return row;
}

/**
 * Reconstruye el PDF de un estado emitido y demuestra su identidad: primero la
 * huella del snapshot, luego la del PDF. Si cualquiera difiere no se entrega un
 * documento que no se puede demostrar idéntico.
 */
function rebuild(row: StoredStatement) {
  if (row.templateVersion !== STATEMENT_TEMPLATE_VERSION) {
    fail(409, 'ACCOUNT_STATEMENT_TEMPLATE_UNAVAILABLE', 'La plantilla de este estado de cuenta no está disponible en esta versión.');
  }
  if (sha256Hex(canonicalJson(row.snapshot)) !== row.snapshotSha256) {
    fail(409, 'ACCOUNT_STATEMENT_INTEGRITY_FAILED', 'El contenido del estado de cuenta no coincide con su huella.');
  }
  const rendered = renderStatementPdf(row.snapshot);
  if (sha256Hex(rendered.pdf) !== row.documentSha256 || rendered.pdf.length !== row.documentBytes || rendered.pages !== row.documentPages) {
    fail(409, 'ACCOUNT_STATEMENT_INTEGRITY_FAILED', 'El documento reconstruido no coincide con la huella del original.');
  }
  return rendered.pdf;
}

interface IssueContext { companyName: string; legalName: string | null; taxIdType: string | null; taxId: string | null;
  address: string | null; phone: string | null; email: string | null; logoConfigured: boolean; issuedAt: string;
  issuedAtLocal: string; issueDate: string }

async function issue(client: PoolClient, input: { tenantId: string; actorId: string; accountId: string; body: unknown;
  via: 'STAFF' | 'SELF_SERVICE' }) {
  const data = statementIssueSchema.parse(input.body ?? {});
  const print = issueFingerprint({ accountId: input.accountId, from: data.from, to: data.to, actorId: input.actorId, via: input.via });
  // Reintento con la misma clave: el mismo documento; otra solicitud con la misma clave: conflicto.
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 168))', [`account-statement:${input.tenantId}:${data.idempotencyKey}`]);
  const previous = await client.query<{ id: string; request_fingerprint: string }>(
    'SELECT id, request_fingerprint FROM customer_account_statements WHERE tenant_id = $1 AND idempotency_key = $2',
    [input.tenantId, data.idempotencyKey]);
  if (previous.rows[0]) {
    if (previous.rows[0].request_fingerprint !== print) {
      fail(409, 'IDEMPOTENCY_CONFLICT', 'La clave ya se usó para otro estado de cuenta.');
    }
    return { id: previous.rows[0].id, replayed: true };
  }
  await assertCommercialAccess(client, input.tenantId, 'DOCUMENT');
  // FOR SHARE: ningún movimiento de la cuenta se confirma mientras se arma el documento.
  const head = await accountHead(client, input.tenantId, input.accountId, true);
  assertPeriod(head, data.to);
  const totals = await periodTotals(client, input.tenantId, input.accountId, data.from, data.to);
  if (totals.count > MAX_STATEMENT_MOVEMENTS) {
    fail(422, 'ACCOUNT_STATEMENT_TOO_LARGE', `El período tiene ${totals.count} movimientos; el máximo por documento es ${MAX_STATEMENT_MOVEMENTS}. Divide el período.`);
  }
  const rows = await client.query<PeriodRow>(`${periodCte} SELECT * FROM period ORDER BY position::bigint`,
    [input.tenantId, input.accountId, data.from, data.to]);
  const ctx = (await client.query<IssueContext>(`SELECT o.name AS "companyName", o.legal_name AS "legalName",
      o.tax_id_type AS "taxIdType", o.tax_id AS "taxId", o.address, o.contact_phone AS phone, o.contact_email AS email,
      (o.logo_url IS NOT NULL AND btrim(o.logo_url) <> '') AS "logoConfigured",
      to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "issuedAt",
      to_char(CURRENT_TIMESTAMP AT TIME ZONE o.timezone, 'YYYY-MM-DD HH24:MI') AS "issuedAtLocal",
      (CURRENT_TIMESTAMP AT TIME ZONE o.timezone)::date::text AS "issueDate"
    FROM financial_organizations_177 o WHERE o.id = $1`, [input.tenantId])).rows[0]!;
  const statementNumber = await allocateCommercialNumber(client, input.tenantId, 'ACCOUNT_STMT', ctx.issueDate);
  const id = (await client.query<{ id: string }>('SELECT gen_random_uuid()::text AS id')).rows[0]!.id;
  const movements: StatementMovement[] = rows.rows.map(row => {
    const item = present(row, false);
    return { sequence: item.sequence, operationalDate: item.operationalDate, recordedAt: item.recordedAt, kind: item.kind,
      concept: item.concept, voucher: item.voucher, cashOperation: item.cashOperation, credit: item.credit, debit: item.debit,
      balanceAfter: item.balanceAfter,
      // 169: solo las transferencias llevan contraparte; los demás movimientos conservan su forma.
      ...(item.counterpart ? { counterpart: item.counterpart } : {}),
      // 170: solo los pagos de préstamos llevan su recibo y su préstamo.
      ...(item.loanReceipt ? { loanReceipt: item.loanReceipt, loanNumber: item.loanNumber } : {}),
      original: item.original ? { voucher: item.original.voucher, operationalDate: item.original.operationalDate } : null,
      reversedBy: item.reversedBy ? { voucher: item.reversedBy.voucher, operationalDate: item.reversedBy.operationalDate } : null };
  });
  const snapshot: StatementSnapshot = {
    templateVersion: STATEMENT_TEMPLATE_VERSION, statementId: id, statementNumber, issuedAt: ctx.issuedAt,
    issuedAtLocal: ctx.issuedAtLocal, timezone: head.timezone,
    company: { name: ctx.companyName, legalName: ctx.legalName, taxIdType: ctx.taxIdType, taxId: ctx.taxId,
      address: ctx.address, phone: ctx.phone, email: ctx.email, logoConfigured: ctx.logoConfigured },
    branch: { name: head.branchName },
    holder: { name: head.holderName ?? 'Titular no identificado',
      documentType: head.documentType ? DOCUMENT_TYPE_TEXT[head.documentType] ?? head.documentType : null,
      identification: maskIdentification(head.documentNumber) },
    account: { id: head.id, number: head.number ?? '', productName: head.productName, productCode: head.productCode,
      productVersion: head.productVersion, currency: head.currency, status: head.status,
      statusLabel: ACCOUNT_STATUS_TEXT[head.status] ?? head.status },
    period: { from: data.from, to: data.to },
    summary: { openingBalance: totals.opening, totalCredits: totals.credits, totalDebits: totals.debits,
      closingBalance: totals.closing, movementCount: totals.count, creditCount: totals.creditCount, debitCount: totals.debitCount },
    movements, cutoffSequence: totals.lastSequence,
    notes: [
      'Saldos contables derivados del registro inmutable de movimientos de la cuenta, por fecha operativa de la empresa.',
      'Este documento no informa retenciones ni saldo disponible: no son reconstruibles a una fecha pasada.',
      'Un reverso figura como movimiento compensatorio propio; el movimiento original conserva su registro.',
      'La identificación del titular se muestra parcialmente. Verifique este documento con su número e identificador.'
    ]
  };
  const snapshotSha256 = sha256Hex(canonicalJson(snapshot));
  const rendered = renderStatementPdf(snapshot);
  await client.query(`INSERT INTO customer_account_statements (id, tenant_id, account_id, statement_number, period_from, period_to,
      currency, opening_balance, total_credits, total_debits, closing_balance, movement_count, last_sequence, template_version,
      snapshot, snapshot_sha256, document_sha256, document_pages, document_bytes, issued_via, idempotency_key, request_fingerprint, issued_by)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23)`,
  [id, input.tenantId, input.accountId, statementNumber, data.from, data.to, head.currency, totals.opening, totals.credits,
    totals.debits, totals.closing, totals.count, totals.lastSequence, STATEMENT_TEMPLATE_VERSION, JSON.stringify(snapshot),
    snapshotSha256, sha256Hex(rendered.pdf), rendered.pages, rendered.pdf.length, input.via, data.idempotencyKey, print, input.actorId]);
  await audit(client, input.tenantId, input.actorId, 'ACCOUNT_STATEMENT_ISSUED', 'customer-account', input.accountId, {
    statementId: id, statementNumber, periodFrom: data.from, periodTo: data.to, movementCount: totals.count,
    currency: head.currency, issuedVia: input.via, pages: rendered.pages
  });
  return { id, replayed: false };
}

async function statementRecord(client: PoolClient, tenantId: string, id: string, staff: boolean) {
  const result = await client.query(`SELECT ${statementColumns}${staff ? ', s.issued_by AS "issuedBy", u.name AS "issuedByName"' : ''}
      FROM customer_account_statements s LEFT JOIN users u ON u.id = s.issued_by WHERE s.tenant_id = $1 AND s.id = $2`, [tenantId, id]);
  return result.rows[0];
}

function sendPdf(res: Response, number: string, pdf: Buffer, disposition: 'attachment' | 'inline') {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `${disposition}; filename="${number.replace(/[^A-Za-z0-9_-]/g, '_')}.pdf"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(pdf);
}

async function download(client: PoolClient, input: { tenantId: string; actorId: string; statementId: string;
  accountId?: string; via: 'STAFF' | 'SELF_SERVICE'; inline: boolean }) {
  const row = await storedStatement(client, input.tenantId, input.statementId, input.accountId);
  const pdf = rebuild(row);
  await audit(client, input.tenantId, input.actorId, 'ACCOUNT_STATEMENT_DOWNLOADED', 'customer-account', row.accountId, {
    statementId: row.id, statementNumber: row.statementNumber, via: input.via, purpose: input.inline ? 'PRINT' : 'DOWNLOAD',
    documentSha256: row.documentSha256
  });
  return { number: row.statementNumber, pdf };
}

const inlineOf = (req: Request) => req.query?.disposition === 'inline';

// --- API administrativa (accounts.view / accounts.statements.issue) ---------------

export async function accountStatement(req: Request) {
  const auth = authOf(req);
  return repository.withTenant(auth.tenantId, client =>
    statementView(client, auth.tenantId, String(req.params.accountId), req.query, true), { readOnlySnapshot: true });
}

export async function accountStatements(req: Request) {
  const auth = authOf(req), accountId = String(req.params.accountId);
  return repository.withTenant(auth.tenantId, async client => {
    await accountHead(client, auth.tenantId, accountId);
    return issuedStatements(client, auth.tenantId, accountId, req.query, true);
  });
}

export async function issueStatement(req: Request) {
  const auth = authOf(req), accountId = String(req.params.accountId);
  return repository.withTenant(auth.tenantId, async client => {
    const result = await issue(client, { tenantId: auth.tenantId, actorId: auth.userId, accountId, body: req.body, via: 'STAFF' });
    const body = { ...(await statementRecord(client, auth.tenantId, result.id, true)), replayed: result.replayed };
    return { status: result.replayed ? 200 : 201, body };
  });
}

export async function statementDetail(req: Request) {
  const auth = authOf(req), id = String(req.params.statementId);
  return repository.withTenant(auth.tenantId, async client => {
    const row = await storedStatement(client, auth.tenantId, id);
    return { ...(await statementRecord(client, auth.tenantId, id, true)), snapshot: row.snapshot };
  });
}

export async function statementPdf(req: Request, res: Response) {
  const auth = authOf(req);
  const file = await repository.withTenant(auth.tenantId, client => download(client, { tenantId: auth.tenantId,
    actorId: auth.userId, statementId: String(req.params.statementId), via: 'STAFF', inline: inlineOf(req) }));
  sendPdf(res, file.number, file.pdf, inlineOf(req) ? 'inline' : 'attachment');
}

export async function statementExport(req: Request, res: Response) {
  const auth = authOf(req);
  const format = z.enum(['csv', 'xlsx']).parse(req.query.format);
  const file = await repository.withTenant(auth.tenantId, async client => {
    const row = await storedStatement(client, auth.tenantId, String(req.params.statementId));
    rebuild(row);
    const artifact = await exportIssuedStatementData(row.snapshot, format);
    await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_STATEMENT_DATA_DOWNLOADED', 'customer-account', row.accountId, {
      statementId: row.id, format, snapshotSha256: row.snapshotSha256, documentSha256: row.documentSha256
    });
    return { ...artifact, number: row.statementNumber };
  });
  res.setHeader('Content-Type', file.mime);
  res.setHeader('Content-Disposition', `attachment; filename="${file.number.replace(/[^A-Za-z0-9_-]/g, '_')}.${format}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(file.buffer);
}

// --- Consulta propia (vínculo CONFIRMED de la fase 1.5) ---------------------------

async function assertOwnAccount(client: PoolClient, tenantId: string, userId: string, accountId: string) {
  const result = await client.query<{ id: string }>(`SELECT a.id FROM customer_accounts a
     WHERE a.tenant_id=$1 AND a.id=$3 AND EXISTS (
       SELECT 1 FROM customer_account_parties party
         JOIN user_client_links link ON link.tenant_id=party.tenant_id AND link.client_id=party.client_id
        WHERE party.tenant_id=a.tenant_id AND party.account_id=a.id AND party.valid_until IS NULL
          AND link.user_id=$2 AND link.status='CONFIRMED')`, [tenantId, userId, accountId]);
  // Una cuenta ajena o inexistente responde igual: no se enumeran cuentas.
  if (!result.rows[0]) fail(404, 'ACCOUNT_NOT_FOUND', 'Cuenta no encontrada.');
}

const own = <T>(req: Request, work: (client: PoolClient, auth: ReturnType<typeof authOf>, accountId: string) => Promise<T>,
  options?: { readOnlySnapshot?: boolean }) => {
  const auth = authOf(req), accountId = String(req.params.accountId);
  return repository.withTenant(auth.tenantId, client => companyWideRead(client, async () => {
    await assertOwnAccount(client, auth.tenantId, auth.userId, accountId);
    return work(client, auth, accountId);
  }), options);
};

export const myAccountStatement = (req: Request) =>
  own(req, (client, auth, accountId) => statementView(client, auth.tenantId, accountId, req.query, false), { readOnlySnapshot: true });

export const myAccountStatements = (req: Request) =>
  own(req, (client, auth, accountId) => issuedStatements(client, auth.tenantId, accountId, req.query, false));

export const issueMyStatement = (req: Request) =>
  own(req, async (client, auth, accountId) => {
    const result = await issue(client, { tenantId: auth.tenantId, actorId: auth.userId, accountId, body: req.body, via: 'SELF_SERVICE' });
    const body = { ...(await statementRecord(client, auth.tenantId, result.id, false)), replayed: result.replayed };
    return { status: result.replayed ? 200 : 201, body };
  });

export async function myStatementPdf(req: Request, res: Response) {
  const file = await own(req, (client, auth, accountId) => download(client, { tenantId: auth.tenantId, actorId: auth.userId,
    statementId: String(req.params.statementId), accountId, via: 'SELF_SERVICE', inline: inlineOf(req) }));
  sendPdf(res, file.number, file.pdf, inlineOf(req) ? 'inline' : 'attachment');
}
