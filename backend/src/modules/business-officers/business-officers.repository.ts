import type { PoolClient } from 'pg';
import { repository } from '../../core/database/repository.js';
import {
  OPEN_LOAN_STATUSES,
  statusListSql
} from '../../shared/loan-status.js';

/**
 * Acceso a datos de la función operativa "Oficial de negocios".
 *
 * Aquí no se decide nada: se consulta y se escribe. La regla de quién puede
 * recibir cartera vive en una sola definición, la función SQL
 * `business_officer_is_eligible_070`, que mira el perfil operativo y las
 * sucursales autorizadas y **nunca** los roles ni los permisos.
 */

export const businessOfficersRepository = repository;

/** Préstamos que siguen su curso. Los liquidados conservan su historia. */
export { OPEN_LOAN_STATUSES };

const OPEN_LOAN_STATUS_SQL = `(${statusListSql(OPEN_LOAN_STATUSES)})`;

export type OfficerWorkload = {
  clients: number;
  activeLoans: number;
  openPromises: number;
  pendingFollowUps: number;
};

export async function isEligible(
  client: PoolClient,
  tenantId: string,
  userId: string,
  branchId: string | null
): Promise<boolean> {
  const result = await client.query<{ eligible: boolean }>(
    'SELECT business_officer_is_eligible_070($1, $2, $3) AS eligible',
    [tenantId, userId, branchId]
  );
  return result.rows[0]?.eligible === true;
}

/**
 * Oficiales que pueden recibir cartera.
 *
 * Con `branchId` devuelve solo los autorizados para esa sucursal; sin él,
 * todos los que tengan el perfil vigente.
 */
export async function eligibleOfficers(
  client: PoolClient,
  tenantId: string,
  branchId: string | null
) {
  const result = await client.query(
    `SELECT account.id, account.name, account.email, account.username,
            assignment.effective_from::text AS "effectiveFrom",
            assignment.effective_until::text AS "effectiveUntil",
            COALESCE((
              SELECT json_agg(json_build_object(
                       'branchId', branch.id,
                       'branchName', branch.name,
                       'isPrimary', link.is_primary
                     ) ORDER BY link.is_primary DESC, branch.name)
              FROM user_branch_assignments AS link
              JOIN branches AS branch
                ON branch.tenant_id = link.tenant_id AND branch.id = link.branch_id
              WHERE link.tenant_id = assignment.tenant_id
                AND link.user_id = assignment.officer_user_id
                AND link.revoked_at IS NULL
            ), '[]'::json) AS branches
       FROM business_officer_assignments AS assignment
       JOIN users AS account ON account.id = assignment.officer_user_id
      WHERE assignment.tenant_id = $1
        AND assignment.status = 'ACTIVE'
        AND business_officer_is_eligible_070($1, assignment.officer_user_id, $2)
      ORDER BY account.name`,
    [tenantId, branchId]
  );
  return result.rows;
}

export async function activeAssignment(
  client: PoolClient,
  tenantId: string,
  userId: string,
  lock = false
) {
  const result = await client.query(
    `SELECT assignment.id, assignment.officer_user_id AS "officerUserId",
            assignment.status, assignment.reason,
            assignment.effective_from::text AS "effectiveFrom",
            assignment.effective_until::text AS "effectiveUntil",
            assignment.assigned_by AS "assignedByUserId",
            assignment.assigned_at AS "assignedAt"
       FROM business_officer_assignments AS assignment
      WHERE assignment.tenant_id = $1
        AND assignment.officer_user_id = $2
        AND assignment.status = 'ACTIVE'
      ${lock ? 'FOR UPDATE' : ''}`,
    [tenantId, userId]
  );
  return result.rows[0] ?? null;
}

