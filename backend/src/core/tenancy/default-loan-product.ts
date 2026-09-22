import type { PoolClient } from 'pg';

export async function createDefaultLoanProduct(
  client: PoolClient,
  tenantId: string,
  actorId: string
): Promise<void> {
  await client.query(
    `INSERT INTO loan_products (
       tenant_id, name, description, minimum_amount, maximum_amount,
       annual_interest_rate, calculation_method, minimum_installments,
       maximum_installments, allowed_frequencies,
       grace_period_days, late_fee_percent, fixed_penalty,
       charges, required_guarantees, required_documents, approval_rules,
       created_by, updated_by
     )
     SELECT organization.id, 'Producto general',
            'Producto inicial creado desde las políticas de la empresa.',
            organization.minimum_loan_amount,
            organization.maximum_loan_amount,
            organization.default_interest_rate,
            'FRENCH_AMORTIZATION', 1, 520,
            ARRAY['WEEKLY','BIWEEKLY','MONTHLY']::text[],
            0, 0, 0, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
            '{"minimumApprovals":1}'::jsonb, $2, $2
     FROM organizations organization
     WHERE organization.id = $1
     ON CONFLICT DO NOTHING`,
    [tenantId, actorId]
  );
}
