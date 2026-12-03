import {manualRetryAvailability} from './account-autodebit-manual-retry.service.js';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { accountsRepository as repository } from './accounts.repository.js';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { assignedPortfolioOnly, authOf } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { assertAuthorizedBranch } from '../branches/branch-access.service.js';
import { fail } from './account-gates.js';
import { assertDecisionAllowed } from './accounts.service.js';
import {
  explainFailure, exceptionListSchema, exceptionNoteSchema, nextStepOf, requiresAttention, situationOf, type ObligationState
} from './account-autodebit-exceptions.rules.js';
import { clientDisplayName, clientNameSql } from '../../shared/client-display-name.js';

/**
 * Gestión de excepciones de débitos automáticos (sin migración, sobre 171/172).
 *
 * Solo lectura y seguimiento: consulta ejecuciones e intentos con el alcance de
 * quien consulta (empresa por RLS, sucursal por RLS de cuentas/préstamos más el
 * filtro explícito, cartera asignada) y registra observaciones en la auditoría
 * append-only. Nunca cambia una ejecución, no reintenta ni cobra: la recuperación
 * de una cuota es el cobro canónico de Pagos, que vuelve a validar mandato,
 * fondos, préstamo, intención e idempotencia. Reconocer y cerrar siguen siendo
 * las transiciones de la alerta 172.
 */

export const EXCEPTION_NOTE_ACTION = 'ACCOUNT_AUTODEBIT_EXCEPTION_NOTED';

const VIEW_FILTER: Readonly<Record<string, string>> = {
  ATTENTION: `(x.status = 'FAILED' AND coalesce(ob.state,'UNKNOWN') <> 'PAID' OR oa.id IS NOT NULL)`,
  FAILED: `x.status = 'FAILED'`,
  RESCHEDULED: `x.status = 'RETRY_PENDING'`,
  PENDING: `x.status = 'SCHEDULED'`,
  COMPLETED: `x.status IN ('SUCCEEDED','NOTHING_DUE')`,
  ALL: 'true'
};

const columns = `x.id, x.mandate_id AS "mandateId", x.loan_id AS "loanId", l.loan_number AS "loanNumber",
  x.account_id AS "accountId", a.account_number AS "accountNumber", m.client_id AS "clientId",
  c.first_name AS "holderFirstName", c.last_name AS "holderLastName", m.branch_id AS "branchId", b.name AS "branchName",
  x.obligation_due_date::text AS "obligationDueDate", x.scheduled_for::text AS "scheduledFor", x.status,
  x.version, x.attempts, x.max_attempts AS "maxAttempts", x.next_attempt_at AS "nextAttemptAt", x.last_outcome AS "lastOutcome",
  x.last_detail AS "lastDetail", x.receipt_number AS "receiptNumber", x.voucher_number AS "voucherNumber",
  x.amount::text AS amount, m.currency, x.updated_at AS "updatedAt", x.completed_at AS "completedAt",
  coalesce(ob.state,'UNKNOWN') AS "obligationState", oa.id AS "openAlertId", oa.status AS "openAlertStatus"`;
const joins = `FROM customer_account_autodebit_executions x
  JOIN customer_account_autodebit_mandates m ON m.tenant_id=x.tenant_id AND m.id=x.mandate_id
  JOIN customer_accounts a ON a.tenant_id=x.tenant_id AND a.id=x.account_id
  JOIN loans l ON l.tenant_id=x.tenant_id AND l.id=x.loan_id
  JOIN clients c ON c.tenant_id=m.tenant_id AND c.id=m.client_id
  LEFT JOIN branches b ON b.tenant_id=m.tenant_id AND b.id=m.branch_id
  LEFT JOIN LATERAL (SELECT CASE WHEN count(*)=0 THEN NULL WHEN bool_and(i.status='PAID') THEN 'PAID' ELSE 'PENDING' END AS state
    FROM installments i WHERE i.tenant_id=x.tenant_id AND i.loan_id=x.loan_id AND i.is_active AND i.due_date=x.obligation_due_date) ob ON true
  LEFT JOIN LATERAL (SELECT al.id, al.status FROM customer_account_autodebit_alerts al
    WHERE al.tenant_id=x.tenant_id AND al.execution_id=x.id AND al.status <> 'RESOLVED'
    ORDER BY al.last_raised_at DESC, al.id LIMIT 1) oa ON true`;

