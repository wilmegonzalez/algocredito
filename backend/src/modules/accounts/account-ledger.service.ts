import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { accountsRepository as repository } from './accounts.repository.js';
import { authOf } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { companyWideRead } from '../../core/database/company-wide-read.js';
import { assertCommercialAccess, fail } from './account-gates.js';
import { assertDecisionAllowed } from './accounts.service.js';
import { depositsReconciliation } from './account-deposit-reconciliation.js';
import {
  LEDGER_STATE, balanceQuerySchema, fingerprint, holdCreateSchema, holdListSchema, holdReleaseSchema,
  movementInputSchema, movementListSchema, reserveInputSchema, type MovementInput, type ReserveInput
} from './account-ledger.rules.js';

/**
 * Subledger de Cuentas de Clientes (162).
 *
 * La base es la autoridad: deriva los saldos de los movimientos confirmados,
 * serializa cada operación sobre la fila de la cuenta y rechaza sobregiros,
 * restricciones, conflictos de interés y tipos no habilitados. Este servicio
 * solo consulta y prepara comandos; los importes se manejan como texto
 * decimal exacto. Los depósitos (163) llegan por account-deposit.service y los
 * retiros (164) por account-withdrawal.service, las transferencias internas
 * (169) por account-transfer.service y los pagos de préstamos (170) por el cobro
 * canónico con account-loan-payment.service; no hay ruta que registre movimientos sueltos.
 */

/** Saldos de una cuenta. Sin `asOf`: actuales; con `asOf`: contable a esa fecha. */
export async function balanceSnapshot(client: PoolClient, tenantId: string, accountId: string, asOf?: string) {
  const result = await client.query<{
    currency: string; ledger: string; held: string | null; minimum: string | null; available: string | null;
  }>(`SELECT a.currency,
        customer_account_ledger_balance_162(a.tenant_id, a.id, $3::date)::text AS ledger,
        CASE WHEN $3::date IS NULL THEN customer_account_held_balance_162(a.tenant_id, a.id)::text END AS held,
        CASE WHEN $3::date IS NULL THEN customer_account_minimum_balance_162(a.tenant_id, a.id)::text END AS minimum,
        CASE WHEN $3::date IS NULL THEN (customer_account_ledger_balance_162(a.tenant_id, a.id)
          - customer_account_held_balance_162(a.tenant_id, a.id)
          - customer_account_minimum_balance_162(a.tenant_id, a.id))::numeric(20,2)::text END AS available
      FROM customer_accounts a WHERE a.tenant_id=$1 AND a.id=$2`, [tenantId, accountId, asOf ?? null]);
  const row = result.rows[0];
  if (!row) fail(404, 'ACCOUNT_NOT_FOUND', 'Cuenta no encontrada.');
  return {
    accountId,
    currency: row.currency,
    asOf: asOf ?? null,
    ledgerBalance: row.ledger,
    // A una fecha pasada solo el saldo contable es reconstruible desde el
    // subledger; las retenciones se informan siempre al momento actual.
    heldBalance: row.held,
    minimumBalance: row.minimum,
    availableBalance: row.available,
    ...LEDGER_STATE
  };
}

async function assertVisibleAccount(client: PoolClient, tenantId: string, accountId: string) {
  const result = await client.query<{ id: string }>('SELECT id FROM customer_accounts WHERE tenant_id=$1 AND id=$2',
    [tenantId, accountId]);
  if (!result.rows[0]) fail(404, 'ACCOUNT_NOT_FOUND', 'Cuenta no encontrada.');
}

const movementColumns = `m.id, m.sequence::text AS sequence, m.movement_type AS "movementType", t.label AS "movementLabel",
  m.direction, m.amount::text AS amount, m.currency, m.operational_date::text AS "operationalDate",
  m.recorded_at AS "recordedAt", m.created_by AS "createdBy", u.name AS "createdByName",
  m.source_module AS "sourceModule", m.source_type AS "sourceType", m.source_id AS "sourceId",
  m.document_references AS "documentReferences", m.description, m.correlation_id AS "correlationId",
  m.accounting_event_id AS "accountingEventId", m.reversal_of AS "reversalOf", m.consumed_hold_id AS "consumedHoldId",
  reversal.id AS "reversedBy"`;
