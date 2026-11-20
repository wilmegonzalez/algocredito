/** Synthetic identities/assignments only; no cash, loans, payments or balances. */
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import bcrypt from 'bcryptjs';
import { assign } from '../../src/modules/users/operational-functions.repository.js';
import { ensureVault } from '../../src/modules/cash/cash-vault.repository.js';
import { createAssignment } from '../../src/modules/cash/cash-cashiers.repository.js';

export async function seedCash158Ui(sql: PoolClient, tenantId: string, ownerId: string) {
  const branch = (await sql.query(`SELECT b.id, r.id AS register, r.currency,
    (CURRENT_TIMESTAMP AT TIME ZONE b.timezone)::date::text AS today
    FROM branches b JOIN cash_registers r ON r.tenant_id=b.tenant_id AND r.branch_id=b.id
    WHERE b.tenant_id=$1 AND b.is_main AND r.code='PRINCIPAL'`, [tenantId])).rows[0];
  await sql.query('UPDATE organizations SET cash_module_enabled=true WHERE id=$1', [tenantId]);
  // Synthetic LOCAL_LEGACY plan: trial permits only the owner to log in, so
  // it cannot exercise a second read-only actor. No provider/link/charge exists.
  await sql.query(`UPDATE subscriptions SET plan_id=(SELECT id FROM plans WHERE code='ADVANCED'),
    status='ACTIVE', trial_ends_at=NULL, current_period_ends_at=now()+interval '1 month'
    WHERE tenant_id=$1`, [tenantId]);
  const cashierId = randomUUID(), readerId = randomUUID(), roleId = randomUUID();
  const reader = { username: `read-${randomUUID().slice(0, 8)}`, password: `Read-${randomUUID()}` };
  await sql.query(`INSERT INTO users(id,name,username,email,password_hash) VALUES
    ($1,'Cajera de recertificación',$2,$3,'not-a-login'),
    ($4,'Consulta de recertificación',$5,$6,$7)`,
  [cashierId, `cash-${cashierId.slice(0, 8)}`, `${cashierId}@example.test`, readerId,
    reader.username, `${readerId}@example.test`, await bcrypt.hash(reader.password, 10)]);
  await sql.query(`INSERT INTO roles(id,tenant_id,code,name,permissions)
    VALUES($1,$2,'RECERT_READER','Consulta de recertificación',ARRAY['dashboard.view','team.view','cash.view']::text[])`, [roleId, tenantId]);
  await sql.query(`INSERT INTO memberships(tenant_id,user_id,role,role_id) VALUES
    ($1,$2,'CUSTOM',$4),($1,$3,'CUSTOM',$4)`, [tenantId, cashierId, readerId, roleId]);
  await assign(sql, { tenantId, userId: cashierId, functionCode: 'CASHIER', branchId: branch.id,
    effectiveFrom: branch.today, reason: 'Asignación sintética de recertificación', actorId: ownerId });
  const vault = await ensureVault(sql, { tenantId, branchId: branch.id, currency: branch.currency, actorId: ownerId });
  await createAssignment(sql, { tenantId, branchId: branch.id, vaultId: vault.id,
    cashRegisterId: branch.register, currency: branch.currency, cashierUserId: cashierId,
    actorId: ownerId, effectiveFrom: branch.today, effectiveUntil: null,
    reason: 'Asignación sintética de recertificación' });
  let audits: Awaited<ReturnType<typeof import('./cash-audits-e2e-seed.js').seedCashAuditsUi>> | undefined;
  if (process.env.CASH_AUDITS_UI_E2E === '1') {
    const { seedCashAuditsUi } = await import('./cash-audits-e2e-seed.js');
    audits = await seedCashAuditsUi(sql, {
      tenantId, branchId: branch.id, vaultId: vault.id, currency: branch.currency,
      today: branch.today, ownerId, custodianId: cashierId
    });
  }
  return { cashierId, cashierName: 'Cajera de recertificación', reader, ...(audits ? { audits } : {}) };
}
