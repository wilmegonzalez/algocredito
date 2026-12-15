import type { PoolClient } from 'pg';
import { repository } from '../../core/database/repository.js';

export const branchesRepository = repository;

export async function activeAuthorizedBranchContext(
  client: PoolClient,
  input: {
    tenantId: string;
    userId: string;
    viewAll: boolean;
  }
) {
  const result = await client.query(
    `SELECT branch.id, branch.code, branch.name,
            branch.is_main AS "isMain",
            -- La moneda viaja con la sucursal para que ningún formulario
            -- tenga que preguntarla por separado.
            branch.currency,
            COALESCE(assignment.is_primary, false) AS "isPrimary"
     FROM branches AS branch
     LEFT JOIN user_branch_assignments AS assignment
       ON assignment.tenant_id = branch.tenant_id
      AND assignment.branch_id = branch.id
      AND assignment.user_id = $2
      AND assignment.revoked_at IS NULL
     WHERE branch.tenant_id = $1
       AND branch.status = 'ACTIVE'
       AND branch.archived_at IS NULL
       AND ($3::boolean = true OR assignment.id IS NOT NULL)
     ORDER BY branch.is_main DESC, assignment.is_primary DESC, lower(branch.name)`,
    [input.tenantId, input.userId, input.viewAll]
  );
  return result.rows as Array<{
    id: string;
    code: string;
    name: string;
    isMain: boolean;
    currency: string;
    isPrimary: boolean;
  }>;
}

export async function authorizedBranches(
  client: PoolClient,
  input: {
    tenantId: string;
    userId: string;
    viewAll: boolean;
    includeArchived?: boolean;
    page?: number;
    limit?: number;
  }
) {
  const page = input.page ?? 1;
  const limit = input.limit ?? 100;
  const result = await client.query(
    `SELECT branch.id, branch.code, branch.name, branch.description,
            branch.is_main AS "isMain", branch.status,
            branch.phone, branch.email, branch.address,
            branch.province, branch.municipality, branch.sector,
            branch.latitude::text, branch.longitude::text,
            branch.currency, branch.timezone,
            branch.created_by AS "createdBy",
            branch.created_at AS "createdAt",
            branch.updated_at AS "updatedAt",
            branch.archived_at AS "archivedAt",
            COALESCE(assignment.is_primary, false) AS "isPrimary",
            COUNT(*) OVER()::int AS total
     FROM branches AS branch
     LEFT JOIN user_branch_assignments AS assignment
       ON assignment.tenant_id = branch.tenant_id
      AND assignment.branch_id = branch.id
      AND assignment.user_id = $2
      AND assignment.revoked_at IS NULL
     WHERE branch.tenant_id = $1
       AND ($3::boolean = true OR branch.status <> 'ARCHIVED')
       AND ($4::boolean = true OR assignment.id IS NOT NULL)
     ORDER BY branch.is_main DESC, lower(branch.name), branch.created_at
     LIMIT $5 OFFSET $6`,
    [
      input.tenantId,
      input.userId,
      input.includeArchived ?? false,
      input.viewAll,
      limit,
      (page - 1) * limit
    ]
  );
  return result.rows;
}

export async function branchById(
  client: PoolClient,
  tenantId: string,
  branchId: string,
  lock = false
) {
  const result = await client.query(
    `SELECT id, tenant_id, code, name, description,
            is_main, status, phone, email, address,
            province, municipality, sector, latitude, longitude,
            timezone, archived_at, created_by, created_at, updated_at
     FROM branches
     WHERE tenant_id = $1 AND id = $2
     ${lock ? 'FOR UPDATE' : ''}`,
    [tenantId, branchId]
  );
  return result.rows[0] ?? null;
}

export async function activeBranchesByIds(
  client: PoolClient,
  tenantId: string,
  branchIds: string[]
) {
  const result = await client.query(
    `SELECT id, code, name, is_main
     FROM branches
     WHERE tenant_id = $1
       AND id = ANY($2::uuid[])
       AND status = 'ACTIVE'
       AND archived_at IS NULL`,
    [tenantId, branchIds]
  );
  return result.rows;
}