const movementJoins = `JOIN account_movement_types t ON t.code=m.movement_type
  LEFT JOIN users u ON u.id=m.created_by
  LEFT JOIN customer_account_movements reversal ON reversal.tenant_id=m.tenant_id AND reversal.reversal_of=m.id`;

/** Historial paginado con saldo corrido calculado sobre toda la cuenta. */
async function movementsPage(client: PoolClient, tenantId: string, accountId: string, query: unknown) {
  const filters = movementListSchema.parse(query ?? {});
  const where = ['true'];
  const values: unknown[] = [tenantId, accountId];
  const add = (clause: string, value: unknown) => { values.push(value); where.push(clause.replace('?', `$${values.length}`)); };
  if (filters.from) add('x."operationalDate" >= ?::text', filters.from);
  if (filters.to) add('x."operationalDate" <= ?::text', filters.to);
  if (filters.type) add('x."movementType" = ?', filters.type);
  if (filters.direction) add('x.direction = ?', filters.direction);
  const base = `SELECT ${movementColumns},
      sum(CASE WHEN m.direction='CREDIT' THEN m.amount ELSE -m.amount END) OVER (ORDER BY m.sequence)::numeric(20,2)::text
        AS "balanceAfter"
    FROM customer_account_movements m ${movementJoins}
    WHERE m.tenant_id=$1 AND m.account_id=$2`;
  const condition = where.join(' AND ');
  const summary = await client.query<{ total: number; credits: string; debits: string }>(
    `SELECT count(*)::int AS total,
        COALESCE(sum(x.amount::numeric) FILTER (WHERE x.direction='CREDIT'),0)::numeric(20,2)::text AS credits,
        COALESCE(sum(x.amount::numeric) FILTER (WHERE x.direction='DEBIT'),0)::numeric(20,2)::text AS debits
      FROM (${base}) x WHERE ${condition}`, values);
  const opening = filters.from
    ? await client.query<{ value: string }>(
      `SELECT customer_account_ledger_balance_162($1,$2,($3::date - 1))::text AS value`, [tenantId, accountId, filters.from])
    : null;
  values.push(filters.pageSize, (filters.page - 1) * filters.pageSize);
  const rows = await client.query(`SELECT * FROM (${base}) x WHERE ${condition}
      ORDER BY x.sequence::bigint DESC LIMIT $${values.length - 1} OFFSET $${values.length}`, values);
  return {
    items: rows.rows, total: summary.rows[0]!.total, page: filters.page, pageSize: filters.pageSize,
    period: { from: filters.from ?? null, to: filters.to ?? null, openingBalance: opening?.rows[0]?.value ?? null,
      credits: summary.rows[0]!.credits, debits: summary.rows[0]!.debits },
    ...LEDGER_STATE
  };
}

async function movementById(client: PoolClient, tenantId: string, accountId: string, movementId: string) {
  const result = await client.query(`SELECT ${movementColumns} FROM customer_account_movements m ${movementJoins}
      WHERE m.tenant_id=$1 AND m.account_id=$2 AND m.id=$3`, [tenantId, accountId, movementId]);
  if (!result.rows[0]) fail(404, 'ACCOUNT_MOVEMENT_NOT_FOUND', 'Movimiento no encontrado.');
  return result.rows[0];
}

const holdColumns = `h.id, h.kind, h.amount::text AS amount, h.currency, h.reason, h.status,
  h.expires_at AS "expiresAt", (h.status='ACTIVE' AND (h.expires_at IS NULL OR h.expires_at > now())) AS effective,
  h.source_module AS "sourceModule", h.source_type AS "sourceType", h.source_id AS "sourceId",
  h.created_by AS "createdBy", creator.name AS "createdByName", h.created_at AS "createdAt",
  h.closed_by AS "closedBy", closer.name AS "closedByName", h.closed_at AS "closedAt", h.close_reason AS "closeReason",
  h.consumed_movement_id AS "consumedMovementId", h.version`;
