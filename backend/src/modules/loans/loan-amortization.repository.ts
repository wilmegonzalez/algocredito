import type { PoolClient } from 'pg';
import { repository } from '../../core/database/repository.js';
import { clientNameSql } from '../../shared/client-display-name.js';

export const loanAmortizationRepository = {
  withTenant: repository.withTenant.bind(repository),

  async loanContext(
    client: PoolClient,
    tenantId: string,
    loanId: string,
    assignedOnly: boolean,
    userId: string
  ) {
    return client.query(
      `SELECT loan.id, loan.loan_number AS "loanNumber",
              loan.client_id AS "clientId",
              ${clientNameSql('customer')} AS "clientName",
              loan.currency, loan.status::text AS status,
              loan.terms_revision AS "termsRevision",
              loan.product_snapshot AS "productSnapshot",
              loan.interest_rate_day_count AS "interestRateDayCount",
              loan.predecessor_loan_id AS "predecessorLoanId",
              loan.workout_id AS "workoutId",
              loan.created_at AS "createdAt",
              loan.disbursed_at AS "disbursedAt",
              (SELECT (workout.applied_at AT TIME ZONE organization.timezone)::date::text
                 FROM loan_workouts workout
                WHERE workout.tenant_id=loan.tenant_id AND workout.source_loan_id=loan.id
                  AND workout.status='APPLIED'
                ORDER BY workout.applied_at DESC LIMIT 1) AS "closedOperationalDate",
              (CURRENT_TIMESTAMP AT TIME ZONE organization.timezone)::date::text
                AS "operationalDate"
       FROM loans loan
       JOIN clients customer
         ON customer.tenant_id = loan.tenant_id
        AND customer.id = loan.client_id
       JOIN organizations organization ON organization.id = loan.tenant_id
       WHERE loan.tenant_id = $1
         AND loan.id = $2
         AND ($3::boolean = false OR loan.assigned_to = $4)`,
      [tenantId, loanId, assignedOnly, userId]
    );
  },

  async installments(client: PoolClient, tenantId: string, loanId: string) {
    return client.query(
      `SELECT installment.id,
              installment.installment_number AS "installmentNumber",
              installment.due_date::text AS "dueDate",
              installment.principal_amount::text AS "principalAmount",
              installment.interest_amount::text AS "interestAmount",
              GREATEST(
                installment.total_amount
                - installment.principal_amount
                - installment.interest_amount,
                0
              )::text AS "scheduledChargesAmount",
              installment.total_amount::text AS "totalAmount",
              installment.paid_amount::text AS "paidAmount",
              GREATEST(
                installment.total_amount - installment.paid_amount,
                0
              )::text AS "remainingAmount",
              installment.balance_after::text AS "balanceAfter",
              installment.status::text AS status,
              installment.paid_at AS "paidAt",
              installment.is_active AS "isActive",
              installment.deactivated_at AS "deactivatedAt",
              installment.deactivation_reason AS "deactivationReason",
              installment.created_at AS "createdAt"
       FROM installments installment
       WHERE installment.tenant_id = $1
         AND installment.loan_id = $2
       ORDER BY installment.is_active DESC, installment.installment_number,
                installment.created_at`,
      [tenantId, loanId]
    );
  },

  async allocationMovements(
    client: PoolClient,
    tenantId: string,
    loanId: string
  ) {
    return client.query(
      `SELECT allocation.id,
              allocation.installment_id AS "installmentId",
              allocation.installment_number_snapshot AS "installmentNumber",
              allocation.amount::text AS amount,
              allocation.principal_amount::text AS "principalAmount",
              allocation.interest_amount::text AS "interestAmount",
              allocation.late_fee_amount::text AS "lateFeeAmount",
              allocation.charges_amount::text AS "chargesAmount",
              allocation.other_amount::text AS "otherAmount",
              payment.id AS "paymentId",
              payment.receipt_number AS "receiptNumber",
              payment.payment_date AS "paymentDate",
              payment.operational_date::text AS "operationalDate",
              payment.payment_type::text AS "paymentType",
              payment.classification,
              payment.status::text AS status,
              payment.voided_at AS "voidedAt",
              payment.void_reason AS "voidReason",
              receiver.name AS "receivedBy"
       FROM payment_allocations allocation
       JOIN payments payment
         ON payment.tenant_id = allocation.tenant_id
        AND payment.id = allocation.payment_id
       JOIN users receiver ON receiver.id = payment.received_by
       WHERE allocation.tenant_id = $1
         AND payment.loan_id = $2
       ORDER BY payment.payment_date, payment.created_at, allocation.created_at`,
      [tenantId, loanId]
    );
  },

  async unallocatedPrincipalMovements(
    client: PoolClient,
    tenantId: string,
    loanId: string
  ) {
    return client.query(
      `SELECT payment.id AS "paymentId",
              payment.receipt_number AS "receiptNumber",
              payment.amount::text AS amount,
              payment.payment_date AS "paymentDate",
              payment.operational_date::text AS "operationalDate",
              payment.principal_strategy AS "principalStrategy",
              payment.classification,
              payment.status::text AS status,
              payment.voided_at AS "voidedAt",
              payment.void_reason AS "voidReason",
              receiver.name AS "receivedBy"
       FROM payments payment
       JOIN users receiver ON receiver.id = payment.received_by
       WHERE payment.tenant_id = $1
         AND payment.loan_id = $2
         AND payment.payment_type = 'PRINCIPAL'
         -- Los abonos a nivel préstamo conservan allocation sin cuota ni
         -- número snapshot; siguen visibles aquí sin duplicar reparto de cuotas.
         AND NOT EXISTS (
           SELECT 1
           FROM payment_allocations allocation
           WHERE allocation.tenant_id = payment.tenant_id
             AND allocation.payment_id = payment.id
             AND (allocation.installment_id IS NOT NULL
               OR allocation.installment_number_snapshot IS NOT NULL)
         )
       ORDER BY payment.payment_date, payment.created_at`,
      [tenantId, loanId]
    );
  },

  async financialSnapshots(
    client: PoolClient,
    tenantId: string,
    loanId: string
  ) {
    return client.query(
      `SELECT snapshot.payment_id AS "paymentId",
              snapshot.installments_state AS "installmentsState",
              snapshot.created_at AS "createdAt",
              payment.receipt_number AS "receiptNumber",
              payment.payment_date AS "paymentDate",
              payment.payment_type::text AS "paymentType",
              payment.principal_strategy AS "principalStrategy",
              payment.status::text AS status
       FROM payment_financial_snapshots snapshot
       JOIN payments payment
         ON payment.tenant_id = snapshot.tenant_id
        AND payment.id = snapshot.payment_id
       WHERE snapshot.tenant_id = $1
         AND snapshot.loan_id = $2
       ORDER BY payment.created_at, payment.id`,
      [tenantId, loanId]
    );
  },

  async workouts(client: PoolClient, tenantId: string, loanId: string) {
    return client.query(
      `SELECT workout.id,
              workout.workout_type AS "workoutType",
              workout.status,
              workout.reason,
              workout.source_loan_id AS "sourceLoanId",
              source.loan_number AS "sourceLoanNumber",
              workout.resulting_loan_id AS "resultingLoanId",
              resulting.loan_number AS "resultingLoanNumber",
              workout.proposed_schedule AS "proposedSchedule",
              workout.requested_at AS "requestedAt",
              workout.applied_at AS "appliedAt"
       FROM loan_workouts workout
       JOIN loans source
         ON source.tenant_id = workout.tenant_id
        AND source.id = workout.source_loan_id
       LEFT JOIN loans resulting
         ON resulting.tenant_id = workout.tenant_id
        AND resulting.id = workout.resulting_loan_id
       WHERE workout.tenant_id = $1
         AND (
           workout.source_loan_id = $2
           OR workout.resulting_loan_id = $2
         )
       ORDER BY workout.requested_at`,
      [tenantId, loanId]
    );
  }
};
