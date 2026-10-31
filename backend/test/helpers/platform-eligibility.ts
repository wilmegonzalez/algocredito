import { randomUUID } from 'node:crypto';
import pg from 'pg';

/**
 * Fixture de pruebas: reproduce la decisión de AlgoCrédito Admin (180) por el mismo
 * contrato definer que usa el puente, con una identidad administrativa sintética.
 * Solo para bases desechables; nunca concede nada fuera de ese contrato. Es
 * idempotente: una elegibilidad vigente o una base jurídica inválida no se tocan.
 */
export async function grantPlatformEligibility(tenantId: string, url = process.env.DATABASE_URL,
  options: { regulatoryClass?: string; validUntil?: string | null } = {}) {
  const regulatoryClass = options.regulatoryClass ?? 'DEPOSIT_TAKING';
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.tenant_id',$1,true),set_config('app.admin_actor_id',$2,true),
      set_config('app.admin_actor_roles','["SUPERADMIN"]',true)`, [tenantId, randomUUID()]);
    const state = (await client.query(`SELECT account_platform_eligible_180($1,$2) AS eligible,
        account_legal_class_authorized_180($1,$2) AS legal,
        (SELECT d.id FROM account_current_declaration_174($1,$2) d WHERE d.action='ENABLED') AS declaration,
        (SELECT s.authorization_id FROM account_signed_authorizations s WHERE s.tenant_id=$1 AND s.regulatory_class=$2 ORDER BY s.sequence DESC LIMIT 1) AS signed,
        coalesce((SELECT max(sequence) FROM account_platform_eligibility_decisions WHERE tenant_id=$1 AND regulatory_class=$2),0) AS sequence`,
    [tenantId, regulatoryClass])).rows[0];
    if (state.eligible || !state.legal) { await client.query('ROLLBACK'); return null; }
    const sequence = (await client.query(`SELECT platform_admin_savings_eligibility_decision_180($1,$2,'GRANTED',$3,$4,$5,$6,
      'Fixture de prueba: elegibilidad revisada por la plataforma.',$7,$8,$9,'{}'::jsonb) AS sequence`,
    [tenantId, regulatoryClass, state.declaration, state.declaration ? null : state.signed, state.sequence, options.validUntil ?? null,
      randomUUID(), randomUUID(), randomUUID()])).rows[0].sequence as number;
    await client.query('COMMIT');
    return sequence;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    await client.end();
  }
}