const holdJoins = `LEFT JOIN users creator ON creator.id=h.created_by LEFT JOIN users closer ON closer.id=h.closed_by`;

async function holdsOf(client: PoolClient, tenantId: string, accountId: string, status?: string) {
  const result = await client.query(`SELECT ${holdColumns} FROM customer_account_holds h ${holdJoins}
      WHERE h.tenant_id=$1 AND h.account_id=$2 AND ($3::varchar IS NULL OR h.status=$3)
      ORDER BY h.created_at DESC, h.id LIMIT 200`, [tenantId, accountId, status ?? null]);
  return result.rows;
}

// --- API administrativa (accounts.view / accounts.holds.manage) ---------------

export async function accountBalance(req: Request) {
  const auth = authOf(req), query = balanceQuerySchema.parse(req.query ?? {});
  return repository.withTenant(auth.tenantId, client =>
    balanceSnapshot(client, auth.tenantId, String(req.params.accountId), query.asOf));
}

export async function accountMovements(req: Request) {
  const auth = authOf(req), accountId = String(req.params.accountId);
  return repository.withTenant(auth.tenantId, async client => {
    await assertVisibleAccount(client, auth.tenantId, accountId);
    return movementsPage(client, auth.tenantId, accountId, req.query);
  });
}

export async function accountMovement(req: Request) {
  const auth = authOf(req), accountId = String(req.params.accountId);
  return repository.withTenant(auth.tenantId, async client => {
    await assertVisibleAccount(client, auth.tenantId, accountId);
    return movementById(client, auth.tenantId, accountId, String(req.params.movementId));
  });
}

export async function accountHolds(req: Request) {
  const auth = authOf(req), accountId = String(req.params.accountId), query = holdListSchema.parse(req.query ?? {});
  return repository.withTenant(auth.tenantId, async client => {
    await assertVisibleAccount(client, auth.tenantId, accountId);
    const items = await holdsOf(client, auth.tenantId, accountId, query.status);
    return { items: items.map(item => ({ ...item, canRelease: item.status === 'ACTIVE' && item.kind === 'ADMINISTRATIVE'
      && item.createdBy !== auth.userId })) };
  });
}

/**
 * Retención administrativa (embargo, investigación, orden de autoridad). No
 * cambia el saldo contable y puede superar el disponible: el disponible se
 * informa negativo, no se recorta. Exige declaración vigente y ausencia de
 * conflicto (también para OWNER).
 */
export async function placeHold(req: Request) {
  const auth = authOf(req), data = holdCreateSchema.parse(req.body), accountId = String(req.params.accountId);
  await assertDecisionAllowed(req, accountId, 'HOLD');
  const id = await repository.withTenant(auth.tenantId, async client => {
    await assertCommercialAccess(client, auth.tenantId);
    await assertVisibleAccount(client, auth.tenantId, accountId);
    const print = fingerprint(['ADMINISTRATIVE', accountId, data.amount, data.reason, data.expiresAt, auth.userId]);
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 162))', [`${auth.tenantId}:${data.idempotencyKey}`]);
    const existing = await client.query<{ id: string; request_fingerprint: string; account_id: string }>(
      'SELECT id, request_fingerprint, account_id FROM customer_account_holds WHERE tenant_id=$1 AND idempotency_key=$2',
      [auth.tenantId, data.idempotencyKey]);
    if (existing.rows[0]) {
      if (existing.rows[0].request_fingerprint !== print || existing.rows[0].account_id !== accountId) {
        fail(409, 'IDEMPOTENCY_CONFLICT', 'Esa clave ya se usó para otra operación.');
      }
      return existing.rows[0].id;
    }
    const inserted = await client.query<{ id: string }>(`INSERT INTO customer_account_holds(tenant_id,account_id,kind,amount,
        currency,reason,expires_at,source_module,source_type,idempotency_key,request_fingerprint,created_by)
      SELECT $1,$2,'ADMINISTRATIVE',$3::numeric,a.currency,$4,$5::timestamptz,'accounts','administrative_hold',$6,$7,$8
        FROM customer_accounts a WHERE a.tenant_id=$1 AND a.id=$2 RETURNING id`,
    [auth.tenantId, accountId, data.amount, data.reason, data.expiresAt, data.idempotencyKey, print, auth.userId]);
    await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_HOLD_PLACED', 'customer-account', accountId,
      { holdId: inserted.rows[0]!.id, amount: data.amount, kind: 'ADMINISTRATIVE', expiresAt: data.expiresAt });
    return inserted.rows[0]!.id;
  });
  return repository.withTenant(auth.tenantId, async client => {
    const result = await client.query(`SELECT ${holdColumns} FROM customer_account_holds h ${holdJoins}
        WHERE h.tenant_id=$1 AND h.id=$2`, [auth.tenantId, id]);
    return result.rows[0];
  });
}

