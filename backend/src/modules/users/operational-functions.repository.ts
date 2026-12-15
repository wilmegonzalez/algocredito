import type { PoolClient } from 'pg';

export type OperationalFunctionCode =
  | 'GENERAL'
  | 'CASHIER'
  | 'CASH_OFFICER'
  | 'BUSINESS_OFFICER';

type AssignmentInput = {
  tenantId: string;
  userId: string;
  functionCode: OperationalFunctionCode;
  branchId?: string | null;
  effectiveFrom: string;
  effectiveUntil?: string | null;
  reason: string;
  actorId: string;
};

export class OperationalFunctionError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 422
  ) {
    super(message);
  }
}

export async function active(client: PoolClient, tenantId: string, userId: string) {
  const result = await client.query(
    `SELECT id, function_code AS "functionCode", branch_id AS "branchId",
            effective_from AS "effectiveFrom", effective_until AS "effectiveUntil"
       FROM operational_function_assignments
      WHERE tenant_id = $1 AND user_id = $2 AND status = 'ACTIVE'
      ORDER BY effective_from DESC, assigned_at DESC
      LIMIT 1 FOR UPDATE`,
    [tenantId, userId]
  );
  return result.rows[0] ?? null;
}

/** Canonical source for the effective operational function. RBAC is separate. */
export async function assign(
  client: PoolClient,
  input: AssignmentInput
) {
  // GENERAL is the neutral projection. Retire it before specializing; the
  // database trigger rejects every other overlapping effective function.
  await client.query(
    `UPDATE operational_function_assignments
        SET status = 'INACTIVE', effective_until = LEAST(COALESCE(effective_until, $3::date), $3::date),
            ended_by = $4, ended_at = CURRENT_TIMESTAMP, ended_reason = $5
      WHERE tenant_id = $1 AND user_id = $2 AND status = 'ACTIVE'
        AND function_code = 'GENERAL'`,
    [input.tenantId, input.userId, input.effectiveFrom, input.actorId,
      `Cambio a ${input.functionCode}: ${input.reason}`]
  );
  const result = await client.query(
    `INSERT INTO operational_function_assignments
       (tenant_id, user_id, function_code, branch_id, effective_from, effective_until, reason, assigned_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     RETURNING id, tenant_id AS "tenantId", user_id AS "userId", function_code AS "functionCode",
       branch_id AS "branchId", status, effective_from AS "effectiveFrom", effective_until AS "effectiveUntil"`,
    [input.tenantId, input.userId, input.functionCode, input.branchId ?? null,
      input.effectiveFrom, input.effectiveUntil ?? null, input.reason, input.actorId]
  );
  if (input.functionCode === 'CASHIER') {
    await client.query(
      `SELECT ensure_cashier_identity_158($1::uuid, $2::uuid)`,
      [input.tenantId, input.userId]
    );
  }
  await client.query(
    `UPDATE memberships SET operational_type = $3
      WHERE tenant_id = $1 AND user_id = $2`,
    [input.tenantId, input.userId, input.functionCode]
  );
  return result.rows[0];
}

/** A register or vault can use a matching appointment already made in Team. */
export async function ensureCashOperationalAssignment(
  client: PoolClient,
  input: Omit<AssignmentInput, 'functionCode' | 'branchId'> & {
    branchId: string;
    functionCode: 'CASHIER' | 'CASH_OFFICER';
  }
) {
  const existing = await client.query(
    `SELECT id
       FROM operational_function_assignments
      WHERE tenant_id = $1 AND user_id = $2 AND branch_id = $3
        AND function_code = $6 AND status = 'ACTIVE'
        AND effective_from <= $4::date
        AND (effective_until IS NULL OR ($5::date IS NOT NULL AND effective_until >= $5::date))
      FOR UPDATE`,
    [input.tenantId, input.userId, input.branchId, input.effectiveFrom, input.effectiveUntil ?? null, input.functionCode]
  );
  if (existing.rows.length) return;

  try {
    await assign(client, input);
  } catch (error) {
    const conflict = error as { code?: string; message?: string };
    if (conflict?.code !== '23P01' || conflict.message !== 'OPERATIONAL_FUNCTION_OVERLAP_132') throw error;
    throw new OperationalFunctionError(
      'OPERATIONAL_FUNCTION_OVERLAP',
      input.functionCode === 'CASHIER'
        ? 'Revisa la función operativa del usuario. Su nombramiento como Cajero debe cubrir esta sucursal y toda la vigencia de la caja.'
        : 'Revisa la sucursal y las fechas de la función operativa del usuario. La asignación de bóveda debe quedar dentro de la vigencia de su función de Oficial de caja en esa sucursal.',
      409
    );
  }
}

export function ensureCashOfficerAssignment(
  client: PoolClient,
  input: Omit<AssignmentInput, 'functionCode' | 'branchId'> & { branchId: string }
) {
  return ensureCashOperationalAssignment(client, { ...input, functionCode: 'CASH_OFFICER' });
}

