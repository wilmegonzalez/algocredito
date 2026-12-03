import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { accountsRepository as repository } from './accounts.repository.js';
import { runWithBranchContext } from '../../core/database/branch-request-context.js';
import { isDatabaseUnavailable } from '../../core/database/connection.js';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { assignedPortfolioOnly, authOf } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { isShutdownNoise } from '../../shared/worker-lifecycle.js';
import { enqueueNotificationEvent } from '../notifications/notification-events.js';
import { fail } from './account-gates.js';
import { assertDecisionAllowed } from './accounts.service.js';
import { obligationStateOf } from './account-autodebit-exceptions.service.js';
import { classifyAutoDebitSchema, type AutoDebitSchemaState } from './account-autodebit.rules.js';
import {
  ALERT_TITLES, AUTODEBIT_ALERTS_REQUIRED_SCHEMA_VERSION, DEFINITIVE_OUTCOMES, FAILED_ALERT_LOOKBACK_DAYS, RETRYABLE_OUTCOMES,
  TECHNICAL_ALERT_THRESHOLD, TECHNICAL_OUTCOMES, alertAcknowledgeSchema, alertListSchema, alertResolveSchema, recommendedAction,
  type AlertKind
} from './account-autodebit-alerts.rules.js';
import { clientDisplayName } from '../../shared/client-display-name.js';

/**
 * Alertas operativas de débitos automáticos (cierre 2H-03, schema 172).
 *
 * El barrido (`scanAutoDebitAlerts`) lee ejecuciones e intentos y levanta,
 * despeja o reabre alertas; nunca toca ejecuciones, cobros, cuentas ni
 * contabilidad, y corre en su propia transacción: un fallo de las alertas no
 * puede deshacer ni bloquear un cobro. Lo invocan dos procesos independientes:
 *
 * - el worker de débitos, al terminar cada pasada de una empresa;
 * - el monitor de alertas operativas (otro ciclo del proceso API), que es el
 *   observador del atraso: si el worker de débitos se detiene o se atasca, las
 *   ejecuciones abiertas superan el margen y el monitor lo avisa. Si se cae el
 *   proceso entero, ninguno de los dos corre: esa caída solo la detecta una
 *   vigilancia externa del servicio (fuera de la aplicación).
 *
 * Duplicados: una alerta por ejecución y tipo (UNIQUE en la base) y `ON CONFLICT
 * DO NOTHING`; dos barridos simultáneos, un reinicio o una ejecución repetida no
 * crean otra. Lo atendido por una persona no se regenera; solo un aviso de
 * procesamiento que el sistema despejó se reabre si el atraso vuelve.
 *
 * Reconocer o atender una alerta solo cambia la alerta: no reintenta, no cobra,
 * no confirma pagos ni toca mandatos.
 */

const BRANCH_ALL = { mode: 'ALL' as const, branchId: null, canViewAll: true, allowedBranchIds: [], branches: [] };
const RETRYABLE = [...RETRYABLE_OUTCOMES];
const DEFINITIVE = [...DEFINITIVE_OUTCOMES];
const TECHNICAL = [...TECHNICAL_OUTCOMES];