export async function createBranch(
  client: PoolClient,
  input: Record<string, unknown> & {
    tenantId: string;
    createdBy: string;
  }
) {
  const result = await client.query(
    `INSERT INTO branches (
       tenant_id, code, name, description, is_main, status,
       phone, email, address, province, municipality, sector,
       latitude, longitude, currency, timezone, created_by
     ) VALUES (
       $1,$2,$3,$4,false,'ACTIVE',$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15
     )
     RETURNING id, code, name, description, is_main AS "isMain", status,
               phone, email, address, province, municipality, sector,
               latitude::text, longitude::text, currency, timezone,
               created_at AS "createdAt", updated_at AS "updatedAt"`,
    [
      input.tenantId,
      input.code,
      input.name,
      input.description,
      input.phone,
      input.email,
      input.address,
      input.province,
      input.municipality,
      input.sector,
      input.latitude,
      input.longitude,
      // Sin moneda explícita el trigger de PostgreSQL la hereda de la empresa.
      input.currency ?? null,
      input.timezone,
      input.createdBy
    ]
  );
  return result.rows[0];
}

export async function updateBranch(
  client: PoolClient,
  tenantId: string,
  branchId: string,
  input: Record<string, unknown>
) {
  const result = await client.query(
    `UPDATE branches
     SET code = COALESCE($3, code),
         name = COALESCE($4, name),
         description = CASE WHEN $5::boolean THEN $6 ELSE description END,
         phone = CASE WHEN $7::boolean THEN $8 ELSE phone END,
         email = CASE WHEN $9::boolean THEN $10 ELSE email END,
         address = CASE WHEN $11::boolean THEN $12 ELSE address END,
         province = CASE WHEN $13::boolean THEN $14 ELSE province END,
         municipality = CASE WHEN $15::boolean THEN $16 ELSE municipality END,
         sector = CASE WHEN $17::boolean THEN $18 ELSE sector END,
         latitude = CASE WHEN $19::boolean THEN $20 ELSE latitude END,
         longitude = CASE WHEN $21::boolean THEN $22 ELSE longitude END,
         currency = COALESCE($23, currency),
         timezone = COALESCE($24, timezone)
     WHERE tenant_id = $1 AND id = $2
     RETURNING id, code, name, description, is_main AS "isMain", status,
               phone, email, address, province, municipality, sector,
               latitude::text, longitude::text, currency, timezone,
               created_at AS "createdAt", updated_at AS "updatedAt"`,
    [
      tenantId,
      branchId,
      input.code ?? null,
      input.name ?? null,
      Object.hasOwn(input, 'description'),
      input.description ?? null,
      Object.hasOwn(input, 'phone'),
      input.phone ?? null,
      Object.hasOwn(input, 'email'),
      input.email ?? null,
      Object.hasOwn(input, 'address'),
      input.address ?? null,
      Object.hasOwn(input, 'province'),
      input.province ?? null,
      Object.hasOwn(input, 'municipality'),
      input.municipality ?? null,
      Object.hasOwn(input, 'sector'),
      input.sector ?? null,
      Object.hasOwn(input, 'latitude'),
      input.latitude ?? null,
      Object.hasOwn(input, 'longitude'),
      input.longitude ?? null,
      input.currency ?? null,
      input.timezone ?? null
    ]
  );
  return result.rows[0] ?? null;
}

export async function setBranchStatus(
  client: PoolClient,
  tenantId: string,
  branchId: string,
  status: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED'
) {
  const result = await client.query(
    `UPDATE branches
     SET status = $3,
         archived_at = CASE WHEN $3 = 'ARCHIVED' THEN CURRENT_TIMESTAMP ELSE NULL END
     WHERE tenant_id = $1 AND id = $2
     RETURNING id, code, name, is_main AS "isMain", status,
               archived_at AS "archivedAt", updated_at AS "updatedAt"`,
    [tenantId, branchId, status]
  );
  return result.rows[0] ?? null;
}

