import type { PoolClient } from 'pg';
import { loanReviewRestrictionSql } from '../loans/loan-review-restriction.sql.js';

export type ApprovalKind =
  | 'CLIENT'
  | 'LOAN'
  | 'WORKOUT'
  | 'CASH_EXCEPTION'
  | 'PAYROLL';

export type ApprovalScope = {
  tenantId: string;
  branchId: string | null;
  allowedBranchIds: string[];
  userId: string;
  assignedOnly: boolean;
  fetchLimit: number;
};

export type ApprovalItem = Record<string, unknown> & {
  id: string;
  kind: ApprovalKind;
  requestedAt: string;
  total: number;
  /**
   * La pidió quien consulta. Solo clientes, préstamos y workouts: en ellos
   * quien crea no revisa (salvo el propietario). Las excepciones de Caja ya
   * excluyen las propias en la consulta.
   */
  ownRequest?: boolean;
  /** Préstamos: por qué quien consulta no los aprobaría (creador aparte). */
  reviewRestriction?: string | null;
};

/**
 * Quien creó la solicitud no la revisa, salvo el propietario: la misma regla
 * que aplican `canReviewClient`, la revisión de préstamos
 * (`LOAN_SELF_REVIEW_FORBIDDEN`) y la de workouts (`SELF_REVIEW`). Aquí solo
 * decide qué acciones se ofrecen; los endpoints de revisión siguen rechazando
 * el intento directo.
 */
export function selfReviewBlocked(item: ApprovalItem, isOwner: boolean): boolean {
  return item.ownRequest === true && !isOwner;
}

const params = (scope: ApprovalScope) => [
  scope.tenantId,
  scope.branchId,
  scope.allowedBranchIds,
  scope.userId,
  scope.assignedOnly,
  scope.fetchLimit
];

const branchScope = (column: string) => `
  AND ($2::uuid IS NULL OR ${column} = $2::uuid)
  AND (
    cardinality($3::uuid[]) = 0
    OR ${column} = ANY($3::uuid[])
  )`;

export async function pendingClients(
  client: PoolClient,
  scope: ApprovalScope
): Promise<ApprovalItem[]> {
  const result = await client.query(`
    SELECT customer.id, 'CLIENT' AS kind,
           customer.approval_status::text AS status,
           btrim(customer.first_name || ' ' || customer.last_name) AS title,
           customer.document_number AS subtitle,
           customer.id AS "clientId",
           btrim(customer.first_name || ' ' || customer.last_name) AS "clientName",
           NULL::uuid AS "loanId", NULL::text AS "loanNumber",
           NULL::float AS amount, NULL::text AS currency,
           NULL::text AS "productName",
           customer.created_at AS "requestedAt",
           creator.name AS "requestedByName",
           customer.review_notes AS comments,
           customer.servicing_branch_id AS "branchId",
           COALESCE(branch.name, 'Sin sucursal') AS "branchName",
           jsonb_build_object(
             'documentType', customer.document_type,
             'documentNumber', customer.document_number,
             'phone', customer.phone,
             'email', customer.email
           ) AS "riskData",
           ARRAY['APPROVE','REJECT','RETURN']::text[] AS "allowedActions",
           customer.created_by = $4::uuid AS "ownRequest",
           '/clientes/' || customer.id AS route,
           COUNT(*) OVER()::int AS total
      FROM clients customer
      JOIN users creator ON creator.id = customer.created_by
      LEFT JOIN branches branch
        ON branch.tenant_id = customer.tenant_id
       AND branch.id = customer.servicing_branch_id
     WHERE customer.tenant_id = $1
       AND customer.approval_status = 'PENDING_APPROVAL'
       AND customer.is_archived = false
       ${branchScope('customer.servicing_branch_id')}
       AND ($5::boolean = false OR customer.assigned_to = $4::uuid)
     ORDER BY customer.created_at
     LIMIT $6`, params(scope));
  return result.rows;
}

