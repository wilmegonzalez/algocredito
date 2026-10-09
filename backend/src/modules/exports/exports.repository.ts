import { LIVE_LOAN_STATUSES_SQL } from '../../shared/loan-status.js';
import type { PoolClient } from 'pg';
import { repository } from '../../core/database/repository.js';
import { findingPortfolioScopeSql } from '../reconciliation/reconciliation.repository.js';

export const exportsRepository = repository;

/**
 * Consultas de cada exportación.
 *
 * Todas filtran por empresa y por el alcance de sucursales del usuario, y
 * todas llevan `LIMIT`: una exportación nunca carga la tabla entera en
 * memoria. El tope real lo decide el catálogo.
 */
const QUERIES: Record<string, string> = {
  CLIENTS: `
    SELECT customer.client_code AS code,
           customer.first_name AS "firstName",
           customer.last_name AS "lastName",
           customer.document_number AS "documentNumber",
           customer.phone, customer.email,
           branch.name AS "branchName",
           customer.status, customer.approval_status AS "approvalStatus",
           customer.created_at::date::text AS "createdAt"
    FROM clients AS customer
    LEFT JOIN branches AS branch
      ON branch.tenant_id = customer.tenant_id
     AND branch.id = customer.servicing_branch_id
    WHERE customer.tenant_id = $1
      AND ($7::boolean OR (customer.is_archived = false AND customer.is_anonymized = false))
      AND ($5::boolean = false OR customer.assigned_to = $6 OR EXISTS (
        SELECT 1 FROM loans assigned_loan
        WHERE assigned_loan.tenant_id = customer.tenant_id
          AND assigned_loan.client_id = customer.id AND assigned_loan.assigned_to = $6
      ))
      AND ($2::uuid IS NULL OR customer.servicing_branch_id = $2::uuid)
      AND (
        cardinality($3::uuid[]) = 0
        OR customer.servicing_branch_id = ANY($3::uuid[])
      )
    ORDER BY customer.created_at DESC
    LIMIT $4`,

  LOANS: `
    SELECT loan.loan_number AS "loanNumber",
           btrim(customer.first_name || ' ' || customer.last_name) AS "clientName",
           branch.name AS "branchName", loan.currency,
           loan.principal::text AS principal,
           loan.total_payable::text AS "totalPayable",
           loan.annual_interest_rate::text AS "annualInterestRate",
           loan.installment_count AS "installmentCount",
           loan.status::text AS status,
           loan.disbursement_date::text AS "disbursementDate"
    FROM loans AS loan
    JOIN clients AS customer
      ON customer.tenant_id = loan.tenant_id AND customer.id = loan.client_id
    LEFT JOIN branches AS branch
      ON branch.tenant_id = loan.tenant_id AND branch.id = loan.servicing_branch_id
    WHERE loan.tenant_id = $1
      AND ($2::uuid IS NULL OR loan.servicing_branch_id = $2::uuid)
      AND (
        cardinality($3::uuid[]) = 0
        OR loan.servicing_branch_id = ANY($3::uuid[])
      )
      AND $5::date IS NOT NULL
      AND ($6::boolean = false OR loan.assigned_to = $7::uuid)
      AND ($8::boolean OR (customer.is_archived = false AND customer.is_anonymized = false))
    ORDER BY loan.created_at DESC
    LIMIT $4`,

  PAYMENTS: `
    SELECT payment.receipt_number AS "receiptNumber",
           payment.operational_date::text AS "operationalDate",
           loan.loan_number AS "loanNumber",
           btrim(customer.first_name || ' ' || customer.last_name) AS "clientName",
           branch.name AS "branchName", payment.currency,
           payment.amount::text AS amount, payment.method::text AS method,
           payment.status::text AS status,
           recorder.name AS "recordedByName"
    FROM payments AS payment
    JOIN loans AS loan
      ON loan.tenant_id = payment.tenant_id AND loan.id = payment.loan_id
    JOIN clients AS customer
      ON customer.tenant_id = loan.tenant_id AND customer.id = loan.client_id
    LEFT JOIN branches AS branch
      ON branch.tenant_id = payment.tenant_id
     AND branch.id = payment.collection_branch_id
    LEFT JOIN users AS recorder ON recorder.id = payment.recorded_by
    WHERE payment.tenant_id = $1
      AND ($2::uuid IS NULL OR payment.collection_branch_id = $2::uuid)
      AND (
        cardinality($3::uuid[]) = 0
        OR payment.collection_branch_id = ANY($3::uuid[])
      )
      AND $5::date IS NOT NULL
      AND ($6::boolean = false OR loan.assigned_to = $7::uuid)
      AND ($8::boolean OR (customer.is_archived = false AND customer.is_anonymized = false))
    ORDER BY payment.operational_date DESC, payment.created_at DESC
    LIMIT $4`,

  OVERDUE_INSTALLMENTS: `
    SELECT loan.loan_number AS "loanNumber",
           btrim(customer.first_name || ' ' || customer.last_name) AS "clientName",
           customer.phone, branch.name AS "branchName",
           installment.installment_number AS "installmentNumber",
           installment.due_date::text AS "dueDate",
           ($5::date - installment.due_date)::int AS "daysOverdue",
           loan.currency,
           installment.total_amount::text AS "totalAmount",
           installment.paid_amount::text AS "paidAmount",
           (installment.total_amount - installment.paid_amount)::text
             AS "pendingAmount"
    FROM installments AS installment
    JOIN loans AS loan
      ON loan.tenant_id = installment.tenant_id AND loan.id = installment.loan_id
    JOIN clients AS customer
      ON customer.tenant_id = loan.tenant_id AND customer.id = loan.client_id
    LEFT JOIN branches AS branch
      ON branch.tenant_id = loan.tenant_id AND branch.id = loan.servicing_branch_id
    WHERE installment.tenant_id = $1
      AND installment.is_active = true
      AND installment.status <> 'PAID'
      AND installment.due_date < $5::date
      AND ($2::uuid IS NULL OR loan.servicing_branch_id = $2::uuid)
      AND (
        cardinality($3::uuid[]) = 0
        OR loan.servicing_branch_id = ANY($3::uuid[])
      )
      AND $5::date IS NOT NULL
      AND ($6::boolean = false OR loan.assigned_to = $7::uuid)
      AND ($8::boolean OR (customer.is_archived = false AND customer.is_anonymized = false))
      AND loan.status IN (${LIVE_LOAN_STATUSES_SQL})
      AND installment.total_amount > installment.paid_amount
    ORDER BY installment.due_date
    LIMIT $4`,

  PAYMENT_PROMISES: `
    SELECT loan.loan_number AS "loanNumber",
           btrim(customer.first_name || ' ' || customer.last_name) AS "clientName",
           branch.name AS "branchName", loan.currency,
           promise.promised_amount::text AS "promisedAmount",
           promise.promised_date::text AS "promisedDate",
           promise.status, recorder.name AS "recordedByName"
    FROM payment_promises AS promise
    JOIN loans AS loan
      ON loan.tenant_id = promise.tenant_id AND loan.id = promise.loan_id
    JOIN clients AS customer
      ON customer.tenant_id = loan.tenant_id AND customer.id = loan.client_id
    LEFT JOIN branches AS branch
      ON branch.tenant_id = loan.tenant_id AND branch.id = loan.servicing_branch_id
    LEFT JOIN users AS recorder ON recorder.id = promise.recorded_by
    WHERE promise.tenant_id = $1
      AND ($2::uuid IS NULL OR loan.servicing_branch_id = $2::uuid)
      AND (
        cardinality($3::uuid[]) = 0
        OR loan.servicing_branch_id = ANY($3::uuid[])
      )
      AND $5::date IS NOT NULL
      AND ($6::boolean = false OR loan.assigned_to = $7::uuid)
      AND ($8::boolean OR (customer.is_archived = false AND customer.is_anonymized = false))
    ORDER BY promise.promised_date DESC
    LIMIT $4`,

  DISBURSEMENTS: `
    SELECT loan.loan_number AS "loanNumber",
           btrim(customer.first_name || ' ' || customer.last_name) AS "clientName",
           branch.name AS "branchName",
           disbursement.operational_date::text AS "operationalDate",
           -- Importe y moneda del hecho (DIS-03), no el capital actual del
           -- préstamo: un desembolso reversado y repetido con otro capital
           -- conserva lo que entregó.
           COALESCE(disbursement.currency, loan.currency) AS currency,
           ROUND(COALESCE(disbursement.amount, loan.principal), 2)::text AS principal,
           disbursement.status, disbursement.method,
           CASE disbursement.origin
             WHEN 'WORKOUT_RESTRUCTURE_INTERNAL' THEN 'Interno (reestructuración)'
             ELSE 'Real'
           END AS origin,
           disburser.name AS "disbursedByName"
    FROM loan_disbursements AS disbursement
    JOIN loans AS loan
      ON loan.tenant_id = disbursement.tenant_id AND loan.id = disbursement.loan_id
    JOIN clients AS customer
      ON customer.tenant_id = loan.tenant_id AND customer.id = loan.client_id
    LEFT JOIN branches AS branch
      ON branch.tenant_id = loan.tenant_id AND branch.id = loan.servicing_branch_id
    LEFT JOIN users AS disburser ON disburser.id = disbursement.disbursed_by
    WHERE disbursement.tenant_id = $1
      AND ($2::uuid IS NULL OR loan.servicing_branch_id = $2::uuid)
      AND (
        cardinality($3::uuid[]) = 0
        OR loan.servicing_branch_id = ANY($3::uuid[])
      )
      AND $5::date IS NOT NULL
      AND ($6::boolean = false OR loan.assigned_to = $7::uuid)
      AND ($8::boolean OR (customer.is_archived = false AND customer.is_anonymized = false))
    ORDER BY disbursement.operational_date DESC, disbursement.disbursed_at DESC
    LIMIT $4`,

  USERS: `
    SELECT person.name, person.username, person.email,
           membership.operational_type AS "operationalType",
           role.name AS "roleName",
           branch.name AS "primaryBranchName",
           membership.is_active AS "isActive",
           membership.mfa_enabled AS "mfaEnabled"
    FROM memberships AS membership
    JOIN users AS person ON person.id = membership.user_id
    LEFT JOIN roles AS role
      ON role.tenant_id = membership.tenant_id AND role.id = membership.role_id
    LEFT JOIN user_branch_assignments AS assignment
      ON assignment.tenant_id = membership.tenant_id
     AND assignment.user_id = membership.user_id
     AND assignment.is_primary = true
     AND assignment.revoked_at IS NULL
    LEFT JOIN branches AS branch
      ON branch.tenant_id = membership.tenant_id AND branch.id = assignment.branch_id
    WHERE membership.tenant_id = $1
      AND ($2::uuid IS NULL OR assignment.branch_id = $2::uuid)
      AND (
        cardinality($3::uuid[]) = 0
        OR assignment.branch_id = ANY($3::uuid[])
      )
    ORDER BY person.name
    LIMIT $4`,

  RECONCILIATION_FINDINGS: `
    SELECT finding.finding_type AS "findingType", finding.severity,
           loan.loan_number AS "loanNumber",
           NULLIF(btrim(
             COALESCE(customer.first_name, '') || ' '
             || COALESCE(customer.last_name, '')
           ), '') AS "clientName",
           -- Moneda del hecho revisado; sin préstamo ni cobro no se inventa.
           COALESCE(loan.currency, payment.currency) AS currency,
           finding.expected_amount::text AS "expectedAmount",
           finding.found_amount::text AS "foundAmount",
           finding.difference_amount::text AS "differenceAmount",
           finding.review_status AS "reviewStatus",
           finding.detected_at::date::text AS "detectedAt"
    FROM financial_reconciliation_findings AS finding
    LEFT JOIN loans AS loan
      ON loan.tenant_id = finding.tenant_id AND loan.id = finding.loan_id
    LEFT JOIN clients AS customer
      ON customer.tenant_id = finding.tenant_id AND customer.id = finding.client_id
    LEFT JOIN payments AS payment
      ON payment.tenant_id = finding.tenant_id AND payment.id = finding.payment_id
    WHERE finding.tenant_id = $1
      AND ($2::uuid IS NULL OR finding.branch_id = $2::uuid)
      AND (
        cardinality($3::uuid[]) = 0
        OR finding.branch_id = ANY($3::uuid[])
      )
      -- Cartera asignada: el mismo alcance que la pantalla de inconsistencias.
      AND ${findingPortfolioScopeSql('finding', '$5', '$6')}
    ORDER BY finding.detected_at DESC
    LIMIT $4`
};