export async function assignmentHistory(
  client: PoolClient,
  tenantId: string,
  userId: string
) {
  const result = await client.query(
    `SELECT assignment.id, assignment.status, assignment.reason,
            assignment.effective_from::text AS "effectiveFrom",
            assignment.effective_until::text AS "effectiveUntil",
            assignment.assigned_at AS "assignedAt",
            assigner.name AS "assignedBy",
            assignment.disabled_at AS "disabledAt",
            disabler.name AS "disabledBy",
            assignment.disabled_reason AS "disabledReason"
       FROM business_officer_assignments AS assignment
       JOIN users AS assigner ON assigner.id = assignment.assigned_by
       LEFT JOIN users AS disabler ON disabler.id = assignment.disabled_by
      WHERE assignment.tenant_id = $1 AND assignment.officer_user_id = $2
      ORDER BY assignment.assigned_at DESC`,
    [tenantId, userId]
  );
  return result.rows;
}

/**
 * Carga viva del oficial.
 *
 * Cuenta únicamente lo que sigue abierto: los préstamos liquidados,
 * rechazados o anulados y los clientes archivados pertenecen al historial y
 * no bloquean nada.
 */
export async function workload(
  client: PoolClient,
  tenantId: string,
  userId: string,
  branchIds: string[] | null = null
): Promise<OfficerWorkload> {
  const result = await client.query<{
    clients: number;
    activeLoans: number;
    openPromises: number;
    pendingFollowUps: number;
  }>(
    `SELECT
       (SELECT COUNT(*)::int FROM clients
         WHERE tenant_id = $1 AND assigned_to = $2
           AND is_archived = false
           AND ($3::uuid[] IS NULL OR servicing_branch_id = ANY($3))
       ) AS "clients",
       (SELECT COUNT(*)::int FROM loans
         WHERE tenant_id = $1 AND assigned_to = $2
           AND status::text IN ${OPEN_LOAN_STATUS_SQL}
           AND ($3::uuid[] IS NULL OR servicing_branch_id = ANY($3))
       ) AS "activeLoans",
       (SELECT COUNT(*)::int FROM payment_promises AS promise
          JOIN loans AS loan
            ON loan.tenant_id = promise.tenant_id AND loan.id = promise.loan_id
         WHERE promise.tenant_id = $1 AND loan.assigned_to = $2
           AND promise.status = 'OPEN'
           AND ($3::uuid[] IS NULL OR loan.servicing_branch_id = ANY($3))
       ) AS "openPromises",
       (SELECT COUNT(*)::int FROM collection_actions AS action
          JOIN loans AS loan
            ON loan.tenant_id = action.tenant_id AND loan.id = action.loan_id
         WHERE action.tenant_id = $1 AND loan.assigned_to = $2
           AND action.next_follow_up_date IS NOT NULL
           AND action.next_follow_up_date >= CURRENT_DATE
           AND ($3::uuid[] IS NULL OR loan.servicing_branch_id = ANY($3))
       ) AS "pendingFollowUps"`,
    [tenantId, userId, branchIds]
  );
  const row = result.rows[0];
  return {
    clients: row?.clients ?? 0,
    activeLoans: row?.activeLoans ?? 0,
    openPromises: row?.openPromises ?? 0,
    pendingFollowUps: row?.pendingFollowUps ?? 0
  };
}

/** Sucursales donde el oficial puede recibir cartera. */
export async function authorizedBranches(
  client: PoolClient,
  tenantId: string,
  userId: string
) {
  const result = await client.query(
    `SELECT branch.id AS "branchId", branch.name AS "branchName",
            link.is_primary AS "isPrimary"
       FROM user_branch_assignments AS link
       JOIN branches AS branch
         ON branch.tenant_id = link.tenant_id AND branch.id = link.branch_id
      WHERE link.tenant_id = $1 AND link.user_id = $2 AND link.revoked_at IS NULL
      ORDER BY link.is_primary DESC, branch.name`,
    [tenantId, userId]
  );
  return result.rows;
}