export async function usersDependingExclusivelyOnBranch(
  client: PoolClient,
  tenantId: string,
  branchId: string
): Promise<number> {
  const result = await client.query(
    `SELECT COUNT(*)::int AS total
     FROM memberships AS membership
     WHERE membership.tenant_id = $1
       AND membership.is_active = true
       AND NOT membership_is_owner_237(membership.tenant_id,membership.id)
       AND EXISTS (
         SELECT 1
         FROM user_branch_assignments AS assignment
         WHERE assignment.tenant_id = membership.tenant_id
           AND assignment.user_id = membership.user_id
           AND assignment.branch_id = $2
           AND assignment.revoked_at IS NULL
       )
       AND NOT EXISTS (
         SELECT 1
         FROM user_branch_assignments AS other_assignment
         JOIN branches AS other_branch
           ON other_branch.tenant_id = other_assignment.tenant_id
          AND other_branch.id = other_assignment.branch_id
         WHERE other_assignment.tenant_id = membership.tenant_id
           AND other_assignment.user_id = membership.user_id
           AND other_assignment.branch_id <> $2
           AND other_assignment.revoked_at IS NULL
           AND other_branch.status = 'ACTIVE'
           AND other_branch.archived_at IS NULL
       )`,
    [tenantId, branchId]
  );
  return Number(result.rows[0]?.total ?? 0);
}

export async function makeMainBranch(
  client: PoolClient,
  tenantId: string,
  branchId: string
) {
  await client.query(
    `SELECT id FROM branches WHERE tenant_id = $1 FOR UPDATE`,
    [tenantId]
  );
  await client.query(
    `UPDATE branches SET is_main = false
     WHERE tenant_id = $1 AND is_main = true`,
    [tenantId]
  );
  const result = await client.query(
    `UPDATE branches SET is_main = true
     WHERE tenant_id = $1 AND id = $2
       AND status = 'ACTIVE' AND archived_at IS NULL
     RETURNING id, code, name, is_main AS "isMain", status`,
    [tenantId, branchId]
  );
  return result.rows[0] ?? null;
}

export async function mainBranchForUpdate(
  client: PoolClient,
  tenantId: string
) {
  const result = await client.query(
    `SELECT id, code, name
     FROM branches
     WHERE tenant_id = $1 AND is_main = true
     FOR UPDATE`,
    [tenantId]
  );
  return result.rows[0] ?? null;
}

export async function membershipById(
  client: PoolClient,
  tenantId: string,
  membershipId: string,
  lock = false
) {
  const result = await client.query(
    `SELECT membership.id, membership.user_id, membership.role,
            membership.is_active, role.code AS role_code,
            account.name, account.email
     FROM memberships AS membership
     JOIN roles AS role
       ON role.tenant_id = membership.tenant_id
      AND role.id = membership.role_id
     JOIN users AS account ON account.id = membership.user_id
     WHERE membership.tenant_id = $1 AND membership.id = $2
     ${lock ? 'FOR UPDATE OF membership' : ''}`,
    [tenantId, membershipId]
  );
  return result.rows[0] ?? null;
}

export async function userAssignments(
  client: PoolClient,
  tenantId: string,
  userId: string,
  includeRevoked = false
) {
  const result = await client.query(
    `SELECT assignment.id, assignment.branch_id AS "branchId",
            branch.code AS "branchCode", branch.name AS "branchName",
            assignment.is_primary AS "isPrimary",
            assignment.assigned_by AS "assignedBy",
            assignment.assigned_at AS "assignedAt",
            assignment.revoked_by AS "revokedBy",
            assignment.revoked_at AS "revokedAt",
            assignment.revoke_reason AS "revokeReason"
     FROM user_branch_assignments AS assignment
     JOIN branches AS branch
       ON branch.tenant_id = assignment.tenant_id
      AND branch.id = assignment.branch_id
     WHERE assignment.tenant_id = $1
       AND assignment.user_id = $2
       AND ($3::boolean = true OR assignment.revoked_at IS NULL)
     ORDER BY assignment.revoked_at NULLS FIRST,
              assignment.is_primary DESC, assignment.assigned_at DESC`,
    [tenantId, userId, includeRevoked]
  );
  return result.rows;
}