export function hasQuery(code: string): boolean {
  return code in QUERIES;
}

export async function exportRows(
  client: PoolClient,
  input: {
    code: string;
    tenantId: string;
    branchId: string | null;
    allowedBranchIds: string[];
    limit: number;
    /** Fecha operativa de la empresa: lo vencido se mide contra ella, no contra la fecha del servidor. */
    operationalDate: string;
    assignedOnly?: boolean;
    userId?: string;
    canReadArchivedClients?: boolean;
  }
): Promise<Record<string, unknown>[]> {
  const sql = QUERIES[input.code];
  if (!sql) return [];
  const parameters: unknown[] = [
    input.tenantId,
    input.branchId,
    input.allowedBranchIds,
    input.limit
  ];
  if (input.code === 'CLIENTS') {
    parameters.push(input.assignedOnly ?? false, input.userId ?? null,
      input.canReadArchivedClients ?? false);
  } else if (['LOANS','PAYMENTS','OVERDUE_INSTALLMENTS','PAYMENT_PROMISES','DISBURSEMENTS'].includes(input.code)) {
    parameters.push(input.operationalDate, input.assignedOnly ?? false, input.userId ?? null, input.canReadArchivedClients ?? false);
  } else if (input.code === 'RECONCILIATION_FINDINGS') {
    parameters.push(input.assignedOnly ?? false, input.userId ?? null);
  } else if (sql.includes('$5')) {
    // Solo vencidas utiliza fecha operativa; pg rechaza argumentos sobrantes.
    parameters.push(input.operationalDate);
  }
  const result = await client.query(sql, parameters);
  return result.rows;
}