type Row = Record<string, unknown> & { id: string; status: string; lastOutcome: string | null; lastDetail: string | null;
  obligationState: ObligationState; openAlertId: string | null; nextAttemptAt: string | null; accountId: string; branchId: string };

function present(row: Row, showHolder: boolean) {
  const { holderFirstName, holderLastName, ...rest } = row;
  const failure = explainFailure(row.lastOutcome, row.lastDetail);
  const hasOpenAlert = Boolean(row.openAlertId);
  return {
    ...rest,
    // El registro técnico (primera palabra del error) no se muestra: se explica.
    lastDetail: failure?.failureClass === 'TECHNICAL' ? null : row.lastDetail,
    holderName: showHolder ? clientDisplayName({ firstName: holderFirstName, lastName: holderLastName }) || null : null,
    situation: situationOf(row.status),
    failure,
    requiresAttention: requiresAttention({ status: row.status, obligation: row.obligationState, hasOpenAlert }),
    nextStep: nextStepOf({ status: row.status, obligation: row.obligationState, failure, nextAttemptAt: row.nextAttemptAt, hasOpenAlert })
  };
}

function filtersOf(req: Request) {
  const auth = authOf(req), filters = exceptionListSchema.parse(req.query ?? {});
  if (filters.branchId) assertAuthorizedBranch(req, filters.branchId);
  const showHolder = hasPermission(auth, 'clients.view');
  const scopeUser = assignedPortfolioOnly(req) ? auth.userId : null;
  // Sin permiso de clientes no se busca por nombre: el resultado revelaría a quién pertenece.
  const search = filters.search ? `%${filters.search.replace(/[\\%_]/g, char => `\\${char}`)}%` : null;
  const scope = `x.tenant_id=$1 AND ($2::uuid IS NULL OR l.assigned_to=$2) AND ($3::uuid IS NULL OR m.branch_id=$3)
    AND ($4::uuid IS NULL OR x.loan_id=$4) AND ($5::uuid IS NULL OR m.client_id=$5)
    AND ($6::date IS NULL OR x.obligation_due_date >= $6) AND ($7::date IS NULL OR x.obligation_due_date <= $7)
    AND ($8::text IS NULL OR x.status=$8)
    AND ($9::text IS NULL OR l.loan_number ILIKE $9 OR a.account_number ILIKE $9
      OR ($10::boolean AND ${clientNameSql('c')} ILIKE $9))`;
  const values = [auth.tenantId, scopeUser, filters.branchId ?? null, filters.loanId ?? null, filters.clientId ?? null,
    filters.from ?? null, filters.to ?? null, filters.status ?? null, search, showHolder];
  return { auth, filters, showHolder, scope, values };
}

