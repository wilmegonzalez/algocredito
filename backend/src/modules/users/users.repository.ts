import type { PoolClient } from 'pg';
import { repository } from '../../core/database/repository.js';

export const usersRepository = repository;

/**
 * Roles asignados a una membresía. La relación es muchos-a-muchos: el rol
 * principal (memberships.role_id) queda marcado con is_primary y es el que
 * identifica la sesión; los demás suman permisos sin sustituirlo.
 */
export async function membershipRoles(
  client: PoolClient,
  tenantId: string,
  membershipId: string
) {
  const result = await client.query(
    `SELECT link.role_id AS "roleId", link.is_primary AS "isPrimary",
            role.code AS "roleCode", role.name AS "roleName",
            role.permissions
     FROM membership_roles AS link
     JOIN roles AS role
       ON role.tenant_id = link.tenant_id AND role.id = link.role_id
     WHERE link.tenant_id = $1 AND link.membership_id = $2
     ORDER BY link.is_primary DESC, role.name`,
    [tenantId, membershipId]
  );
  return result.rows;
}

export async function effectivePermissions(
  client: PoolClient,
  tenantId: string,
  membershipId: string
): Promise<string[]> {
  const result = await client.query(
    `SELECT membership_effective_permissions_058($1, $2) AS permissions`,
    [tenantId, membershipId]
  );
  return (result.rows[0]?.permissions ?? []) as string[];
}

/**
 * Reemplaza el conjunto de roles adicionales conservando el principal. No
 * borra el rol principal aunque no venga en la lista: ese cambia solo por
 * `roleId`.
 */
export async function replaceAdditionalRoles(
  client: PoolClient,
  input: {
    tenantId: string;
    membershipId: string;
    userId: string;
    primaryRoleId: string;
    roleIds: string[];
    actorId: string;
  }
) {
  await client.query(
    `DELETE FROM membership_roles
     WHERE tenant_id = $1 AND membership_id = $2
       AND is_primary = false
       AND role_id <> ALL($3::uuid[])`,
    [input.tenantId, input.membershipId, input.roleIds]
  );
  for (const roleId of input.roleIds) {
    if (roleId === input.primaryRoleId) continue;
    await client.query(
      `INSERT INTO membership_roles (
         tenant_id, membership_id, user_id, role_id, is_primary, assigned_by
       ) VALUES ($1,$2,$3,$4,false,$5)
       ON CONFLICT (tenant_id, membership_id, role_id) DO NOTHING`,
      [input.tenantId, input.membershipId, input.userId, roleId, input.actorId]
    );
  }
}

/**
 * Fila canónica de un usuario.
 *
 * Es **una sola** consulta, usada tanto por el listado como por la respuesta
 * de guardado. Antes el guardado devolvía una proyección corta sin
 * sucursales, funciones operativas, roles ni estado de Caja; el frontend
 * sustituía la fila con esa respuesta y esos datos desaparecían de la
 * pantalla hasta recargar el navegador. Compartir la consulta hace que ese
 * desajuste no pueda volver: si el listado necesita un campo, el guardado lo
 * devuelve por construcción.
 */
