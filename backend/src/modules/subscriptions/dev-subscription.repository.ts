import type { PoolClient } from 'pg';

export async function lockSimulationSubscription(client: PoolClient, tenantId: string) {
  const result = await client.query(
    'SELECT id, billing_authority FROM subscriptions WHERE tenant_id=$1 FOR UPDATE', [tenantId]
  );
  return result.rows[0];
}

export async function readSimulationPlan(client: PoolClient, code: string) {
  const result = await client.query(`SELECT id, name, price_monthly, price_yearly,
    currency, features, max_users, max_clients, max_active_loans, max_branches,
    max_loan_products, included_modules FROM plans WHERE code=$1 AND is_active`, [code]);
  return result.rows[0];
}
