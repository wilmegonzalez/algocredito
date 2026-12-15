import type { PoolClient } from 'pg';
import { activeOfficerForVault } from './cash-officers.repository.js';

/**
 * La designación física (caja/bóveda) sigue siendo imprescindible: esta
 * comprobación solo valida que la persona esté activa y que su nombramiento
 * operativo no contradiga esa designación. No concede permisos.
 *
 * Una función ausente, vencida, incompatible o no visible por RLS no
 * permite iniciar nuevas operaciones. La conclusión de obligaciones
 * históricas se rige por el expediente y sus controles existentes.
 */
export async function eligibleCashParticipants(
  client: PoolClient, tenantId: string, operationalDate: string,
  functionCode: 'CASHIER' | 'CASH_OFFICER',
  candidates: ReadonlyArray<{ userId: string; branchId: string }>
): Promise<Set<string>> {
  if (!candidates.length) return new Set();
  const result = await client.query<{ userId: string; branchId: string }>(
    `SELECT DISTINCT c.user_id AS "userId", c.branch_id AS "branchId"
       FROM jsonb_to_recordset($4::jsonb) AS c(user_id uuid, branch_id uuid)
       JOIN memberships m ON m.tenant_id=$1 AND m.user_id=c.user_id AND m.is_active
       JOIN users u ON u.id=m.user_id AND u.is_active
      WHERE EXISTS (
        SELECT 1 FROM operational_function_assignments f
         WHERE f.tenant_id=$1 AND f.user_id=c.user_id AND f.branch_id=c.branch_id
           AND f.function_code=$3 AND f.status='ACTIVE'
           AND f.effective_from <= $2::date
           AND (f.effective_until IS NULL OR f.effective_until >= $2::date)
      )`,
    [tenantId, operationalDate, functionCode, JSON.stringify(candidates.map(c => ({
      user_id: c.userId, branch_id: c.branchId
    })))]
  );
  return new Set(result.rows.map(row => participantKey(row.userId, row.branchId)));
}

export function participantKey(userId: string, branchId: string): string {
  return `${userId}:${branchId}`;
}

export async function isEligibleCashParticipant(client: PoolClient,
  tenantId: string, operationalDate: string, functionCode: 'CASHIER' | 'CASH_OFFICER',
  userId: string, branchId: string): Promise<boolean> {
  return (await eligibleCashParticipants(client, tenantId, operationalDate,
    functionCode, [{userId, branchId}])).has(participantKey(userId, branchId));
}

/** El permiso y el nombramiento se verifican por separado. El Owner verificado
 *  conserva su administración directa, sin convertirlo en cajero u oficial. */
export async function assertEligibleVaultOperator(client: PoolClient, input: {
  tenantId: string; userId: string; branchId: string; vaultId: string;
  operationalDate: string; isTenantOwner: boolean; hasManagePermission: boolean;
}): Promise<void> {
  if (!input.hasManagePermission) {
    throw {status:403, code:'CASH_VAULT_DAY_DENIED', message:'No tienes permiso para administrar esta bóveda.'};
  }
  if (input.isTenantOwner) return;
  const assigned = await activeOfficerForVault(client,input.tenantId,input.vaultId,input.operationalDate);
  if (!assigned.includes(input.userId) || !await isEligibleCashParticipant(client,input.tenantId,
    input.operationalDate,'CASH_OFFICER',input.userId,input.branchId)) {
    throw {status:403, code:'CASH_OFFICER_VAULT_ASSIGNMENT_REQUIRED',
      message:'Solo el oficial vigente de esta bóveda o el propietario autorizado puede administrarla.'};
  }
}