export async function pendingLoans(
  client: PoolClient,
  scope: ApprovalScope
): Promise<ApprovalItem[]> {
  const result = await client.query(`
    SELECT loan.id, 'LOAN' AS kind, loan.status::text AS status,
           loan.loan_number AS title,
           btrim(customer.first_name || ' ' || customer.last_name) AS subtitle,
           customer.id AS "clientId",
           btrim(customer.first_name || ' ' || customer.last_name) AS "clientName",
           loan.id AS "loanId", loan.loan_number AS "loanNumber",
           loan.principal::float AS amount, loan.currency,
           loan.product_snapshot->>'name' AS "productName",
           loan.created_at AS "requestedAt",
           creator.name AS "requestedByName",
           COALESCE(loan.status_reason, loan.approval_reason) AS comments,
           loan.servicing_branch_id AS "branchId",
           COALESCE(branch.name, 'Sin sucursal') AS "branchName",
           jsonb_build_object(
             'annualInterestRate', loan.annual_interest_rate::float,
             'installmentCount', loan.installment_count,
             'frequency', loan.frequency,
             'approvals', (
               SELECT COUNT(*)::int FROM loan_approval_decisions decision
                WHERE decision.tenant_id = loan.tenant_id
                  AND decision.loan_id = loan.id
                  AND decision.terms_revision = loan.terms_revision
                  AND decision.decision = 'APPROVE'
             ),
             'minimumApprovals', COALESCE(
               (loan.product_snapshot->'approvalRules'->>'minimumApprovals')::int,
               (loan.policy_snapshot->>'minimumLoanApprovals')::int,
               1
             ),
             'ownerApprovalRequired', COALESCE(
               (loan.policy_snapshot->>'requireOwnerApprovalAbove')::numeric <= loan.principal,
               false
             )
           ) AS "riskData",
           ARRAY['APPROVE','REJECT']::text[] AS "allowedActions",
           loan.created_by = $4::uuid AS "ownRequest",
           ${loanReviewRestrictionSql('loan', '$4', 'false')} AS "reviewRestriction",
           '/prestamos/' || loan.id AS route,
           COUNT(*) OVER()::int AS total
      FROM loans loan
      JOIN clients customer
        ON customer.tenant_id = loan.tenant_id AND customer.id = loan.client_id
      JOIN users creator ON creator.id = loan.created_by
      LEFT JOIN branches branch
        ON branch.tenant_id = loan.tenant_id
       AND branch.id = loan.servicing_branch_id
     WHERE loan.tenant_id = $1 AND loan.status = 'PENDING_APPROVAL'
       ${branchScope('loan.servicing_branch_id')}
       AND ($5::boolean = false OR loan.assigned_to = $4::uuid)
     ORDER BY loan.created_at
     LIMIT $6`, params(scope));
  return result.rows;
}

export async function pendingWorkouts(
  client: PoolClient,
  scope: ApprovalScope
): Promise<ApprovalItem[]> {
  const result = await client.query(`
    SELECT workout.id, 'WORKOUT' AS kind, workout.status,
           CASE workout.workout_type
             WHEN 'REFINANCING' THEN 'Refinanciamiento'
             ELSE 'Reestructuración'
           END AS title,
           loan.loan_number || ' · ' ||
             btrim(customer.first_name || ' ' || customer.last_name) AS subtitle,
           customer.id AS "clientId",
           btrim(customer.first_name || ' ' || customer.last_name) AS "clientName",
           loan.id AS "loanId", loan.loan_number AS "loanNumber",
           (workout.proposed_snapshot->>'principal')::float AS amount,
           loan.currency,
           workout.proposed_snapshot->'productSnapshot'->>'name' AS "productName",
           workout.requested_at AS "requestedAt",
           requester.name AS "requestedByName", workout.reason AS comments,
           loan.servicing_branch_id AS "branchId",
           COALESCE(branch.name, 'Sin sucursal') AS "branchName",
           jsonb_build_object(
             'workoutType', workout.workout_type,
             'previous', workout.previous_snapshot,
             'proposed', workout.proposed_snapshot,
             'signedDocumentId', workout.signed_document_id
           ) AS "riskData",
           CASE WHEN workout.status = 'PENDING_APPROVAL'
             THEN ARRAY['APPROVE','REJECT']::text[]
             ELSE ARRAY[]::text[] END AS "allowedActions",
           workout.requested_by = $4::uuid AS "ownRequest",
           '/prestamos/' || loan.id AS route,
           COUNT(*) OVER()::int AS total
      FROM loan_workouts workout
      JOIN loans loan
        ON loan.tenant_id = workout.tenant_id AND loan.id = workout.source_loan_id
      JOIN clients customer
        ON customer.tenant_id = loan.tenant_id AND customer.id = loan.client_id
      JOIN users requester ON requester.id = workout.requested_by
      LEFT JOIN branches branch
        ON branch.tenant_id = loan.tenant_id
       AND branch.id = loan.servicing_branch_id
     WHERE workout.tenant_id = $1
       AND workout.status IN ('PENDING_APPROVAL','APPROVED_PENDING_DOCUMENTS')
       ${branchScope('loan.servicing_branch_id')}
       AND ($5::boolean = false OR loan.assigned_to = $4::uuid)
     ORDER BY workout.requested_at
     LIMIT $6`, params(scope));
  return result.rows;
}