/** Sucursales que la cartera del oficial toca hoy. */
export async function portfolioBranches(
  client: PoolClient,
  tenantId: string,
  userId: string
) {
  const result = await client.query(
    `SELECT branch.id AS "branchId", branch.name AS "branchName",
            SUM(scope.clients)::int AS "clients",
            SUM(scope.loans)::int AS "activeLoans"
       FROM (
         SELECT servicing_branch_id AS branch_id, 1 AS clients, 0 AS loans
           FROM clients
          WHERE tenant_id = $1 AND assigned_to = $2 AND is_archived = false
         UNION ALL
         SELECT servicing_branch_id, 0, 1
           FROM loans
          WHERE tenant_id = $1 AND assigned_to = $2
            AND status::text IN ${OPEN_LOAN_STATUS_SQL}
       ) AS scope
       JOIN branches AS branch
         ON branch.tenant_id = $1 AND branch.id = scope.branch_id
      GROUP BY branch.id, branch.name
      ORDER BY branch.name`,
    [tenantId, userId]
  );
  return result.rows;
}

export async function insertAssignment(
  client: PoolClient,
  input: {
    tenantId: string;
    officerUserId: string;
    reason: string;
    effectiveFrom: string | null;
    effectiveUntil: string | null;
    assignedBy: string;
  }
) {
  const result = await client.query(
    `INSERT INTO business_officer_assignments (
       tenant_id, officer_user_id, status, reason,
       effective_from, effective_until, assigned_by
     ) VALUES ($1, $2, 'ACTIVE', $3, COALESCE($4::date, CURRENT_DATE), $5, $6)
     RETURNING id, status, reason,
               effective_from::text AS "effectiveFrom",
               effective_until::text AS "effectiveUntil",
               assigned_at AS "assignedAt"`,
    [
      input.tenantId,
      input.officerUserId,
      input.reason,
      input.effectiveFrom,
      input.effectiveUntil,
      input.assignedBy
    ]
  );
  return result.rows[0];
}

export async function disableAssignment(
  client: PoolClient,
  input: {
    tenantId: string;
    assignmentId: string;
    disabledBy: string;
    reason: string;
  }
) {
  const result = await client.query(
    `UPDATE business_officer_assignments
        SET status = 'INACTIVE',
            disabled_by = $3,
            disabled_at = CURRENT_TIMESTAMP,
            disabled_reason = $4
      WHERE tenant_id = $1 AND id = $2 AND status = 'ACTIVE'
      RETURNING id, status, disabled_at AS "disabledAt"`,
    [input.tenantId, input.assignmentId, input.disabledBy, input.reason]
  );
  return result.rows[0] ?? null;
}

/**
 * Cierra el tramo vigente del historial y abre uno nuevo.
 *
 * Nunca sobrescribe: el tramo anterior queda con su fecha de fin, su motivo
 * y quién lo cambió. `created_by` del cliente o del préstamo no se toca aquí
 * ni en ningún otro sitio: el autor original es un dato histórico.
 */
export async function recordOfficerChange(
  client: PoolClient,
  input: {
    tenantId: string;
    entityKind: 'CLIENT' | 'LOAN';
    clientId: string;
    loanId: string | null;
    branchId: string;
    previousOfficerUserId: string | null;
    officerUserId: string | null;
    transferId: string | null;
    reason: string;
    changedBy: string;
    operationalDate: string;
  }
) {
  await client.query(
    `UPDATE portfolio_officer_history
        SET status = 'ENDED',
            ends_on = GREATEST(starts_on, $4::date),
            ended_at = CURRENT_TIMESTAMP,
            ended_by = $5
      WHERE tenant_id = $1
        AND status = 'ACTIVE'
        AND entity_kind = $2
        AND ($2 = 'CLIENT' AND client_id = $3 AND loan_id IS NULL
             OR $2 = 'LOAN' AND loan_id = $6)`,
    [
      input.tenantId,
      input.entityKind,
      input.clientId,
      input.operationalDate,
      input.changedBy,
      input.loanId
    ]
  );
  if (!input.officerUserId) return null;
  const result = await client.query(
    `INSERT INTO portfolio_officer_history (
       tenant_id, entity_kind, client_id, loan_id, branch_id,
       previous_officer_user_id, officer_user_id, transfer_id,
       starts_on, status, reason, changed_by
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::date, 'ACTIVE', $10, $11)
     RETURNING id`,
    [
      input.tenantId,
      input.entityKind,
      input.clientId,
      input.loanId,
      input.branchId,
      input.previousOfficerUserId,
      input.officerUserId,
      input.transferId,
      input.operationalDate,
      input.reason,
      input.changedBy
    ]
  );
  return result.rows[0]?.id ?? null;
}