export async function listAutoDebitExceptions(req: Request) {
  const { auth, filters, showHolder, scope, values } = filtersOf(req);
  return repository.withTenant(auth.tenantId, async client => {
    const where = `WHERE ${scope} AND ${VIEW_FILTER[filters.view]}`;
    const rows = (await client.query<Row>(`SELECT ${columns} ${joins} ${where}
        ORDER BY CASE x.status WHEN 'FAILED' THEN 0 WHEN 'RETRY_PENDING' THEN 1 WHEN 'SCHEDULED' THEN 2 ELSE 3 END,
          x.obligation_due_date DESC, x.updated_at DESC, x.id LIMIT $11 OFFSET $12`,
    [...values, filters.pageSize, (filters.page - 1) * filters.pageSize])).rows;
    const total = (await client.query<{ total: number }>(`SELECT count(*)::int AS total ${joins} ${where}`, values)).rows[0]!.total;
    // Contadores con el mismo alcance y filtros que la lista (salvo la vista).
    const summary = (await client.query(`SELECT
        count(*) FILTER (WHERE ${VIEW_FILTER.ATTENTION})::int AS attention,
        count(*) FILTER (WHERE x.status='FAILED')::int AS failed,
        count(*) FILTER (WHERE x.status='RETRY_PENDING')::int AS rescheduled,
        count(*) FILTER (WHERE x.status='SCHEDULED')::int AS pending,
        count(*) FILTER (WHERE x.status IN ('SUCCEEDED','NOTHING_DUE'))::int AS completed
      ${joins} WHERE ${scope}`, values)).rows[0];
    return { items: rows.map(row => present(row, showHolder)), total, page: filters.page, pageSize: filters.pageSize, summary };
  });
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function executionIdOf(req: Request) {
  const id = String(req.params.executionId ?? '');
  if (!uuidPattern.test(id)) fail(404, 'ACCOUNT_AUTODEBIT_EXECUTION_NOT_FOUND', 'Débito automático no encontrado.');
  return id;
}

async function executionById(client: PoolClient, tenantId: string, id: string, scopeUser: string | null) {
  const row = (await client.query<Row>(`SELECT ${columns} ${joins}
      WHERE x.tenant_id=$1 AND x.id=$2 AND ($3::uuid IS NULL OR l.assigned_to=$3)`, [tenantId, id, scopeUser])).rows[0];
  if (!row) fail(404, 'ACCOUNT_AUTODEBIT_EXECUTION_NOT_FOUND', 'Débito automático no encontrado.');
  return row;
}

/** Estado de la cuota de la obligación, para confirmar el resultado de una recuperación. */
export async function obligationStateOf(client: PoolClient, tenantId: string, executionId: string): Promise<ObligationState> {
  const row = (await client.query<{ state: ObligationState | null }>(`SELECT ob.state FROM customer_account_autodebit_executions x
      LEFT JOIN LATERAL (SELECT CASE WHEN count(*)=0 THEN NULL WHEN bool_and(i.status='PAID') THEN 'PAID' ELSE 'PENDING' END AS state
        FROM installments i WHERE i.tenant_id=x.tenant_id AND i.loan_id=x.loan_id AND i.is_active AND i.due_date=x.obligation_due_date) ob ON true
     WHERE x.tenant_id=$1 AND x.id=$2`, [tenantId, executionId])).rows[0];
  return row?.state ?? 'UNKNOWN';
}

async function notesOf(client: PoolClient, tenantId: string, accountId: string, executionId: string) {
  return (await client.query(`SELECT al.id, al.metadata->>'note' AS note, u.name AS "actorName", al.created_at AS "recordedAt"
      FROM audit_logs al LEFT JOIN users u ON u.id = al.user_id
     WHERE al.tenant_id=$1 AND al.action=$2 AND al.entity_type='customer-account' AND al.entity_id::text=$3
       AND al.metadata->>'executionId'=$4 ORDER BY al.created_at, al.id`,
  [tenantId, EXCEPTION_NOTE_ACTION, accountId, executionId])).rows;
}

/** Detalle: intentos explicados, alertas, observaciones y la acción permitida. */
export async function autoDebitExceptionDetail(req: Request) {
  const auth = authOf(req), id = executionIdOf(req);
  const scopeUser = assignedPortfolioOnly(req) ? auth.userId : null;
  const showHolder = hasPermission(auth, 'clients.view');
  const canRetry = await manualRetryAvailability(req);
  return repository.withTenant(auth.tenantId, async client => {
    const row = await executionById(client, auth.tenantId, id, scopeUser);
    const attempts = (await client.query<{ outcome: string; detail: string | null }>(`SELECT t.attempt_no AS "attemptNo", t.outcome,
        t.amount_due::text AS "amountDue", t.available::text AS available, t.detail, t.attempted_at AS "attemptedAt"
        FROM customer_account_autodebit_attempts t WHERE t.tenant_id=$1 AND t.execution_id=$2 ORDER BY t.attempt_no`,
    [auth.tenantId, id])).rows.map(attempt => {
      const failure = explainFailure(attempt.outcome, attempt.detail);
      return { ...attempt, detail: failure?.failureClass === 'TECHNICAL' ? null : attempt.detail, failure };
    });
    const alerts = (await client.query(`SELECT al.id, al.alert_kind AS kind, al.status, al.resolution, al.version,
        al.last_raised_at AS "lastRaisedAt", al.resolved_at AS "resolvedAt", al.resolution_note AS "resolutionNote"
        FROM customer_account_autodebit_alerts al WHERE al.tenant_id=$1 AND al.execution_id=$2 ORDER BY al.last_raised_at DESC`,
    [auth.tenantId, id])).rows;
    const manualRetry=(await client.query(`SELECT r.requested_at AS "requestedAt",r.attempt_no AS "attemptNo",r.reason,u.name AS "actorName"
      FROM customer_account_autodebit_manual_retries r LEFT JOIN users u ON u.id=r.requested_by
      WHERE r.tenant_id=$1 AND r.execution_id=$2`,[auth.tenantId,id])).rows[0]??null;
    const manage = hasPermission(auth, 'accounts.autodebit.manage');
    return {
      ...present(row, showHolder), manualRetry, attemptHistory: attempts, alerts, notes: await notesOf(client, auth.tenantId, row.accountId, id),
      capabilities: {
        canNote: manage, canRetry,
        // La recuperación es el cobro canónico de Pagos, con sus propios permisos y validaciones.
        canCollect: row.status === 'FAILED' && row.obligationState !== 'PAID'
          && (hasPermission(auth, 'accounts.loan-payments.create') || hasPermission(auth, 'payments.create'))
      }
    };
  });
}

/**
 * Observación de seguimiento: evento append-only en la auditoría, sin cambiar la
 * ejecución ni la alerta. Idempotente por clave (doble clic o reintento de red
 * devuelven la misma observación); la clave con otro contenido es un conflicto.
 */
export async function addAutoDebitExceptionNote(req: Request) {
  const auth = authOf(req), id = executionIdOf(req), data = exceptionNoteSchema.parse(req.body);
  // Además del permiso de la ruta: el servicio no registra seguimiento sin él.
  if (!hasPermission(auth, 'accounts.autodebit.manage')) fail(403, 'FORBIDDEN', 'No tienes permiso para gestionar débitos automáticos.');
  const scopeUser = assignedPortfolioOnly(req) ? auth.userId : null;
  const current = await repository.withTenant(auth.tenantId, client => executionById(client, auth.tenantId, id, scopeUser));
  await assertDecisionAllowed(req, current.accountId, 'AUTODEBIT_EXCEPTION_NOTE');
  return repository.withTenant(auth.tenantId, async client => {
    const row = await executionById(client, auth.tenantId, id, scopeUser);
    await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 186))`, [`autodebit-note:${auth.tenantId}:${data.idempotencyKey}`]);
    const previous = (await client.query<{ executionId: string; note: string; userId: string }>(`SELECT metadata->>'executionId' AS "executionId",
        metadata->>'note' AS note, user_id AS "userId" FROM audit_logs
       WHERE tenant_id=$1 AND action=$2 AND metadata->>'idempotencyKey'=$3 LIMIT 1`,
    [auth.tenantId, EXCEPTION_NOTE_ACTION, data.idempotencyKey])).rows[0];
    if (previous) {
      if (previous.executionId !== id || previous.note !== data.note || previous.userId !== auth.userId) {
        fail(409, 'IDEMPOTENCY_CONFLICT', 'Esta observación ya se registró con otro contenido: vuelve a escribirla.');
      }
      return { notes: await notesOf(client, auth.tenantId, row.accountId, id), replayed: true };
    }
    await audit(client, auth.tenantId, auth.userId, EXCEPTION_NOTE_ACTION, 'customer-account', row.accountId, {
      executionId: id, branchId: row.branchId, note: data.note, idempotencyKey: data.idempotencyKey,
      status: row.status, obligationState: row.obligationState
    });
    return { notes: await notesOf(client, auth.tenantId, row.accountId, id), replayed: false };
  });
}