/** Liberación de una retención administrativa: otra persona, con motivo y versión. */
export async function releaseHold(req: Request) {
  const auth = authOf(req), data = holdReleaseSchema.parse(req.body);
  const accountId = String(req.params.accountId), holdId = String(req.params.holdId);
  await assertDecisionAllowed(req, accountId, 'HOLD_RELEASE');
  await repository.withTenant(auth.tenantId, async client => {
    await assertCommercialAccess(client, auth.tenantId, 'RELEASE');
    const hold = await client.query<{ id: string; kind: string; status: string; version: number; created_by: string; amount: string }>(
      `SELECT id, kind, status, version, created_by, amount::text AS amount FROM customer_account_holds
        WHERE tenant_id=$1 AND account_id=$2 AND id=$3 FOR UPDATE`, [auth.tenantId, accountId, holdId]);
    const row = hold.rows[0];
    if (!row) fail(404, 'ACCOUNT_HOLD_NOT_FOUND', 'Retención no encontrada.');
    if (row.kind !== 'ADMINISTRATIVE') fail(409, 'ACCOUNT_HOLD_TRANSITION_INVALID', 'Una reserva operativa la libera su operación.');
    if (row.version !== data.version) fail(409, 'ACCOUNT_HOLD_VERSION_CONFLICT', 'La retención cambió mientras la revisabas.');
    if (row.status !== 'ACTIVE') fail(409, 'ACCOUNT_HOLD_TRANSITION_INVALID', 'La retención ya no está activa.');
    if (row.created_by === auth.userId) {
      fail(403, 'ACCOUNT_HOLD_SELF_RELEASE', 'Quien colocó la retención no puede liberarla: corresponde a otra persona.');
    }
    await client.query(`UPDATE customer_account_holds SET status='RELEASED', closed_by=$3, close_reason=$4, version=version+1
      WHERE tenant_id=$1 AND id=$2`, [auth.tenantId, holdId, auth.userId, data.reason]);
    await audit(client, auth.tenantId, auth.userId, 'ACCOUNT_HOLD_RELEASED', 'customer-account', accountId,
      { holdId, amount: row.amount, reason: data.reason });
  });
  return repository.withTenant(auth.tenantId, async client => {
    const result = await client.query(`SELECT ${holdColumns} FROM customer_account_holds h ${holdJoins}
        WHERE h.tenant_id=$1 AND h.id=$2`, [auth.tenantId, holdId]);
    return result.rows[0];
  });
}

/**
 * Conciliación subledger ↔ mayor (163): totales del subledger por moneda frente
 * al saldo de las cuentas con rol CUSTOMER_DEPOSITS_LIABILITY, más depósitos
 * con piezas faltantes. Sin el rol configurado, el mayor se declara
 * NOT_CONFIGURED en vez de inventar una cifra. Nunca corrige.
 */