/**
 * El mismo cambio de oficial para muchos clientes o préstamos, en dos
 * sentencias. El traspaso de una cartera entera hacía dos idas a la base por
 * cada cliente y por cada préstamo dentro de una transacción que ya tenía
 * las filas bloqueadas: con 3.000 préstamos eran 12.000 sentencias con la
 * cartera parada. Mismas filas de historial que `recordOfficerChange`.
 */
export async function recordOfficerChanges(
  client: PoolClient,
  input: {
    tenantId: string;
    entityKind: 'CLIENT' | 'LOAN';
    entities: ReadonlyArray<{ clientId: string; loanId: string | null; branchId: string }>;
    previousOfficerUserId: string | null;
    officerUserId: string | null;
    transferId: string | null;
    reason: string;
    changedBy: string;
    operationalDate: string;
  }
): Promise<void> {
  if (!input.entities.length) return;
  const clientIds = input.entities.map((entity) => entity.clientId);
  const loanIds = input.entities.map((entity) => entity.loanId);
  const branchIds = input.entities.map((entity) => entity.branchId);
  await client.query(
    `UPDATE portfolio_officer_history
        SET status = 'ENDED',
            ends_on = GREATEST(starts_on, $4::date),
            ended_at = CURRENT_TIMESTAMP,
            ended_by = $5
      WHERE tenant_id = $1
        AND status = 'ACTIVE'
        AND entity_kind = $2
        AND ($2 = 'CLIENT' AND client_id = ANY($3::uuid[]) AND loan_id IS NULL
             OR $2 = 'LOAN' AND loan_id = ANY($6::uuid[]))`,
    [input.tenantId, input.entityKind, clientIds, input.operationalDate, input.changedBy, loanIds.filter(Boolean)]
  );
  if (!input.officerUserId) return;
  await client.query(
    `INSERT INTO portfolio_officer_history (
       tenant_id, entity_kind, client_id, loan_id, branch_id,
       previous_officer_user_id, officer_user_id, transfer_id,
       starts_on, status, reason, changed_by
     )
     SELECT $1, $2, entity.client_id, entity.loan_id, entity.branch_id,
            $6, $7, $8, $9::date, 'ACTIVE', $10, $11
       FROM unnest($3::uuid[], $4::uuid[], $5::uuid[]) AS entity(client_id, loan_id, branch_id)`,
    [
      input.tenantId, input.entityKind, clientIds, loanIds, branchIds,
      input.previousOfficerUserId, input.officerUserId, input.transferId,
      input.operationalDate, input.reason, input.changedBy
    ]
  );
}