export async function replaceUserAssignments(
  client: PoolClient,
  input: {
    tenantId: string;
    userId: string;
    branchIds: string[];
    primaryBranchId: string;
    actorId: string;
    reason: string;
  }
) {
  await client.query(
    `UPDATE user_branch_assignments
     SET is_primary = false
     WHERE tenant_id = $1 AND user_id = $2 AND revoked_at IS NULL`,
    [input.tenantId, input.userId]
  );
  await client.query(
    `UPDATE user_branch_assignments
     SET revoked_at = CURRENT_TIMESTAMP,
         revoked_by = $3,
         revoke_reason = $4,
         is_primary = false
     WHERE tenant_id = $1
       AND user_id = $2
       AND revoked_at IS NULL
       AND NOT (branch_id = ANY($5::uuid[]))`,
    [
      input.tenantId,
      input.userId,
      input.actorId,
      input.reason,
      input.branchIds
    ]
  );

  for (const branchId of input.branchIds) {
    const existing = await client.query(
      `SELECT id
       FROM user_branch_assignments
       WHERE tenant_id = $1 AND user_id = $2
         AND branch_id = $3 AND revoked_at IS NULL
       FOR UPDATE`,
      [input.tenantId, input.userId, branchId]
    );
    if (existing.rowCount) {
      await client.query(
        `UPDATE user_branch_assignments
         SET is_primary = $4
         WHERE tenant_id = $1 AND user_id = $2 AND branch_id = $3
           AND revoked_at IS NULL`,
        [
          input.tenantId,
          input.userId,
          branchId,
          branchId === input.primaryBranchId
        ]
      );
    } else {
      await client.query(
        `INSERT INTO user_branch_assignments (
           tenant_id, user_id, branch_id, is_primary, assigned_by
         ) VALUES ($1,$2,$3,$4,$5)`,
        [
          input.tenantId,
          input.userId,
          branchId,
          branchId === input.primaryBranchId,
          input.actorId
        ]
      );
    }
  }
  return userAssignments(client, input.tenantId, input.userId);
}

export async function operationalDate(
  client: PoolClient,
  tenantId: string
): Promise<string> {
  const result = await client.query(
    `SELECT (CURRENT_TIMESTAMP AT TIME ZONE timezone)::date::text AS value
     FROM organizations WHERE id = $1`,
    [tenantId]
  );
  return result.rows[0].value;
}

export async function transferClient(
  client: PoolClient,
  input: {
    tenantId: string;
    clientId: string;
    newBranchId: string;
    actorId: string;
    reason: string;
    effectiveDate: string;
  }
) {
  const current = await client.query(
    `SELECT id, origin_branch_id, servicing_branch_id
     FROM clients
     WHERE tenant_id = $1 AND id = $2
     FOR UPDATE`,
    [input.tenantId, input.clientId]
  );
  if (!current.rowCount) return null;
  const previousBranchId = current.rows[0].servicing_branch_id;
  if (previousBranchId === input.newBranchId) {
    return { unchanged: true, previousBranchId };
  }
  await client.query(
    `UPDATE clients
     SET servicing_branch_id = $3
     WHERE tenant_id = $1 AND id = $2`,
    [input.tenantId, input.clientId, input.newBranchId]
  );
  const history = await client.query(
    `INSERT INTO client_branch_transfers (
       tenant_id, client_id, previous_branch_id, new_branch_id,
       effective_date, reason, transferred_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7)
     RETURNING id, previous_branch_id AS "previousBranchId",
               new_branch_id AS "newBranchId",
               effective_date::text AS "effectiveDate",
               reason, transferred_by AS "transferredBy",
               created_at AS "createdAt"`,
    [
      input.tenantId,
      input.clientId,
      previousBranchId,
      input.newBranchId,
      input.effectiveDate,
      input.reason,
      input.actorId
    ]
  );
  return history.rows[0];
}

export async function transferLoan(
  client: PoolClient,
  input: {
    tenantId: string;
    loanId: string;
    newBranchId: string;
    actorId: string;
    reason: string;
    effectiveDate: string;
  }
) {
  const current = await client.query(
    `SELECT id, origin_branch_id, servicing_branch_id
     FROM loans
     WHERE tenant_id = $1 AND id = $2
     FOR UPDATE`,
    [input.tenantId, input.loanId]
  );
  if (!current.rowCount) return null;
  const previousBranchId = current.rows[0].servicing_branch_id;
  if (previousBranchId === input.newBranchId) {
    return { unchanged: true, previousBranchId };
  }
  await client.query(
    `UPDATE loans
     SET servicing_branch_id = $3
     WHERE tenant_id = $1 AND id = $2`,
    [input.tenantId, input.loanId, input.newBranchId]
  );
  const history = await client.query(
    `INSERT INTO loan_branch_transfers (
       tenant_id, loan_id, previous_branch_id, new_branch_id,
       effective_date, reason, transferred_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7)
     RETURNING id, previous_branch_id AS "previousBranchId",
               new_branch_id AS "newBranchId",
               effective_date::text AS "effectiveDate",
               reason, transferred_by AS "transferredBy",
               created_at AS "createdAt"`,
    [
      input.tenantId,
      input.loanId,
      previousBranchId,
      input.newBranchId,
      input.effectiveDate,
      input.reason,
      input.actorId
    ]
  );
  return history.rows[0];
}