export async function ledgerReconciliation(req: Request) {
  const auth = authOf(req);
  return repository.withTenant(auth.tenantId, client => companyWideRead(client, async () => {
    const totals = await client.query(`SELECT currency, accounts::int AS accounts, credits::text AS credits,
        debits::text AS debits, ledger::text AS ledger FROM customer_account_subledger_totals_162($1) ORDER BY currency`,
    [auth.tenantId]);
    const reconciliation = await depositsReconciliation(client, auth.tenantId);
    const configured = reconciliation.lines.some(line => line.status !== 'NOT_CONFIGURED');
    const status = !configured ? 'NOT_RECONCILED'
      : reconciliation.unlinkedDeposits === 0 && reconciliation.unlinkedWithdrawals === 0 && reconciliation.unlinkedReversals === 0
        && reconciliation.unlinkedTransfers === 0 && reconciliation.unlinkedLoanPayments === 0
        && reconciliation.lines.every(line => line.status === 'RECONCILED')
        // 173: intereses por pagar frente a lo devengado sin acreditar y acreditaciones completas.
        && (!reconciliation.interest || (reconciliation.interest.incompletePostings === 0
          && reconciliation.interest.byCurrency.every(line => line.status === 'RECONCILED')))
        ? 'RECONCILED' : 'DIFFERENCE';
    return { subledger: totals.rows,
      generalLedger: { status: configured ? 'CONFIGURED' : 'NOT_CONFIGURED', liabilityRole: 'CUSTOMER_DEPOSITS_LIABILITY',
        lines: reconciliation.lines },
      unlinkedDeposits: reconciliation.unlinkedDeposits, unlinkedWithdrawals: reconciliation.unlinkedWithdrawals, unlinkedReversals: reconciliation.unlinkedReversals,
      unlinkedTransfers: reconciliation.unlinkedTransfers,
      unlinkedLoanPayments: reconciliation.unlinkedLoanPayments,
      interest: reconciliation.interest,
      status, ...LEDGER_STATE };
  }));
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

export async function myAccountBalance(req: Request) {
  const auth = authOf(req), accountId = String(req.params.accountId);
  return repository.withTenant(auth.tenantId, client => companyWideRead(client, async () => {
    await assertOwnAccount(client, auth.tenantId, auth.userId, accountId);
    return balanceSnapshot(client, auth.tenantId, accountId);
  }));
}

export async function myAccountMovements(req: Request) {
  const auth = authOf(req), accountId = String(req.params.accountId);
  return repository.withTenant(auth.tenantId, client => companyWideRead(client, async () => {
    await assertOwnAccount(client, auth.tenantId, auth.userId, accountId);
    const page = await movementsPage(client, auth.tenantId, accountId, req.query);
    // La vista propia no expone identificadores internos de operadores ni contabilidad.
    return { ...page, items: page.items.map(({ createdBy: _createdBy, createdByName: _name, accountingEventId: _event,
      ...item }) => item) };
  }));
}

// --- Contratos internos para 2B/2C (sin ruta HTTP) --------------------------------

/**
 * Registra un movimiento confirmado dentro de la transacción del llamador (la
 * misma que su operación de Caja y su hecho contable). Idempotente por clave:
 * el mismo comando devuelve el movimiento existente; otro comando con la misma
 * clave falla. La base decide fondos, restricciones y habilitación del tipo.
 */
export async function postMovement(client: PoolClient, rawInput: MovementInput) {
  const input = movementInputSchema.parse(rawInput);
  const print = fingerprint([input.accountId, input.movementType, input.direction, input.amount, input.currency,
    input.operationalDate, input.actorId, input.sourceModule, input.sourceType, input.sourceId,
    input.accountingEventId, input.reversalOf, input.consumedHoldId]);
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 162))', [`${input.tenantId}:${input.idempotencyKey}`]);
  const existing = await client.query<{ id: string; request_fingerprint: string }>(
    'SELECT id, request_fingerprint FROM customer_account_movements WHERE tenant_id=$1 AND idempotency_key=$2',
    [input.tenantId, input.idempotencyKey]);
  if (existing.rows[0]) {
    if (existing.rows[0].request_fingerprint !== print) fail(409, 'IDEMPOTENCY_CONFLICT', 'Esa clave ya se usó para otra operación.');
    return { id: existing.rows[0].id, replayed: true };
  }
  const inserted = await client.query<{ id: string }>(`INSERT INTO customer_account_movements(tenant_id,account_id,sequence,
      movement_type,direction,amount,currency,operational_date,created_by,source_module,source_type,source_id,
      idempotency_key,request_fingerprint,document_references,description,correlation_id,accounting_event_id,
      reversal_of,consumed_hold_id)
    VALUES($1,$2,1,$3,$4,$5::numeric,$6,$7::date,$8,$9,$10,$11,$12,$13,$14::jsonb,$15,$16,$17,$18,$19) RETURNING id`,
  [input.tenantId, input.accountId, input.movementType, input.direction, input.amount, input.currency,
    input.operationalDate, input.actorId, input.sourceModule, input.sourceType, input.sourceId, input.idempotencyKey,
    print, JSON.stringify(input.documentReferences), input.description, input.correlationId, input.accountingEventId,
    input.reversalOf, input.consumedHoldId]);
  return { id: inserted.rows[0]!.id, replayed: false };
}