const TEAM_MEMBER_QUERY = `
  SELECT m.id, u.id AS "userId", u.name,
         COALESCE(u.given_name, u.name) AS "firstName",
         COALESCE(u.family_name, '') AS "lastName",
         u.username, u.email,
         (u.is_active AND m.is_active) AS "isActive",
         m.role, m.role_id AS "roleId", r.code AS "roleCode",
         r.name AS "roleName",
         membership_effective_permissions_058(m.tenant_id, m.id) AS permissions,
         COALESCE(operational_function.function_code, m.operational_type, 'GENERAL') AS "operationalType",
         cashier_identity.cashier_code AS "cashierCode",
         -- Roles asignados (muchos-a-muchos). El principal va primero; los
         -- permisos efectivos son la unión de todos.
         COALESCE((
           SELECT json_agg(json_build_object(
                    'roleId', link.role_id,
                    'roleCode', linked_role.code,
                    'roleName', linked_role.name,
                    'isPrimary', link.is_primary
                  ) ORDER BY link.is_primary DESC, linked_role.name)
           FROM membership_roles AS link
           JOIN roles AS linked_role
             ON linked_role.tenant_id = link.tenant_id
            AND linked_role.id = link.role_id
           WHERE link.tenant_id = m.tenant_id
             AND link.membership_id = m.id
         ), '[]'::json) AS "roles",
         membership_effective_permissions_058(m.tenant_id, m.id)
           AS "effectivePermissions",
         -- Sucursales autorizadas: la principal y las demás, por separado.
         primary_branch.branch_id AS "primaryBranchId",
         primary_branch.branch_name AS "primaryBranchName",
         COALESCE(other_branches.branches, '[]'::json) AS "branches",
         -- Estado operativo en Caja: sucursal y asignación vigente. Nunca se
         -- deduce del rol ni de los permisos.
         cashier_assignment.branch_id AS "cashBranchId",
         cashier_branch.name AS "cashBranchName",
         cashier_assignment.vault_id AS "cashVaultId",
         cashier_assignment.cash_register_id AS "cashRegisterId",
         cashier_assignment.status AS "cashierStatus",
         officer_assignment.branch_id AS "officerBranchId",
         officer_branch.name AS "officerBranchName",
         officer_assignment.vault_id AS "officerVaultId",
         officer_assignment.status AS "officerStatus",
         -- Función operativa de negocio: asignación explícita, nunca un rol.
         business_officer.status AS "businessOfficerStatus",
         business_officer.effective_from::text AS "businessOfficerFrom",
         business_officer.effective_until::text AS "businessOfficerUntil",
         portfolio.clients AS "assignedClients",
         portfolio.active_loans AS "assignedActiveLoans",
         -- Secuencias del cajero: se muestran junto al resto del estado.
         sequences.prefix_income AS "incomeSequencePrefix",
         sequences.next_income_value AS "incomeSequenceNext",
         sequences.prefix_egress AS "egressSequencePrefix",
         sequences.next_egress_value AS "egressSequenceNext",
         sequences.income_status AS "incomeSequenceStatus",
         sequences.egress_status AS "egressSequenceStatus",
         cash_session.id AS "cashSessionId",
         cash_session.status AS "cashSessionStatus",
         u.must_change_password AS "mustChangePassword",
         m.mfa_enabled AS "mfaEnabled",
         m.mfa_enabled_at AS "mfaEnabledAt",
         m.access_schedule_id AS "accessScheduleId",
         assigned_schedule.name AS "accessScheduleName",
         default_schedule.name AS "defaultAccessScheduleName",
         m.bypass_schedule_restrictions AS "bypassScheduleRestrictions",
         m.created_at AS "createdAt"
    FROM memberships m
    JOIN users u ON u.id = m.user_id
    JOIN roles r ON r.id = m.role_id AND r.tenant_id = m.tenant_id
    JOIN organizations o ON o.id = m.tenant_id
    LEFT JOIN LATERAL (
      SELECT assignment.function_code
      FROM operational_function_assignments AS assignment
      WHERE assignment.tenant_id = m.tenant_id
        AND assignment.user_id = m.user_id
        AND assignment.status = 'ACTIVE'
        AND assignment.effective_from <= CURRENT_DATE
        AND (assignment.effective_until IS NULL OR assignment.effective_until >= CURRENT_DATE)
      ORDER BY assignment.effective_from DESC, assignment.assigned_at DESC
      LIMIT 1
    ) AS operational_function ON true
    LEFT JOIN cashier_identities_132 AS cashier_identity
      ON cashier_identity.tenant_id = m.tenant_id AND cashier_identity.user_id = m.user_id
    LEFT JOIN access_schedules assigned_schedule
      ON assigned_schedule.tenant_id = m.tenant_id
     AND assigned_schedule.id = m.access_schedule_id
    LEFT JOIN access_schedules default_schedule
      ON default_schedule.tenant_id = o.id
     AND default_schedule.id = o.default_access_schedule_id
    LEFT JOIN LATERAL (
      SELECT link.branch_id, branch.name AS branch_name
      FROM user_branch_assignments AS link
      JOIN branches AS branch
        ON branch.tenant_id = link.tenant_id AND branch.id = link.branch_id
      WHERE link.tenant_id = m.tenant_id AND link.user_id = m.user_id
        AND link.revoked_at IS NULL AND link.is_primary = true
      LIMIT 1
    ) AS primary_branch ON true
    LEFT JOIN LATERAL (
      SELECT json_agg(json_build_object(
               'branchId', branch.id,
               'branchName', branch.name,
               'isPrimary', link.is_primary
             ) ORDER BY link.is_primary DESC, branch.name) AS branches
      FROM user_branch_assignments AS link
      JOIN branches AS branch
        ON branch.tenant_id = link.tenant_id AND branch.id = link.branch_id
      WHERE link.tenant_id = m.tenant_id AND link.user_id = m.user_id
        AND link.revoked_at IS NULL
    ) AS other_branches ON true
    LEFT JOIN LATERAL (
      SELECT assignment.branch_id, assignment.vault_id,
             assignment.cash_register_id, assignment.status
      FROM cash_register_assignments AS assignment
      WHERE assignment.tenant_id = m.tenant_id
        AND assignment.cashier_user_id = m.user_id
      ORDER BY assignment.status = 'ACTIVE' DESC,
               assignment.assigned_at DESC
      LIMIT 1
    ) AS cashier_assignment ON true
    LEFT JOIN branches AS cashier_branch
      ON cashier_branch.tenant_id = m.tenant_id
     AND cashier_branch.id = cashier_assignment.branch_id
    LEFT JOIN LATERAL (
      SELECT assignment.branch_id, assignment.vault_id, assignment.status
      FROM cash_officer_assignments AS assignment
      WHERE assignment.tenant_id = m.tenant_id
        AND assignment.officer_user_id = m.user_id
      ORDER BY assignment.status = 'ACTIVE' DESC,
               assignment.assigned_at DESC
      LIMIT 1
    ) AS officer_assignment ON true
    LEFT JOIN branches AS officer_branch
      ON officer_branch.tenant_id = m.tenant_id
     AND officer_branch.id = officer_assignment.branch_id
    LEFT JOIN LATERAL (
      SELECT assignment.status, assignment.effective_from, assignment.effective_until
      FROM business_officer_assignments AS assignment
      WHERE assignment.tenant_id = m.tenant_id
        AND assignment.officer_user_id = m.user_id
        AND assignment.status = 'ACTIVE'
      LIMIT 1
    ) AS business_officer ON true
    LEFT JOIN LATERAL (
      SELECT
        (SELECT COUNT(*)::int FROM clients
          WHERE tenant_id = m.tenant_id AND assigned_to = m.user_id
            AND is_archived = false) AS clients,
        (SELECT COUNT(*)::int FROM loans
          WHERE tenant_id = m.tenant_id AND assigned_to = m.user_id
            AND status::text NOT IN ('PAID', 'REJECTED', 'CANCELED')) AS active_loans
    ) AS portfolio ON true
    LEFT JOIN cash_cashier_sequences AS sequences
      ON sequences.tenant_id = m.tenant_id
     AND sequences.cashier_user_id = m.user_id
    LEFT JOIN LATERAL (
      SELECT session.id, session.status
      FROM cash_sessions AS session
      WHERE session.tenant_id = m.tenant_id
        -- La jornada la responde responsible_user_id. En cash_sessions no
        -- existe ninguna columna cashier_user_id.
        AND session.responsible_user_id = m.user_id
        AND session.status NOT IN ('CLOSED', 'CANCELLED')
      ORDER BY session.opened_at DESC
      LIMIT 1
    ) AS cash_session ON true
   WHERE m.tenant_id = $1
     AND ($2::uuid IS NULL OR m.id = $2)
   ORDER BY m.created_at`;