export async function historyFor(
  client: PoolClient,
  tenantId: string,
  entityKind: 'CLIENT' | 'LOAN',
  entityId: string
) {
  const result = await client.query(
    `SELECT history.id, history.entity_kind AS "entityKind",
            history.client_id AS "clientId", history.loan_id AS "loanId",
            history.branch_id AS "branchId", branch.name AS "branchName",
            history.previous_officer_user_id AS "previousOfficerUserId",
            previous_officer.name AS "previousOfficerName",
            history.officer_user_id AS "officerUserId",
            officer.name AS "officerName",
            history.transfer_id AS "transferId",
            history.starts_on::text AS "startsOn",
            history.ends_on::text AS "endsOn",
            history.status, history.reason,
            history.changed_by AS "changedByUserId",
            author.name AS "changedBy",
            history.changed_at AS "changedAt"
       FROM portfolio_officer_history AS history
       JOIN branches AS branch
         ON branch.tenant_id = history.tenant_id AND branch.id = history.branch_id
       JOIN users AS author ON author.id = history.changed_by
       LEFT JOIN users AS officer ON officer.id = history.officer_user_id
       LEFT JOIN users AS previous_officer
         ON previous_officer.id = history.previous_officer_user_id
      WHERE history.tenant_id = $1
        AND history.entity_kind = $2
        AND ($2 = 'CLIENT' AND history.client_id = $3
             OR $2 = 'LOAN' AND history.loan_id = $3)
      ORDER BY history.starts_on DESC, history.changed_at DESC`,
    [tenantId, entityKind, entityId]
  );
  return result.rows;
}

export async function transferByIdempotencyKey(
  client: PoolClient,
  tenantId: string,
  idempotencyKey: string
) {
  const result = await client.query(
    `SELECT id, source_officer_user_id AS "sourceOfficerUserId",
            target_officer_user_id AS "targetOfficerUserId",
            scope, branch_ids AS "branchIds", reason,
            authorized_by AS "authorizedByUserId",
            operational_date::text AS "operationalDate",
            clients_transferred AS "clientsTransferred",
            loans_transferred AS "loansTransferred",
            promises_transferred AS "promisesTransferred",
            actions_transferred AS "actionsTransferred",
            status, result, created_at AS "createdAt"
       FROM portfolio_transfers
      WHERE tenant_id = $1 AND idempotency_key = $2`,
    [tenantId, idempotencyKey]
  );
  return result.rows[0] ?? null;
}

export async function insertTransfer(
  client: PoolClient,
  input: {
    tenantId: string;
    idempotencyKey: string;
    sourceOfficerUserId: string;
    targetOfficerUserId: string;
    scope: 'ALL' | 'BRANCH' | 'SELECTION';
    branchIds: string[];
    reason: string;
    authorizedBy: string;
    operationalDate: string;
  }
) {
  const result = await client.query(
    `INSERT INTO portfolio_transfers (
       tenant_id, idempotency_key, source_officer_user_id,
       target_officer_user_id, scope, branch_ids, reason,
       authorized_by, operational_date
     ) VALUES ($1, $2, $3, $4, $5, $6::uuid[], $7, $8, $9::date)
     RETURNING id`,
    [
      input.tenantId,
      input.idempotencyKey,
      input.sourceOfficerUserId,
      input.targetOfficerUserId,
      input.scope,
      input.branchIds,
      input.reason,
      input.authorizedBy,
      input.operationalDate
    ]
  );
  return result.rows[0].id as string;
}

export async function completeTransfer(
  client: PoolClient,
  input: {
    tenantId: string;
    transferId: string;
    clients: number;
    loans: number;
    promises: number;
    actions: number;
    result: Record<string, unknown>;
  }
) {
  const result = await client.query(
    `UPDATE portfolio_transfers
        SET clients_transferred = $3,
            loans_transferred = $4,
            promises_transferred = $5,
            actions_transferred = $6,
            result = $7::jsonb,
            status = 'COMPLETED'
      WHERE tenant_id = $1 AND id = $2
      RETURNING id, scope, branch_ids AS "branchIds", reason,
                operational_date::text AS "operationalDate",
                clients_transferred AS "clientsTransferred",
                loans_transferred AS "loansTransferred",
                promises_transferred AS "promisesTransferred",
                actions_transferred AS "actionsTransferred",
                status, result, created_at AS "createdAt"`,
    [
      input.tenantId,
      input.transferId,
      input.clients,
      input.loans,
      input.promises,
      input.actions,
      JSON.stringify(input.result)
    ]
  );
  return result.rows[0];
}