/** Reserva operativa para un débito futuro sujeto a aprobación (2C). */
export async function reserveFunds(client: PoolClient, rawInput: ReserveInput) {
  const input = reserveInputSchema.parse(rawInput);
  const print = fingerprint(['OPERATIONAL', input.accountId, input.amount, input.currency, input.actorId,
    input.sourceModule, input.sourceType, input.sourceId, input.expiresAt]);
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 162))', [`${input.tenantId}:${input.idempotencyKey}`]);
  const existing = await client.query<{ id: string; request_fingerprint: string }>(
    'SELECT id, request_fingerprint FROM customer_account_holds WHERE tenant_id=$1 AND idempotency_key=$2',
    [input.tenantId, input.idempotencyKey]);
  if (existing.rows[0]) {
    if (existing.rows[0].request_fingerprint !== print) fail(409, 'IDEMPOTENCY_CONFLICT', 'Esa clave ya se usó para otra operación.');
    return { id: existing.rows[0].id, replayed: true };
  }
  const inserted = await client.query<{ id: string }>(`INSERT INTO customer_account_holds(tenant_id,account_id,kind,amount,
      currency,reason,expires_at,source_module,source_type,source_id,idempotency_key,request_fingerprint,created_by)
    VALUES($1,$2,'OPERATIONAL',$3::numeric,$4,$5,$6::timestamptz,$7,$8,$9,$10,$11,$12) RETURNING id`,
  [input.tenantId, input.accountId, input.amount, input.currency, input.reason, input.expiresAt, input.sourceModule,
    input.sourceType, input.sourceId, input.idempotencyKey, print, input.actorId]);
  return { id: inserted.rows[0]!.id, replayed: false };
}

/** Libera una reserva operativa cuando su operación no procede (rechazo/cancelación). */
export async function releaseReserve(client: PoolClient, input: { tenantId: string; holdId: string; actorId: string; reason: string }) {
  const result = await client.query(`UPDATE customer_account_holds SET status='RELEASED', closed_by=$3, close_reason=$4,
      version=version+1 WHERE tenant_id=$1 AND id=$2 AND kind='OPERATIONAL' AND status='ACTIVE' RETURNING id`,
  [input.tenantId, input.holdId, input.actorId, input.reason]);
  if (!result.rows[0]) fail(409, 'ACCOUNT_HOLD_TRANSITION_INVALID', 'La reserva no está activa.');
}

/** Deja constancia de las retenciones vencidas de la empresa de la sesión. */
export async function expireHolds(client: PoolClient, tenantId: string) {
  const result = await client.query<{ changed: number }>('SELECT customer_account_holds_expire_162($1) AS changed', [tenantId]);
  return result.rows[0]!.changed;
}