export async function pendingCashExceptions(
  client: PoolClient,
  scope: ApprovalScope
): Promise<ApprovalItem[]> {
  const result = await client.query(`
    SELECT exception.id, 'CASH_EXCEPTION' AS kind, exception.status,
           'Excepción de límite' AS title,
           exception.operation_type AS subtitle,
           NULL::uuid AS "clientId", NULL::text AS "clientName",
           NULL::uuid AS "loanId", NULL::text AS "loanNumber",
           exception.requested_amount::float AS amount, exception.currency,
           NULL::text AS "productName",
           exception.requested_at AS "requestedAt",
           requester.name AS "requestedByName",
           exception.request_reason AS comments,
           exception.branch_id AS "branchId", branch.name AS "branchName",
           jsonb_build_object(
             'operationType', exception.operation_type,
             'limitKind', exception.limit_kind,
             'limitAmount', exception.limit_amount::float,
             'requestedAmount', exception.requested_amount::float,
             'differenceAmount', exception.difference_amount::float,
             'subjectName', subject.name,
             'operationalDate', exception.operational_date::text,
             'requiresReauthentication', true
           ) AS "riskData",
           ARRAY['APPROVE','REJECT']::text[] AS "allowedActions",
           '/caja/excepciones/' || exception.id AS route,
           COUNT(*) OVER()::int AS total
      FROM cash_limit_exception_requests exception
      JOIN users requester ON requester.id = exception.requested_by
      JOIN users subject ON subject.id = exception.subject_user_id
      JOIN branches branch
        ON branch.tenant_id = exception.tenant_id AND branch.id = exception.branch_id
     WHERE exception.tenant_id = $1 AND exception.status = 'PENDING'
       ${branchScope('exception.branch_id')}
       AND ($5::boolean = false OR $5::boolean = true)
       AND exception.requested_by <> $4::uuid
       AND exception.subject_user_id <> $4::uuid
     ORDER BY exception.requested_at
     LIMIT $6`, params(scope));
  return result.rows;
}