/**
 * Proyección de continuidad para el directorio y el CRUD básico.
 *
 * El censo completo incorpora módulos opcionales (Caja, sucursales,
 * horarios y cartera). Una instancia que esté terminando una migración no
 * debe dejar al OWNER sin poder administrar usuarios porque uno de esos
 * módulos todavía no tenga una tabla o columna. Esta consulta usa únicamente
 * identidad, membresía y RBAC; conserva aislamiento tenant y nunca sustituye
 * las reglas de autorización del endpoint.
 */
const TEAM_MEMBER_COMPATIBILITY_QUERY = `
  SELECT m.id, u.id AS "userId", u.name,
         u.name AS "firstName", ''::text AS "lastName",
         u.username, u.email,
         (u.is_active AND m.is_active) AS "isActive",
         m.role, m.role_id AS "roleId", r.code AS "roleCode",
         r.name AS "roleName",
         COALESCE(m.operational_type, 'GENERAL') AS "operationalType",
         COALESCE((
           SELECT json_agg(json_build_object(
                    'roleId', link.role_id,
                    'roleCode', linked_role.code,
                    'roleName', linked_role.name,
                    'isPrimary', link.is_primary
                  ) ORDER BY link.is_primary DESC, linked_role.name)
             FROM membership_roles AS link
             JOIN roles AS linked_role
               ON linked_role.tenant_id = link.tenant_id
              AND linked_role.id = link.role_id
            WHERE link.tenant_id = m.tenant_id
              AND link.membership_id = m.id
         ), json_build_array(json_build_object(
              'roleId', r.id,
              'roleCode', r.code,
              'roleName', r.name,
              'isPrimary', true
            ))) AS roles,
         COALESCE((
           SELECT array_agg(DISTINCT granted.permission)
           FROM membership_roles AS permission_link
           JOIN roles AS permission_role
             ON permission_role.tenant_id = permission_link.tenant_id
            AND permission_role.id = permission_link.role_id
           CROSS JOIN LATERAL unnest(permission_role.permissions)
             AS granted(permission)
           WHERE permission_link.tenant_id = m.tenant_id
             AND permission_link.membership_id = m.id
         ), r.permissions) AS permissions,
         COALESCE((
           SELECT array_agg(DISTINCT granted.permission)
           FROM membership_roles AS permission_link
           JOIN roles AS permission_role
             ON permission_role.tenant_id = permission_link.tenant_id
            AND permission_role.id = permission_link.role_id
           CROSS JOIN LATERAL unnest(permission_role.permissions)
             AS granted(permission)
           WHERE permission_link.tenant_id = m.tenant_id
             AND permission_link.membership_id = m.id
         ), r.permissions) AS "effectivePermissions",
         0::int AS "assignedClients",
         0::int AS "assignedActiveLoans",
         u.must_change_password AS "mustChangePassword",
         m.mfa_enabled AS "mfaEnabled",
         m.created_at AS "createdAt"
    FROM memberships AS m
    JOIN users AS u ON u.id = m.user_id
    JOIN roles AS r ON r.id = m.role_id AND r.tenant_id = m.tenant_id
   WHERE m.tenant_id = $1
     AND ($2::uuid IS NULL OR m.id = $2)
   ORDER BY m.created_at`;