export async function transferHistory(
  client: PoolClient,
  tenantId: string,
  entity: 'client' | 'loan',
  entityId: string
) {
  const table = entity === 'client'
    ? 'client_branch_transfers'
    : 'loan_branch_transfers';
  const column = entity === 'client' ? 'client_id' : 'loan_id';
  const entityTable = entity === 'client' ? 'clients' : 'loans';
  const result = await client.query(
    `SELECT transfer.id,
            transfer.previous_branch_id AS "previousBranchId",
            previous.name AS "previousBranchName",
            transfer.new_branch_id AS "newBranchId",
            current.name AS "newBranchName",
            transfer.effective_date::text AS "effectiveDate",
            transfer.reason,
            transfer.transferred_by AS "transferredBy",
            actor.name AS "transferredByName",
            transfer.created_at AS "createdAt"
     FROM ${table} AS transfer
     JOIN branches AS previous
       ON previous.tenant_id = transfer.tenant_id
      AND previous.id = transfer.previous_branch_id
     JOIN branches AS current
       ON current.tenant_id = transfer.tenant_id
      AND current.id = transfer.new_branch_id
     JOIN users AS actor ON actor.id = transfer.transferred_by
     JOIN ${entityTable} AS scoped_entity
       ON scoped_entity.tenant_id = transfer.tenant_id
      AND scoped_entity.id = transfer.${column}
     WHERE transfer.tenant_id = $1 AND transfer.${column} = $2
     ORDER BY transfer.effective_date DESC, transfer.created_at DESC`,
    [tenantId, entityId]
  );
  return result.rows;
}

export async function branchMetrics(
  client: PoolClient,
  tenantId: string,
  branchId: string | null,
  page?: { limit: number; offset: number }
) {
  const result = await client.query(
    `SELECT branch.id, branch.code, branch.name, branch.is_main AS "isMain",
            ${page ? 'COUNT(*) OVER()::int AS "totalCount",' : ''}
            COUNT(DISTINCT client.id)::int AS "clientCount",
            COUNT(DISTINCT loan.id)::int AS "loanCount",
            COUNT(DISTINCT loan.id) FILTER (
              WHERE loan.status::text IN ('DISBURSED','ACTIVE')
            )::int AS "activeLoanCount",
            COALESCE(jsonb_agg(DISTINCT jsonb_build_object(
              'currency', payment_totals.currency,
              'amount', payment_totals.amount
            )) FILTER (WHERE payment_totals.currency IS NOT NULL), '[]'::jsonb)
              AS "collectionsByCurrency"
     FROM branches AS branch
     LEFT JOIN clients AS client
       ON client.tenant_id = branch.tenant_id
      AND client.servicing_branch_id = branch.id
     LEFT JOIN loans AS loan
       ON loan.tenant_id = branch.tenant_id
      AND loan.servicing_branch_id = branch.id
     LEFT JOIN (
       SELECT collection_branch_id, currency, SUM(amount)::text AS amount
       FROM payments
       WHERE tenant_id = $1 AND status = 'CONFIRMED'
       GROUP BY collection_branch_id, currency
     ) AS payment_totals
       ON payment_totals.collection_branch_id = branch.id
     WHERE branch.tenant_id = $1
       AND ($2::uuid IS NULL OR branch.id = $2)
       AND branch.status <> 'ARCHIVED'
     GROUP BY branch.id
     ORDER BY branch.is_main DESC, lower(branch.name), branch.id
     ${page ? 'LIMIT $3 OFFSET $4' : ''}`,
    page ? [tenantId, branchId, page.limit, page.offset] : [tenantId, branchId]
  );
  return result.rows;
}
