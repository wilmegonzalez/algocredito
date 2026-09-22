import type { PoolClient } from 'pg';

export interface FinancialLoanState {
  installmentCount: number;
  totalInterest: string;
  totalPayable: string;
  status:
    | 'DRAFT'
    | 'PENDING_APPROVAL'
    | 'APPROVED_PENDING_DOCUMENTS'
    | 'READY_FOR_DISBURSEMENT'
    | 'DISBURSED'
    | 'ACTIVE'
    | 'PAID'
    | 'DEFAULTED'
    | 'REJECTED'
    | 'CANCELED';
}

export interface FinancialInstallmentState {
  id: string;
  installmentNumber: number;
  dueDate: string;
  principalAmount: string;
  interestAmount: string;
  totalAmount: string;
  paidAmount: string;
  balanceAfter: string;
  status: 'PENDING' | 'PARTIAL' | 'PAID';
  paidAt: string | null;
}

export async function captureFinancialSnapshot(
  client: PoolClient,
  tenantId: string,
  paymentId: string,
  loanId: string
): Promise<void> {
  await client.query(
    `INSERT INTO payment_financial_snapshots
      (tenant_id, payment_id, loan_id, loan_state, installments_state)
     SELECT
       l.tenant_id,
       $2::uuid,
       l.id,
       jsonb_build_object(
         'installmentCount', l.installment_count,
         'totalInterest', l.total_interest::text,
         'totalPayable', l.total_payable::text,
         'status', l.status::text
       ),
       COALESCE((
         SELECT jsonb_agg(
           jsonb_build_object(
             'id', i.id,
             'installmentNumber', i.installment_number,
             'dueDate', i.due_date::text,
             'principalAmount', i.principal_amount::text,
             'interestAmount', i.interest_amount::text,
             'totalAmount', i.total_amount::text,
             'paidAmount', i.paid_amount::text,
             'balanceAfter', i.balance_after::text,
             'status', i.status::text,
             'paidAt', i.paid_at
           )
           ORDER BY i.installment_number
         )
         FROM installments i
         WHERE i.tenant_id = l.tenant_id
           AND i.loan_id = l.id
           AND i.is_active = true
       ), '[]'::jsonb)
     FROM loans l
     WHERE l.tenant_id = $1
       AND l.id = $3
     ON CONFLICT (tenant_id, payment_id) DO NOTHING`,
    [tenantId, paymentId, loanId]
  );
}

export async function restoreFinancialSnapshot(
  client: PoolClient,
  tenantId: string,
  paymentId: string,
  loanId: string
): Promise<FinancialLoanState | null> {
  const snapshotResult = await client.query<{
    loan_state: FinancialLoanState;
    installments_state: FinancialInstallmentState[];
  }>(
    `SELECT loan_state, installments_state
     FROM payment_financial_snapshots
     WHERE tenant_id = $1
       AND payment_id = $2
       AND loan_id = $3
     FOR UPDATE`,
    [tenantId, paymentId, loanId]
  );
  const snapshot = snapshotResult.rows[0];
  if (!snapshot) return null;

  const originalIds = snapshot.installments_state.map((item) => item.id);
  await client.query(
    `UPDATE payment_allocations allocation
     SET installment_number_snapshot = COALESCE(
           allocation.installment_number_snapshot,
           installment.installment_number
         ),
         installment_id = NULL
     FROM installments installment
     WHERE allocation.tenant_id = $1
       AND allocation.payment_id = $2
       AND installment.tenant_id = allocation.tenant_id
       AND installment.id = allocation.installment_id
       AND NOT (installment.id = ANY($3::uuid[]))`,
    [tenantId, paymentId, originalIds]
  );

  await client.query(
    `DELETE FROM installments
     WHERE tenant_id = $1
       AND loan_id = $2
       AND is_active = true
       AND NOT (id = ANY($3::uuid[]))`,
    [tenantId, loanId, originalIds]
  );

  for (const installment of snapshot.installments_state) {
    await client.query(
      `INSERT INTO installments
        (id, tenant_id, loan_id, installment_number, due_date,
         principal_amount, interest_amount, total_amount, paid_amount,
         balance_after, status, paid_at)
       VALUES (
         $1, $2, $3, $4, $5::date,
         $6::numeric, $7::numeric, $8::numeric, $9::numeric,
         $10::numeric, $11::installment_status, $12::timestamptz
       )
       ON CONFLICT (tenant_id, id) DO UPDATE SET
         installment_number = EXCLUDED.installment_number,
         due_date = EXCLUDED.due_date,
         principal_amount = EXCLUDED.principal_amount,
         interest_amount = EXCLUDED.interest_amount,
         total_amount = EXCLUDED.total_amount,
         paid_amount = EXCLUDED.paid_amount,
         balance_after = EXCLUDED.balance_after,
         status = EXCLUDED.status,
         paid_at = EXCLUDED.paid_at,
         is_active = true,
         deactivated_at = NULL,
         deactivation_reason = NULL`,
      [
        installment.id,
        tenantId,
        loanId,
        installment.installmentNumber,
        installment.dueDate,
        installment.principalAmount,
        installment.interestAmount,
        installment.totalAmount,
        installment.paidAmount,
        installment.balanceAfter,
        installment.status,
        installment.paidAt
      ]
    );
  }

  await client.query(
    `UPDATE loans
     SET installment_count = $3,
         total_interest = $4::numeric,
         total_payable = $5::numeric,
         status = $6::loan_status
     WHERE tenant_id = $1
       AND id = $2`,
    [
      tenantId,
      loanId,
      snapshot.loan_state.installmentCount,
      snapshot.loan_state.totalInterest,
      snapshot.loan_state.totalPayable,
      snapshot.loan_state.status
    ]
  );

  return snapshot.loan_state;
}
