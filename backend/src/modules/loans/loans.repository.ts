import type { PoolClient } from 'pg';
import { repository } from '../../core/database/repository.js';

export const loansRepository = repository;

export type LoanCalculationMethod =
  | 'FRENCH_AMORTIZATION'
  | 'FLAT_INTEREST';

export type LoanInterestRateBasis =
  | 'NOMINAL_ANNUAL'
  | 'FLAT_ANNUAL';

export type InsertLoanInput = {
  tenantId: string;
  productId: string;
  productSnapshot: object;
  calculationMethod: LoanCalculationMethod;
  policyVersionId: string;
  policySnapshot: object;
  clientId: string;
  loanNumber: string;
  currency: string;
  principal: number;
  annualInterestRate: number;
  interestRateBasis: LoanInterestRateBasis;
  /*
   * De dónde salió la tasa. Sin esto, un préstamo con una tasa distinta a la
   * de su producto es indistinguible de un error de captura.
   */
  interestRateSource: 'PRODUCT' | 'RANGE' | 'OVERRIDE';
  /** Solo cuando se salió de lo que el producto admite. */
  interestRateAuthorizedBy?: string | null;
  interestRateOverrideReason?: string | null;
  installmentCount: number;
  frequency: 'WEEKLY' | 'BIWEEKLY' | 'MONTHLY';
  plannedFirstPaymentDate: string;
  totalInterest: number;
  totalPayable: number;
  purpose?: string | null;
  guarantees: string[];
  charges: Array<{ description: string; amount: number; category?: string }>;
  status: string;
  createdBy: string;
  assignedTo?: string | null;
  branchId: string;
};

export const INSERT_LOAN_SQL = `
  INSERT INTO loans
    (tenant_id, product_id, product_snapshot, calculation_method,
     policy_version_id, policy_snapshot,
     client_id, loan_number, currency, principal, annual_interest_rate,
     interest_rate_basis,
     installment_count, frequency, planned_first_payment_date,
     disbursement_date, first_payment_date,
     total_interest, total_payable, purpose, guarantees, charges,
     status, created_by, assigned_to, approved_at, approved_by,
     approval_reason, status_reason, origin_branch_id, servicing_branch_id,
     interest_rate_source, interest_rate_authorized_by,
     interest_rate_override_reason)
  VALUES (
    $1, $2, $3::jsonb, $4, $5, $6::jsonb,
    $7, $8, $9, $10, $11, $12,
    $13, $14, $15,
    NULL, NULL, $16, $17, $18, $19::jsonb, $20::jsonb,
    $21::loan_status, $22, $23,
    CASE WHEN ($21::loan_status)::text = 'APPROVED_PENDING_DOCUMENTS'
      THEN CURRENT_TIMESTAMP ELSE NULL END,
    CASE WHEN ($21::loan_status)::text = 'APPROVED_PENDING_DOCUMENTS'
      THEN $22::uuid ELSE NULL END,
    CASE WHEN ($21::loan_status)::text = 'APPROVED_PENDING_DOCUMENTS'
      THEN 'Aprobación automática según la política empresarial.' ELSE NULL END,
    CASE WHEN ($21::loan_status)::text = 'APPROVED_PENDING_DOCUMENTS'
      THEN 'Crédito aprobado; faltan documentos.'
      ELSE 'Pendiente de aprobación.' END,
    $24::uuid, $24::uuid,
    $25, $26::uuid, $27
  )
  RETURNING id, loan_number AS "loanNumber", currency,
            total_payable::float AS "totalPayable",
            status::text AS status`;

export function loanInsertValues(input: InsertLoanInput): unknown[] {
  return [
    input.tenantId,                         // $1 uuid
    input.productId,                        // $2 uuid
    JSON.stringify(input.productSnapshot),  // $3 jsonb
    input.calculationMethod,                // $4 varchar
    input.policyVersionId,                  // $5 uuid
    JSON.stringify(input.policySnapshot),   // $6 jsonb
    input.clientId,                         // $7 uuid
    input.loanNumber,                       // $8 text
    input.currency,                         // $9 char(3)
    input.principal,                        // $10 numeric
    input.annualInterestRate,               // $11 numeric
    input.interestRateBasis,                // $12 varchar
    input.installmentCount,                 // $13 integer
    input.frequency,                        // $14 payment_frequency
    input.plannedFirstPaymentDate,           // $15 date
    input.totalInterest,                    // $16 numeric
    input.totalPayable,                     // $17 numeric
    input.purpose ?? null,                  // $18 text|null
    JSON.stringify(input.guarantees),        // $19 jsonb
    JSON.stringify(input.charges),           // $20 jsonb
    input.status,                           // $21 loan_status
    input.createdBy,                        // $22 uuid
    input.assignedTo ?? null,                // $23 uuid|null
    input.branchId,                          // $24 uuid
    input.interestRateSource,                // $25 varchar
    input.interestRateAuthorizedBy ?? null,  // $26 uuid|null
    input.interestRateOverrideReason ?? null // $27 varchar|null
  ];
}

export async function insertLoanRecord(
  client: PoolClient,
  input: InsertLoanInput
) {
  return client.query(INSERT_LOAN_SQL, loanInsertValues(input));
}