const TEAM_SCHEMA_COMPATIBILITY_CODES = new Set([
  '42P01', // undefined_table
  '42703', // undefined_column
  '42883' // undefined_function
]);

export function isTeamSchemaCompatibilityError(error: unknown): boolean {
  return Boolean(
    error
    && typeof error === 'object'
    && TEAM_SCHEMA_COMPATIBILITY_CODES.has(
      String((error as { code?: unknown }).code ?? '')
    )
  );
}

export async function teamMembers(
  client: PoolClient,
  tenantId: string,
  membershipId: string | null = null
) {
  // Una consulta SQL fallida deja la transacción en estado abortado. El
  // savepoint permite recuperar solo este intento y ejecutar la proyección
  // de continuidad dentro del mismo contexto RLS/tenant.
  await client.query('SAVEPOINT team_member_full_projection');
  try {
    const result = await client.query(TEAM_MEMBER_QUERY, [tenantId, membershipId]);
    await client.query('RELEASE SAVEPOINT team_member_full_projection');
    return result.rows;
  } catch (error) {
    await client.query('ROLLBACK TO SAVEPOINT team_member_full_projection');
    await client.query('RELEASE SAVEPOINT team_member_full_projection');
    if (!isTeamSchemaCompatibilityError(error)) throw error;
    console.warn(
      'El censo de usuarios usa temporalmente la proyección de compatibilidad '
      + `(PostgreSQL ${(error as { code?: string }).code ?? 'sin-código'}).`
    );
    const fallback = await client.query(
      TEAM_MEMBER_COMPATIBILITY_QUERY,
      [tenantId, membershipId]
    );
    return fallback.rows;
  }
}

export async function rolesById(
  client: PoolClient,
  tenantId: string,
  roleIds: string[]
) {
  if (!roleIds.length) return [];
  const result = await client.query(
    `SELECT id, code, name, permissions, is_owner AS "isOwner"
     FROM roles WHERE tenant_id = $1 AND id = ANY($2::uuid[])`,
    [tenantId, roleIds]
  );
  return result.rows;
}