/**
 * Expedientes que se moverían. Se bloquean con `FOR UPDATE` para que dos
 * transferencias simultáneas no se pisen: la segunda espera y ve el estado
 * ya cambiado.
 */
export async function lockClientsToTransfer(
  client: PoolClient,
  input: {
    tenantId: string;
    sourceUserId: string;
    branchIds: string[] | null;
    clientIds: string[] | null;
  }
) {
  const result = await client.query(
    `SELECT id, servicing_branch_id AS "branchId"
       FROM clients
      WHERE tenant_id = $1
        AND assigned_to = $2
        AND is_archived = false
        AND ($3::uuid[] IS NULL OR servicing_branch_id = ANY($3))
        AND ($4::uuid[] IS NULL OR id = ANY($4))
      ORDER BY id
      FOR UPDATE`,
    [input.tenantId, input.sourceUserId, input.branchIds, input.clientIds]
  );
  return result.rows as { id: string; branchId: string }[];
}

export async function lockLoansToTransfer(
  client: PoolClient,
  input: {
    tenantId: string;
    sourceUserId: string;
    branchIds: string[] | null;
    clientIds: string[] | null;
    loanIds: string[] | null;
  }
) {
  const result = await client.query(
    `SELECT id, client_id AS "clientId", servicing_branch_id AS "branchId"
       FROM loans
      WHERE tenant_id = $1
        AND assigned_to = $2
        AND status::text IN ${OPEN_LOAN_STATUS_SQL}
        AND ($3::uuid[] IS NULL OR servicing_branch_id = ANY($3))
        AND ($4::uuid[] IS NULL OR client_id = ANY($4))
        AND ($5::uuid[] IS NULL OR id = ANY($5))
      ORDER BY id
      FOR UPDATE`,
    [
      input.tenantId,
      input.sourceUserId,
      input.branchIds,
      input.clientIds,
      input.loanIds
    ]
  );
  return result.rows as { id: string; clientId: string; branchId: string }[];
}

export async function reassignClients(
  client: PoolClient,
  tenantId: string,
  clientIds: string[],
  targetUserId: string
): Promise<number> {
  if (!clientIds.length) return 0;
  const result = await client.query(
    `UPDATE clients SET assigned_to = $3
      WHERE tenant_id = $1 AND id = ANY($2::uuid[])`,
    [tenantId, clientIds, targetUserId]
  );
  return result.rowCount ?? 0;
}

export async function reassignLoans(
  client: PoolClient,
  tenantId: string,
  loanIds: string[],
  targetUserId: string
): Promise<number> {
  if (!loanIds.length) return 0;
  const result = await client.query(
    `UPDATE loans SET assigned_to = $3
      WHERE tenant_id = $1 AND id = ANY($2::uuid[])`,
    [tenantId, loanIds, targetUserId]
  );
  return result.rowCount ?? 0;
}

/**
 * Promesas y gestiones abiertas de esos préstamos.
 *
 * Solo se cuentan: siguen al préstamo. Su autor (`recorded_by`) es un dato
 * histórico y no se reescribe nunca.
 */
export async function openWorkForLoans(
  client: PoolClient,
  tenantId: string,
  loanIds: string[]
): Promise<{ promises: number; actions: number }> {
  if (!loanIds.length) return { promises: 0, actions: 0 };
  const result = await client.query<{ promises: number; actions: number }>(
    `SELECT
       (SELECT COUNT(*)::int FROM payment_promises
         WHERE tenant_id = $1 AND loan_id = ANY($2::uuid[]) AND status = 'OPEN'
       ) AS promises,
       (SELECT COUNT(*)::int FROM collection_actions
         WHERE tenant_id = $1 AND loan_id = ANY($2::uuid[])
           AND next_follow_up_date IS NOT NULL
           AND next_follow_up_date >= CURRENT_DATE
       ) AS actions`,
    [tenantId, loanIds]
  );
  return {
    promises: result.rows[0]?.promises ?? 0,
    actions: result.rows[0]?.actions ?? 0
  };
}