export async function pendingPayroll(
  client: PoolClient,
  scope: ApprovalScope
): Promise<ApprovalItem[]> {
  const result = await client.query(`
    SELECT period.id, 'PAYROLL' AS kind, period.status,
           period.name AS title, period.code AS subtitle,
           NULL::uuid AS "clientId", NULL::text AS "clientName",
           NULL::uuid AS "loanId", NULL::text AS "loanNumber",
           period.total_net::float AS amount, period.currency,
           NULL::text AS "productName", period.created_at AS "requestedAt",
           creator.name AS "requestedByName", period.notes AS comments,
           period.branch_id AS "branchId",
           COALESCE(branch.name, 'Todas las sucursales') AS "branchName",
           jsonb_build_object(
             'startsOn', period.starts_on::text,
             'endsOn', period.ends_on::text,
             'payDate', period.pay_date::text,
             'employeeCount', period.employee_count,
             'totalGross', period.total_gross::float,
             'totalDeductions', period.total_deductions::float,
             'totalNet', period.total_net::float
           ) AS "riskData",
           ARRAY['APPROVE']::text[] AS "allowedActions",
           '/nomina/' || period.id AS route,
           COUNT(*) OVER()::int AS total
      FROM payroll_periods period
      JOIN users creator ON creator.id = period.created_by
      LEFT JOIN branches branch
        ON branch.tenant_id = period.tenant_id AND branch.id = period.branch_id
     WHERE period.tenant_id = $1
       AND period.status IN ('CALCULATED','IN_REVIEW')
       AND ($4::uuid IS NULL OR $4::uuid IS NOT NULL)
       AND ($5::boolean = false OR $5::boolean = true)
       AND ($2::uuid IS NULL OR period.branch_id = $2::uuid)
       AND (
         period.branch_id IS NULL OR cardinality($3::uuid[]) = 0
         OR period.branch_id = ANY($3::uuid[])
       )
     ORDER BY period.created_at
     LIMIT $6`, params(scope));
  return result.rows;
}

export async function approvalEvidence(
  client: PoolClient,
  tenantId: string,
  kind: ApprovalKind,
  id: string
): Promise<{ documents: unknown[]; history: unknown[] }> {
  if (kind === 'CLIENT') {
    const documents = await client.query(`SELECT document.id, document.document_type AS type,
          CASE WHEN document.is_active THEN 'ACTIVE' ELSE 'SUPERSEDED' END AS status,
          document.created_at AS "createdAt"
        FROM client_identity_documents document
        WHERE document.tenant_id=$1 AND document.client_id=$2
        ORDER BY document.created_at DESC`, [tenantId, id]);
    const history = await client.query(`SELECT event.action, event.reason,
          actor.name AS "actorName", event.created_at AS "createdAt"
        FROM client_approval_events event
        JOIN users actor ON actor.id=event.actor_id
        WHERE event.tenant_id=$1 AND event.client_id=$2
        ORDER BY event.created_at DESC`, [tenantId, id]);
    return { documents: documents.rows, history: history.rows };
  }
  if (kind === 'LOAN') {
    const documents = await client.query(`SELECT document.id, document.title,
          document.document_type AS type,
          document.signature_status AS status,
          document.created_at AS "createdAt"
        FROM loan_supporting_documents document
        WHERE document.tenant_id=$1 AND document.loan_id=$2
          AND document.is_archived=false
        ORDER BY document.created_at DESC`, [tenantId, id]);
    const history = await client.query(`SELECT decision.decision AS action, decision.reason,
          actor.name AS "actorName", decision.created_at AS "createdAt"
        FROM loan_approval_decisions decision
        JOIN users actor ON actor.id=decision.approver_user_id
        WHERE decision.tenant_id=$1 AND decision.loan_id=$2
        ORDER BY decision.created_at DESC`, [tenantId, id]);
    return { documents: documents.rows, history: history.rows };
  }
  if (kind === 'WORKOUT') {
    const result = await client.query(`SELECT workout.signed_document_id AS id,
        document.title, document.document_type AS type,
        document.signature_status AS status,
        workout.review_reason AS reason, reviewer.name AS "actorName",
        workout.reviewed_at AS "createdAt"
      FROM loan_workouts workout
      LEFT JOIN loan_supporting_documents document
        ON document.tenant_id=workout.tenant_id
       AND document.id=workout.signed_document_id
      LEFT JOIN users reviewer ON reviewer.id=workout.reviewed_by
      WHERE workout.tenant_id=$1 AND workout.id=$2`, [tenantId, id]);
    const row = result.rows[0];
    return {
      documents: row?.id ? [{ id: row.id, title: row.title, type: row.type, status: row.status }] : [],
      history: row?.createdAt ? [{ action: 'REVIEW', reason: row.reason, actorName: row.actorName, createdAt: row.createdAt }] : []
    };
  }
  return { documents: [], history: [] };
}