/** Ledger y estructura de 172; solo lectura. Sin READY no se escribe ninguna alerta. */
export async function autoDebitAlertsSchemaState(): Promise<AutoDebitSchemaState> {
  try {
    const observed = (await repository.query<{ ledger_covers: boolean; structure_present: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM schema_migrations applied
                       WHERE applied.version = $1
                          OR (applied.name ~ '^baseline_v[0-9]{3,}$' AND applied.version >= $1)) AS ledger_covers,
              to_regclass('public.customer_account_autodebit_alerts') IS NOT NULL
              AND to_regclass('public.customer_account_autodebit_alert_events') IS NOT NULL AS structure_present`,
      [AUTODEBIT_ALERTS_REQUIRED_SCHEMA_VERSION])).rows[0];
    return classifyAutoDebitSchema(observed ? { ledgerCovers: observed.ledger_covers, structurePresent: observed.structure_present } : null);
  } catch (error) {
    if (isShutdownNoise(error) || isDatabaseUnavailable(error)) throw error;
    return 'UNVERIFIED';
  }
}

export interface AlertScanResult { raised: number; reopened: number; cleared: number; superseded: number }

/** Columnas de una alerta nueva; la guarda de la base fija estado, categoría, prioridad e intentos. */
const INSERT_COLUMNS = `id, tenant_id, execution_id, mandate_id, loan_id, account_id, branch_id, alert_kind, category, priority,
  attempts, max_attempts, status, last_event`;
const INSERT_DEFAULTS = `'BUSINESS', 'MEDIUM', x.attempts, x.max_attempts, 'OPEN', 'RAISED'`;

/**
 * Ventana y margen de hoy en la zona de la empresa. Fuera de la ventana nada está
 * atrasado; sin configuración habilitada, tampoco (el cobro está apagado).
 */
const OVERDUE_CTE = `clock AS (
    SELECT coalesce($2::timestamptz, CURRENT_TIMESTAMP) AS now, g.timezone, s.window_start, s.window_end, s.overdue_alert_minutes
      FROM organizations g JOIN customer_account_autodebit_settings s ON s.tenant_id = g.id
     WHERE g.id = $1 AND s.enabled),
  bounds AS (
    SELECT now, overdue_alert_minutes AS margin,
           ((now AT TIME ZONE timezone)::date + window_start) AT TIME ZONE timezone AS start_ts,
           ((now AT TIME ZONE timezone)::date + window_end) AT TIME ZONE timezone AS end_ts
      FROM clock),
  overdue AS (
    SELECT x.id FROM customer_account_autodebit_executions x, bounds b
     WHERE x.tenant_id = $1 AND x.status IN ('SCHEDULED','RETRY_PENDING')
       AND b.now >= b.start_ts AND b.now < b.end_ts
       AND b.now - greatest(x.next_attempt_at, b.start_ts) > make_interval(mins => b.margin))`;

/** Lock FK references explicitly in collection order, never waiting on busy
 * financial rows. Execution claims precede mandate -> loan -> account. A busy
 * candidate is left for the next scan; no business state or alert is discarded. */
async function lockAlertCandidates(client: PoolClient, tenantId: string): Promise<string[]> {
  const candidates = (await client.query<{ id: string; mandate_id: string; loan_id: string; account_id: string }>(
    `SELECT id, mandate_id, loan_id, account_id FROM customer_account_autodebit_executions
      WHERE tenant_id=$1 AND status IN ('SCHEDULED','RETRY_PENDING','FAILED')
      ORDER BY id FOR KEY SHARE SKIP LOCKED`, [tenantId])).rows;
  const ready: string[] = [];
  for (const row of candidates) {
    await client.query('SAVEPOINT autodebit_alert_refs_172');
    let available = true;
    for (const [table, id] of [['customer_account_autodebit_mandates', row.mandate_id],
      ['loans', row.loan_id], ['customer_accounts', row.account_id]]) {
      // Table names are a fixed server-owned list, never user input.
      if (!(await client.query(`SELECT id FROM ${table} WHERE tenant_id=$1 AND id=$2
        FOR KEY SHARE SKIP LOCKED`, [tenantId, id])).rowCount) { available = false; break; }
    }
    if (available) ready.push(row.id);
    else await client.query('ROLLBACK TO SAVEPOINT autodebit_alert_refs_172');
    await client.query('RELEASE SAVEPOINT autodebit_alert_refs_172');
  }
  return ready;
}

/**
 * Barrido idempotente de una empresa, en la transacción del llamador (con el
 * contexto de la empresa fijado). `asOf` solo existe para pruebas con reloj
 * controlado del atraso; las fechas de las alertas las pone la base.
 */
export async function scanAutoDebitAlerts(client: PoolClient, tenantId: string, asOf: Date | null = null): Promise<AlertScanResult> {
  const now = asOf?.toISOString() ?? null;
  const raisedIds: string[] = [];
  const candidates = await lockAlertCandidates(client, tenantId);

  // A y B: ejecuciones fallidas recientes sin su alerta.
  const failed = await client.query<{ id: string }>(`INSERT INTO customer_account_autodebit_alerts(${INSERT_COLUMNS})
      SELECT gen_random_uuid(), x.tenant_id, x.id, x.mandate_id, x.loan_id, x.account_id, a.branch_id,
             CASE WHEN x.last_outcome = ANY($3::text[]) THEN 'FAILED_DEFINITIVE' ELSE 'RETRIES_EXHAUSTED' END, ${INSERT_DEFAULTS}
        FROM customer_account_autodebit_executions x
        JOIN customer_accounts a ON a.tenant_id = x.tenant_id AND a.id = x.account_id
       WHERE x.tenant_id = $1 AND x.id = ANY($6::uuid[]) AND x.status = 'FAILED'
         AND x.completed_at >= coalesce($2::timestamptz, CURRENT_TIMESTAMP) - make_interval(days => $5)
         AND (x.last_outcome = ANY($3::text[]) OR (x.attempts = x.max_attempts AND x.last_outcome = ANY($4::text[])))
       ORDER BY x.id
      ON CONFLICT (tenant_id, execution_id, alert_kind) DO NOTHING RETURNING id`,
  [tenantId, now, DEFINITIVE, RETRYABLE, FAILED_ALERT_LOOKBACK_DAYS, candidates]);
  raisedIds.push(...failed.rows.map(row => row.id));

  // Los avisos tempranos de una ejecución que terminó fallida pasan al definitivo.
  const superseded = await client.query(`WITH target AS (
        SELECT al.id FROM customer_account_autodebit_alerts al
          JOIN customer_account_autodebit_executions x ON x.tenant_id = al.tenant_id AND x.id = al.execution_id
         WHERE al.tenant_id = $1 AND al.status <> 'RESOLVED' AND al.alert_kind IN ('TECHNICAL_REPEATED','OVERDUE_UNPROCESSED')
           AND x.status = 'FAILED' ORDER BY al.id FOR UPDATE OF al SKIP LOCKED)
      UPDATE customer_account_autodebit_alerts al SET last_event = 'SUPERSEDED', last_actor_id = NULL,
             last_note = 'La ejecución terminó fallida: la sigue su alerta definitiva.', version = al.version + 1
        FROM target WHERE al.tenant_id = $1 AND al.id = target.id`, [tenantId]);

  // El fallo técnico desapareció: la ejecución se cobró, se cerró o el último intento ya no fue técnico.
  const technicalCleared = await client.query(`WITH target AS (
        SELECT al.id FROM customer_account_autodebit_alerts al
          JOIN customer_account_autodebit_executions x ON x.tenant_id = al.tenant_id AND x.id = al.execution_id
         WHERE al.tenant_id = $1 AND al.status <> 'RESOLVED' AND al.alert_kind = 'TECHNICAL_REPEATED' AND x.status <> 'FAILED'
           AND NOT (x.status = 'RETRY_PENDING' AND x.last_outcome = ANY($2::text[])) ORDER BY al.id FOR UPDATE OF al SKIP LOCKED)
      UPDATE customer_account_autodebit_alerts al SET last_event = 'AUTO_CLEARED', last_actor_id = NULL,
             last_note = 'El fallo técnico no se repitió en el último intento.', version = al.version + 1
        FROM target WHERE al.tenant_id = $1 AND al.id = target.id`, [tenantId, TECHNICAL]);

  // C: los últimos intentos de una ejecución con reintentos pendientes fueron técnicos.
  const technical = await client.query<{ id: string }>(`INSERT INTO customer_account_autodebit_alerts(${INSERT_COLUMNS})
      SELECT gen_random_uuid(), x.tenant_id, x.id, x.mandate_id, x.loan_id, x.account_id, a.branch_id, 'TECHNICAL_REPEATED',
             ${INSERT_DEFAULTS}
        FROM customer_account_autodebit_executions x
        JOIN customer_accounts a ON a.tenant_id = x.tenant_id AND a.id = x.account_id
       WHERE x.tenant_id = $1 AND x.id = ANY($4::uuid[]) AND x.status = 'RETRY_PENDING' AND x.attempts >= $3 AND x.last_outcome = ANY($2::text[])
         AND (SELECT count(*) FROM customer_account_autodebit_attempts t
               WHERE t.tenant_id = x.tenant_id AND t.execution_id = x.id AND t.attempt_no > x.attempts - $3
                 AND t.outcome = ANY($2::text[])) = $3
       ORDER BY x.id
      ON CONFLICT (tenant_id, execution_id, alert_kind) DO NOTHING RETURNING id`,
  [tenantId, TECHNICAL, TECHNICAL_ALERT_THRESHOLD, candidates]);
  raisedIds.push(...technical.rows.map(row => row.id));

  // D: atraso de procesamiento. Despejar lo que ya avanzó, reabrir lo que el
  // sistema había despejado y vuelve a atrasarse, y levantar lo nuevo.
  const overdueCleared = await client.query(`WITH ${OVERDUE_CTE},
      target AS (
        SELECT al.id FROM customer_account_autodebit_alerts al
          JOIN customer_account_autodebit_executions x ON x.tenant_id = al.tenant_id AND x.id = al.execution_id
         WHERE al.tenant_id = $1 AND al.status <> 'RESOLVED' AND al.alert_kind = 'OVERDUE_UNPROCESSED'
           AND x.id NOT IN (SELECT id FROM overdue)
           AND (x.status NOT IN ('SCHEDULED','RETRY_PENDING') OR x.attempts > al.attempts
                OR x.next_attempt_at > coalesce($2::timestamptz, CURRENT_TIMESTAMP))
         ORDER BY al.id FOR UPDATE OF al SKIP LOCKED)
      UPDATE customer_account_autodebit_alerts al SET last_event = 'AUTO_CLEARED', last_actor_id = NULL,
             last_note = 'La ejecución volvió a procesarse.', version = al.version + 1
        FROM target WHERE al.tenant_id = $1 AND al.id = target.id`, [tenantId, now]);
  const reopened = await client.query<{ id: string }>(`WITH ${OVERDUE_CTE},
      target AS (
        SELECT al.id FROM customer_account_autodebit_alerts al
         WHERE al.tenant_id = $1 AND al.alert_kind = 'OVERDUE_UNPROCESSED' AND al.status = 'RESOLVED'
           AND al.resolution = 'AUTO_CLEARED' AND al.execution_id IN (SELECT id FROM overdue)
         ORDER BY al.id FOR UPDATE OF al SKIP LOCKED)
      UPDATE customer_account_autodebit_alerts al SET last_event = 'REOPENED', last_actor_id = NULL, last_note = NULL,
             version = al.version + 1
        FROM target WHERE al.tenant_id = $1 AND al.id = target.id RETURNING al.id`, [tenantId, now]);
  const overdue = await client.query<{ id: string }>(`WITH ${OVERDUE_CTE}
      INSERT INTO customer_account_autodebit_alerts(${INSERT_COLUMNS})
      SELECT gen_random_uuid(), x.tenant_id, x.id, x.mandate_id, x.loan_id, x.account_id, a.branch_id, 'OVERDUE_UNPROCESSED',
             ${INSERT_DEFAULTS}
        FROM customer_account_autodebit_executions x
        JOIN customer_accounts a ON a.tenant_id = x.tenant_id AND a.id = x.account_id
       WHERE x.tenant_id = $1 AND x.id = ANY($3::uuid[]) AND x.id IN (SELECT id FROM overdue)
       ORDER BY x.id
      ON CONFLICT (tenant_id, execution_id, alert_kind) DO NOTHING RETURNING id`, [tenantId, now, candidates]);
  raisedIds.push(...overdue.rows.map(row => row.id));

  await notifyRaised(client, tenantId, [...raisedIds, ...reopened.rows.map(row => row.id)]);
  return {
    raised: raisedIds.length, reopened: reopened.rowCount ?? 0,
    cleared: (technicalCleared.rowCount ?? 0) + (overdueCleared.rowCount ?? 0), superseded: superseded.rowCount ?? 0
  };
}

/**
 * Aviso interno (bandeja) por cada alerta nueva o reabierta. El canal entrega solo
 * a quien hoy puede ver la alerta (permiso de Cuentas, sucursal de la cuenta y
 * cartera asignada) y la clave de deduplicación evita repetir el mismo aviso. No
 * lleva importes ni saldos.
 */
async function notifyRaised(client: PoolClient, tenantId: string, ids: string[]) {
  if (!ids.length) return;
  const rows = (await client.query<{ id: string; kind: AlertKind; priority: string; occurrences: number; loanId: string;
    loanNumber: string | null; assignedTo: string | null; outcome: string | null }>(
    `SELECT al.id, al.alert_kind AS kind, al.priority, al.occurrences, al.loan_id AS "loanId", l.loan_number AS "loanNumber",
            l.assigned_to AS "assignedTo", al.outcome
       FROM customer_account_autodebit_alerts al JOIN loans l ON l.tenant_id = al.tenant_id AND l.id = al.loan_id
      WHERE al.tenant_id = $1 AND al.id = ANY($2::uuid[]) ORDER BY al.id`, [tenantId, ids])).rows;
  for (const row of rows) {
    await enqueueNotificationEvent(client, {
      tenantId,
      eventType: 'OPERATIONAL_ALERT',
      aggregateType: 'account_autodebit_alert',
      aggregateId: row.id,
      assignedUserId: row.assignedTo,
      title: ALERT_TITLES[row.kind],
      body: row.loanNumber ? `Préstamo ${row.loanNumber}: requiere revisión en Cuentas de clientes.`
        : 'Un débito automático requiere revisión en Cuentas de clientes.',
      resourceType: 'account_autodebit_alert',
      resourceId: row.id,
      actionUrl: '/cuentas?pestana=alerts',
      metadata: { severity: row.priority, alertCode: row.kind, loanId: row.loanId },
      deduplicationKey: `account-autodebit-alert:${row.id}:${row.occurrences}`
    });
  }
}

/**
 * Barrido de una empresa en su propia transacción, con todas las sucursales (lo
 * corre un proceso, no una persona). Nunca lanza salvo que la base no esté
 * disponible o el proceso se esté cerrando: un fallo aquí no afecta a los cobros.
 */
export async function runAutoDebitAlertScan(tenantId: string, asOf: Date | null = null): Promise<AlertScanResult | null> {
  try {
    return await runWithBranchContext(BRANCH_ALL, () => repository.withTenant(tenantId, client => scanAutoDebitAlerts(client, tenantId, asOf)));
  } catch (error) {
    if (isShutdownNoise(error) || isDatabaseUnavailable(error)) throw error;
    console.error('No se pudieron revisar las alertas de débitos automáticos de una empresa.', {
      tenantId, code: (error as { code?: string }).code ?? 'UNKNOWN' });
    return null;
  }
}

// ---------------------------------------------------------------------------
// Bandeja operativa
// ---------------------------------------------------------------------------

const alertColumns = `al.id, al.alert_kind AS kind, al.category, al.priority, al.status, al.resolution, al.outcome, al.attempts,
  al.max_attempts AS "maxAttempts", al.occurrences, al.raised_at AS "raisedAt", al.last_raised_at AS "lastRaisedAt",
  al.updated_at AS "updatedAt", al.version, al.acknowledged_at AS "acknowledgedAt", ack.name AS "acknowledgedByName",
  al.resolved_at AS "resolvedAt", res.name AS "resolvedByName", al.resolution_note AS "resolutionNote",
  al.execution_id AS "executionId", x.obligation_due_date::text AS "obligationDueDate", x.scheduled_for::text AS "scheduledFor",
  x.status AS "executionStatus", x.next_attempt_at AS "nextAttemptAt", x.last_detail AS "lastDetail",
  al.mandate_id AS "mandateId", al.loan_id AS "loanId", l.loan_number AS "loanNumber", al.account_id AS "accountId",
  a.account_number AS "accountNumber", al.branch_id AS "branchId", b.name AS "branchName",
  c.first_name AS "holderFirstName", c.last_name AS "holderLastName"`;
const alertJoins = `FROM customer_account_autodebit_alerts al
  JOIN customer_account_autodebit_executions x ON x.tenant_id = al.tenant_id AND x.id = al.execution_id
  JOIN customer_accounts a ON a.tenant_id = al.tenant_id AND a.id = al.account_id
  JOIN loans l ON l.tenant_id = al.tenant_id AND l.id = al.loan_id
  JOIN clients c ON c.tenant_id = l.tenant_id AND c.id = l.client_id
  JOIN branches b ON b.tenant_id = al.tenant_id AND b.id = al.branch_id
  LEFT JOIN users ack ON ack.id = al.acknowledged_by LEFT JOIN users res ON res.id = al.resolved_by`;

const VIEW_FILTER: Readonly<Record<string, string>> = {
  PENDING: `al.status <> 'RESOLVED'`,
  FAILED: `al.status <> 'RESOLVED' AND al.alert_kind = 'FAILED_DEFINITIVE'`,
  EXHAUSTED: `al.status <> 'RESOLVED' AND al.alert_kind = 'RETRIES_EXHAUSTED'`,
  TECHNICAL: `al.status <> 'RESOLVED' AND (al.alert_kind = 'TECHNICAL_REPEATED' OR al.category = 'TECHNICAL')`,
  OVERDUE: `al.status <> 'RESOLVED' AND al.alert_kind = 'OVERDUE_UNPROCESSED'`,
  ATTENDED: `al.status = 'RESOLVED' AND al.resolution = 'ATTENDED'`,
  ALL: 'true'
};

/** Lo que la pantalla puede ofrecer; el servidor y la base vuelven a decidir. Sin `clients.view`, sin nombre del titular. */
function present(row: Record<string, unknown>, auth: ReturnType<typeof authOf>) {
  const manage = hasPermission(auth, 'accounts.autodebit.manage');
  const showHolder = hasPermission(auth, 'clients.view');
  const { holderFirstName, holderLastName, ...rest } = row;
  return {
    ...rest,
    holderName: showHolder ? clientDisplayName({ firstName: holderFirstName, lastName: holderLastName }) || null : null,
    recommendedAction: recommendedAction(row.kind as AlertKind, (row.outcome as string | null) ?? null),
    capabilities: {
      canAcknowledge: manage && row.status === 'OPEN',
      canResolve: manage && row.status !== 'RESOLVED'
    }
  };
}

export async function listAutoDebitAlerts(req: Request) {
  const auth = authOf(req), filters = alertListSchema.parse(req.query ?? {});
  const scopeUser = assignedPortfolioOnly(req) ? auth.userId : null;
  return repository.withTenant(auth.tenantId, async client => {
    const scope = `al.tenant_id = $1 AND ($2::uuid IS NULL OR l.assigned_to = $2)`;
    const where = `WHERE ${scope} AND ${VIEW_FILTER[filters.view]} AND ($3::text IS NULL OR al.priority = $3)
      AND ($4::uuid IS NULL OR al.loan_id = $4)`;
    const values = [auth.tenantId, scopeUser, filters.priority ?? null, filters.loanId ?? null];
    const rows = (await client.query(`SELECT ${alertColumns} ${alertJoins} ${where}
        ORDER BY CASE al.status WHEN 'OPEN' THEN 0 WHEN 'ACKNOWLEDGED' THEN 1 ELSE 2 END,
          CASE al.priority WHEN 'CRITICAL' THEN 0 WHEN 'HIGH' THEN 1 ELSE 2 END, al.last_raised_at DESC, al.id
        LIMIT $5 OFFSET $6`, [...values, filters.pageSize, (filters.page - 1) * filters.pageSize])).rows;
    const total = (await client.query<{ total: number }>(`SELECT count(*)::int AS total ${alertJoins} ${where}`, values)).rows[0]!.total;
    // Contadores con el mismo alcance (empresa, sucursal, cartera) que la lista.
    const summary = (await client.query(`SELECT
        count(*) FILTER (WHERE al.status <> 'RESOLVED')::int AS pending,
        count(*) FILTER (WHERE al.status <> 'RESOLVED' AND al.priority = 'CRITICAL')::int AS critical,
        count(*) FILTER (WHERE al.status <> 'RESOLVED' AND al.alert_kind = 'FAILED_DEFINITIVE')::int AS failed,
        count(*) FILTER (WHERE al.status <> 'RESOLVED' AND al.alert_kind = 'RETRIES_EXHAUSTED')::int AS exhausted,
        count(*) FILTER (WHERE al.status <> 'RESOLVED' AND (al.alert_kind = 'TECHNICAL_REPEATED' OR al.category = 'TECHNICAL'))::int AS technical,
        count(*) FILTER (WHERE al.status <> 'RESOLVED' AND al.alert_kind = 'OVERDUE_UNPROCESSED')::int AS overdue,
        count(*) FILTER (WHERE al.status = 'RESOLVED' AND al.resolution = 'ATTENDED')::int AS attended
      ${alertJoins} WHERE ${scope}`, [auth.tenantId, scopeUser])).rows[0];
    return { items: rows.map(row => present(row, auth)), total, page: filters.page, pageSize: filters.pageSize, summary };
  });
}

async function alertById(client: PoolClient, auth: ReturnType<typeof authOf>, id: string, scopeUser: string | null) {
  const row = (await client.query(`SELECT ${alertColumns} ${alertJoins}
      WHERE al.tenant_id = $1 AND al.id = $2 AND ($3::uuid IS NULL OR l.assigned_to = $3)`, [auth.tenantId, id, scopeUser])).rows[0];
  if (!row) fail(404, 'ACCOUNT_AUTODEBIT_ALERT_NOT_FOUND', 'Alerta no encontrada.');
  return row as Record<string, unknown> & { accountId: string; executionId: string; version: number; status: string };
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function alertIdOf(req: Request) {
  const id = String(req.params.alertId ?? '');
  if (!uuidPattern.test(id)) fail(404, 'ACCOUNT_AUTODEBIT_ALERT_NOT_FOUND', 'Alerta no encontrada.');
  return id;
}

/** Detalle con su historia (eventos de la alerta) y los intentos de la ejecución. */
export async function autoDebitAlertDetail(req: Request) {
  const auth = authOf(req), id = alertIdOf(req);
  const scopeUser = assignedPortfolioOnly(req) ? auth.userId : null;
  return repository.withTenant(auth.tenantId, async client => {
    const row = await alertById(client, auth, id, scopeUser);
    const history = (await client.query(`SELECT e.alert_version AS version, e.event, e.from_status AS "fromStatus",
        e.to_status AS "toStatus", u.name AS "actorName", e.note, e.recorded_at AS "recordedAt"
        FROM customer_account_autodebit_alert_events e LEFT JOIN users u ON u.id = e.actor_id
       WHERE e.tenant_id = $1 AND e.alert_id = $2 ORDER BY e.alert_version`, [auth.tenantId, id])).rows;
    const attemptHistory = (await client.query(`SELECT t.attempt_no AS "attemptNo", t.outcome, t.amount_due::text AS "amountDue",
        t.available::text AS available, t.detail, t.attempted_at AS "attemptedAt"
        FROM customer_account_autodebit_attempts t WHERE t.tenant_id = $1 AND t.execution_id = $2 ORDER BY t.attempt_no`,
    [auth.tenantId, row.executionId])).rows;
    return { ...present(row, auth), history, attemptHistory };
  });
}

/**
 * Reconocer (visto, en revisión) o marcar atendida. Solo cambia la alerta, con
 * concurrencia optimista por versión; sin excepción OWNER, quien tiene un
 * conflicto con el titular no decide. No reintenta ni cobra nada.
 */
export async function decideAutoDebitAlert(req: Request, action: 'acknowledge' | 'resolve') {
  const auth = authOf(req), id = alertIdOf(req);
  const data = action === 'resolve' ? alertResolveSchema.parse(req.body) : alertAcknowledgeSchema.parse(req.body);
  const scopeUser = assignedPortfolioOnly(req) ? auth.userId : null;
  const current = await repository.withTenant(auth.tenantId, client => alertById(client, auth, id, scopeUser));
  await assertDecisionAllowed(req, current.accountId, action === 'resolve' ? 'AUTODEBIT_ALERT_RESOLVE' : 'AUTODEBIT_ALERT_ACKNOWLEDGE');
  return repository.withTenant(auth.tenantId, async client => {
    const locked = await alertById(client, auth, id, scopeUser);
    if (locked.version !== data.version) {
      fail(409, 'ACCOUNT_AUTODEBIT_ALERT_VERSION_CONFLICT', 'La alerta cambió mientras la revisabas: vuelve a cargarla.');
    }
    if (action === 'acknowledge' && locked.status !== 'OPEN') {
      fail(409, 'ACCOUNT_AUTODEBIT_ALERT_TRANSITION_INVALID', 'La alerta ya fue reconocida o atendida.');
    }
    if (action === 'resolve' && locked.status === 'RESOLVED') {
      fail(409, 'ACCOUNT_AUTODEBIT_ALERT_TRANSITION_INVALID', 'La alerta ya está cerrada.');
    }
    const updated = await client.query(`UPDATE customer_account_autodebit_alerts SET last_event = $3, last_actor_id = $4,
        last_note = $5, version = version + 1 WHERE tenant_id = $1 AND id = $2 AND version = $6`,
    [auth.tenantId, id, action === 'resolve' ? 'RESOLVED' : 'ACKNOWLEDGED', auth.userId, data.note, data.version]);
    if (!updated.rowCount) fail(409, 'ACCOUNT_AUTODEBIT_ALERT_VERSION_CONFLICT', 'La alerta cambió mientras la revisabas: vuelve a cargarla.');
    await audit(client, auth.tenantId, auth.userId,
      action === 'resolve' ? 'ACCOUNT_AUTODEBIT_ALERT_RESOLVED' : 'ACCOUNT_AUTODEBIT_ALERT_ACKNOWLEDGED',
      'customer-account', locked.accountId, { alertId: id, executionId: locked.executionId, kind: locked.kind, note: data.note,
        // Resultado confirmado al cerrar: si la cuota quedó cobrada (por el débito o por otro medio).
        obligationState: await obligationStateOf(client, auth.tenantId, locked.executionId) });
    return present(await alertById(client, auth, id, scopeUser), auth);
  });
}