export async function transfersFor(
  client: PoolClient,
  tenantId: string,
  officerUserId: string | null
) {
  const result = await client.query(
    `SELECT transfer.id, transfer.scope,
            transfer.source_officer_user_id AS "sourceOfficerUserId",
            source_officer.name AS "sourceOfficerName",
            transfer.target_officer_user_id AS "targetOfficerUserId",
            target_officer.name AS "targetOfficerName",
            transfer.branch_ids AS "branchIds", transfer.reason,
            transfer.authorized_by AS "authorizedByUserId",
            author.name AS "authorizedBy",
            transfer.operational_date::text AS "operationalDate",
            transfer.clients_transferred AS "clientsTransferred",
            transfer.loans_transferred AS "loansTransferred",
            transfer.promises_transferred AS "promisesTransferred",
            transfer.actions_transferred AS "actionsTransferred",
            transfer.status, transfer.created_at AS "createdAt"
       FROM portfolio_transfers AS transfer
       JOIN users AS source_officer ON source_officer.id = transfer.source_officer_user_id
       JOIN users AS target_officer ON target_officer.id = transfer.target_officer_user_id
       JOIN users AS author ON author.id = transfer.authorized_by
      WHERE transfer.tenant_id = $1
        AND ($2::uuid IS NULL
             OR transfer.source_officer_user_id = $2
             OR transfer.target_officer_user_id = $2)
      ORDER BY transfer.created_at DESC
      LIMIT 100`,
    [tenantId, officerUserId]
  );
  return result.rows;
}

export async function tenantTimeZone(
  client: PoolClient,
  tenantId: string
): Promise<string> {
  const result = await client.query<{ timezone: string }>(
    'SELECT timezone FROM organizations WHERE id = $1',
    [tenantId]
  );
  return result.rows[0]?.timezone ?? 'America/Santo_Domingo';
}

export async function memberSummary(
  client: PoolClient,
  tenantId: string,
  userId: string
) {
  const result = await client.query(
    `SELECT member.id AS "membershipId", account.id AS "userId",
            account.name, account.email, account.username,
            (account.is_active AND member.is_active) AS "isActive",
            member.operational_type AS "operationalType"
       FROM memberships AS member
       JOIN users AS account ON account.id = member.user_id
      WHERE member.tenant_id = $1 AND member.user_id = $2`,
    [tenantId, userId]
  );
  return result.rows[0] ?? null;
}

export async function pendingBackfillReview(
  client: PoolClient,
  tenantId: string
) {
  const result = await client.query(
    `SELECT review.id, review.user_id AS "userId", account.name,
            review.signal, review.role_codes AS "roleCodes",
            review.resolution, review.created_at AS "createdAt"
       FROM business_officer_backfill_review AS review
       JOIN users AS account ON account.id = review.user_id
      WHERE review.tenant_id = $1 AND review.resolution = 'PENDING'
      ORDER BY account.name`,
    [tenantId]
  );
  return result.rows;
}

export async function resolveBackfillReview(
  client: PoolClient,
  input: {
    tenantId: string;
    userId: string;
    resolution: 'APPROVED' | 'DISMISSED';
    resolvedBy: string;
    notes: string | null;
  }
) {
  await client.query(
    `UPDATE business_officer_backfill_review
        SET resolution = $3, resolved_by = $4,
            resolved_at = CURRENT_TIMESTAMP, notes = $5
      WHERE tenant_id = $1 AND user_id = $2 AND resolution = 'PENDING'`,
    [
      input.tenantId,
      input.userId,
      input.resolution,
      input.resolvedBy,
      input.notes
    ]
  );
}