/**
 * Cambia función efectiva dentro de transacción tenant. No toca Caja/Bóveda:
 * esas asignaciones físicas conservan sus propios bloqueos y ciclos.
 */
export async function transition(client: PoolClient, input: AssignmentInput) {
  const current = await active(client, input.tenantId, input.userId);
  if (
    current?.functionCode === input.functionCode
    && current.branchId === (input.branchId ?? null)
    && current.effectiveFrom === input.effectiveFrom
    && current.effectiveUntil === (input.effectiveUntil ?? null)
  ) {
    if (input.functionCode === 'CASHIER') {
      await client.query(`SELECT ensure_cashier_identity_158($1::uuid, $2::uuid)`, [input.tenantId, input.userId]);
    }
    return { assignment: current, previousFunction: current.functionCode, idempotent: true };
  }

  // Cambiar una función desde Equipo no puede abandonar una caja o bóveda
  // física. Sus procedimientos propios terminan la custodia y retiran o
  // trasladan primero la asignación, manteniendo su auditoría.
  const incompatible = await client.query(
    `SELECT 1 FROM (
       SELECT branch_id, effective_from, effective_until, 'CASHIER'::text AS function_code
         FROM cash_register_assignments WHERE tenant_id=$1 AND cashier_user_id=$2 AND status='ACTIVE'
       UNION ALL
       SELECT branch_id, effective_from, effective_until, 'CASH_OFFICER'::text AS function_code
         FROM cash_officer_assignments WHERE tenant_id=$1 AND officer_user_id=$2 AND status='ACTIVE'
     ) a
     WHERE a.function_code<>$3 OR a.branch_id IS DISTINCT FROM $4::uuid
        OR a.effective_from<$5::date
        OR ($6::date IS NOT NULL AND (a.effective_until IS NULL OR a.effective_until>$6::date))
     LIMIT 1`,
    [input.tenantId,input.userId,input.functionCode,input.branchId ?? null,
      input.effectiveFrom,input.effectiveUntil ?? null]
  );
  if (incompatible.rowCount) {
    throw new OperationalFunctionError('CASH_OPERATIONAL_ASSIGNMENT_PENDING',
      'Termina las jornadas y custodias pendientes y retira o traslada su asignación desde Caja antes de cambiar la función operativa.',409);
  }

  if (current) {
    await client.query(
      `UPDATE operational_function_assignments
          SET status = 'INACTIVE', effective_until = LEAST(COALESCE(effective_until, $3::date), $3::date),
              ended_by = $4, ended_at = CURRENT_TIMESTAMP, ended_reason = $5
        WHERE id = $1 AND tenant_id = $2`,
      [current.id, input.tenantId, input.effectiveFrom, input.actorId,
        `Cambio de función a ${input.functionCode}: ${input.reason}`]
    );
  }
  try {
    const assignment = await assign(client, input);
    return { assignment, previousFunction: current?.functionCode ?? 'GENERAL', idempotent: false };
  } catch (error: any) {
    if (error?.code === '23P01') {
      throw new OperationalFunctionError(
        'OPERATIONAL_FUNCTION_OVERLAP',
        'Ya existe una función operativa vigente que se solapa con esta vigencia.',
        409
      );
    }
    throw error;
  }
}

export async function finish(
  client: PoolClient,
  input: { tenantId: string; userId: string; functionCode: OperationalFunctionCode; actorId: string; reason: string }
) {
  const result = await client.query(
    `UPDATE operational_function_assignments
        SET status = 'INACTIVE', effective_until = COALESCE(effective_until, CURRENT_DATE),
            ended_by = $4, ended_at = CURRENT_TIMESTAMP, ended_reason = $5
      WHERE tenant_id = $1 AND user_id = $2 AND function_code = $3 AND status = 'ACTIVE'
      RETURNING id`,
    [input.tenantId, input.userId, input.functionCode, input.actorId, input.reason]
  );
  await client.query(
    `UPDATE memberships SET operational_type = 'GENERAL'
      WHERE tenant_id = $1 AND user_id = $2`,
    [input.tenantId, input.userId]
  );
  if (result.rowCount) {
    await assign(client, {
      tenantId: input.tenantId, userId: input.userId, functionCode: 'GENERAL',
      effectiveFrom: new Date().toISOString().slice(0, 10), reason: 'Función general tras finalizar: ' + input.reason,
      actorId: input.actorId
    });
  }
  return result.rowCount ?? 0;
}

export async function identityCode(client: PoolClient, tenantId: string, userId: string) {
  const result = await client.query<{ cashierCode: string }>(
    `SELECT cashier_code AS "cashierCode" FROM cashier_identities_132 WHERE tenant_id = $1 AND user_id = $2`,
    [tenantId, userId]
  );
  return result.rows[0]?.cashierCode ?? null;
}
