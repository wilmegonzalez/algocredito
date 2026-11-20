import type { PoolClient } from 'pg';
import { repository } from '../../core/database/repository.js';
import { SYSTEM_ACTOR_IDS, SYSTEM_ROLE_CODES } from '../../shared/system-actors.js';

/** Actores técnicos (171, 173): nunca aparecen en Usuarios ni sus roles se asignan. */
const HIDDEN_ACTORS = SYSTEM_ACTOR_IDS.map(id => `'${id}'::uuid`).join(', ');
const HIDDEN_ROLES = SYSTEM_ROLE_CODES.map(code => `'${code}'`).join(', ');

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
const teamMemberQuery = (paged = false) => `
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
     AND ${paged ? 'm.id = ANY($2::uuid[])' : '($2::uuid IS NULL OR m.id = $2)'}
     AND m.user_id NOT IN (${HIDDEN_ACTORS})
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
const teamMemberCompatibilityQuery = (paged = false) => `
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
     AND ${paged ? 'm.id = ANY($2::uuid[])' : '($2::uuid IS NULL OR m.id = $2)'}
     AND m.user_id NOT IN (${HIDDEN_ACTORS})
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
  return teamRows(client, tenantId, false, membershipId);
}

/**
 * Filas canónicas de una página, en el orden de `ids`. Solo se evalúan los
 * joins operativos (Caja, cartera, permisos) de esas personas.
 */
export async function teamMembersByIds(client: PoolClient, tenantId: string, ids: string[]) {
  if (!ids.length) return [];
  const rows = await teamRows(client, tenantId, true, ids);
  const byId = new Map(rows.map(row => [row.id, row]));
  return ids.flatMap(id => byId.has(id) ? [byId.get(id)] : []);
}

async function teamRows(
  client: PoolClient, tenantId: string, paged: boolean, key: string | string[] | null
) {
  // Una consulta SQL fallida deja la transacción en estado abortado. El
  // savepoint permite recuperar solo este intento y ejecutar la proyección
  // de continuidad dentro del mismo contexto RLS/tenant.
  await client.query('SAVEPOINT team_member_full_projection');
  try {
    const result = await client.query(teamMemberQuery(paged), [tenantId, key]);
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
    const fallback = await client.query(teamMemberCompatibilityQuery(paged), [tenantId, key]);
    return fallback.rows;
  }
}

export type TeamRosterFilter = '' | 'ACTIVE' | 'INACTIVE' | 'PENDING_PASSWORD';

/**
 * Página del listado de Usuarios. Búsqueda (nombre, correo, usuario, roles y
 * sucursal principal), filtro, conteos y orden se resuelven aquí; el orden
 * es el del censo completo (alta y desempate por ID) para que sea estable.
 */
export async function teamRosterPage(
  client: PoolClient, tenantId: string,
  query: { filter: TeamRosterFilter; search: string; page: number; pageSize: number }
) {
  const result = await client.query<{
    ids: string[]; total: number; everyone: number; active: number; inactive: number; pending: number;
  }>(`
    WITH visible AS (
      SELECT m.id, m.created_at, m.is_active AND u.is_active AS active,
             u.must_change_password AS pending,
             ($2='' OR strpos(lower(concat_ws(' ', u.name, u.email, u.username, r.name)), $2) > 0
               OR EXISTS (
                 SELECT FROM membership_roles link JOIN roles linked
                   ON linked.tenant_id=link.tenant_id AND linked.id=link.role_id
                 WHERE link.tenant_id=$1 AND link.membership_id=m.id
                   AND strpos(lower(linked.name), $2) > 0)
               OR EXISTS (
                 SELECT FROM user_branch_assignments assignment JOIN branches b
                   ON b.tenant_id=assignment.tenant_id AND b.id=assignment.branch_id
                 WHERE assignment.tenant_id=$1 AND assignment.user_id=m.user_id
                   AND assignment.revoked_at IS NULL AND assignment.is_primary
                   AND strpos(lower(b.name), $2) > 0)) AS matches
      FROM memberships m JOIN users u ON u.id=m.user_id
      JOIN roles r ON r.tenant_id=m.tenant_id AND r.id=m.role_id
      WHERE m.tenant_id=$1 AND m.user_id NOT IN (${HIDDEN_ACTORS})
    ), filtered AS (
      SELECT id, created_at FROM visible WHERE matches AND CASE $3
        WHEN 'ACTIVE' THEN active WHEN 'INACTIVE' THEN NOT active
        WHEN 'PENDING_PASSWORD' THEN pending ELSE true END
    )
    SELECT ARRAY(SELECT id FROM filtered ORDER BY created_at, id LIMIT $4 OFFSET $5) AS ids,
      (SELECT count(*)::int FROM filtered) AS total,
      count(*)::int AS everyone,
      count(*) FILTER (WHERE active)::int AS active,
      count(*) FILTER (WHERE NOT active)::int AS inactive,
      count(*) FILTER (WHERE pending)::int AS pending
    FROM visible`,
    [tenantId, query.search.toLowerCase(), query.filter, query.pageSize, (query.page - 1) * query.pageSize]
  );
  const { ids, total, everyone, active, inactive, pending } = result.rows[0]!;
  return {
    items: await teamMembersByIds(client, tenantId, ids),
    total, page: query.page, pageSize: query.pageSize,
    counts: { ALL: everyone, ACTIVE: active, INACTIVE: inactive, PENDING_PASSWORD: pending }
  };
}

export async function rolePeoplePage(
  client: PoolClient, tenantId: string, roleId: string, actorId: string,
  permissions: string[], query: {
    group: 'MEMBERS' | 'AVAILABLE' | 'ASSIGNED' | 'UNAVAILABLE';
    status: 'ALL' | 'ACTIVE' | 'INACTIVE';
    search: string;
    page: number;
  }
) {
  const pageSize = 25;
  const result = await client.query<{
    ids: string[]; total: number; assigned: number; available: number; unavailable: number;
  }>(`
    WITH visible AS (
      SELECT m.id, u.name, m.is_active AND u.is_active AS active,
             m.role_id=$2 OR EXISTS (
               SELECT FROM membership_roles link
               WHERE link.tenant_id=$1 AND link.membership_id=m.id AND link.role_id=$2
             ) AS assigned,
             CASE WHEN $3='MEMBERS' THEN false ELSE
               m.id<>$4 AND m.is_active AND u.is_active AND NOT primary_role.is_owner
               AND primary_role.code NOT IN (${HIDDEN_ROLES})
               AND NOT target.is_owner AND target.code NOT IN (${HIDDEN_ROLES})
               AND ('*'=ANY($5::text[]) OR (
                 target.permissions <@ $5::text[]
                 AND membership_effective_permissions_058(m.tenant_id,m.id) <@ $5::text[]
               ))
             END AS eligible,
             ($6='' OR strpos(lower(concat_ws(' ',u.name,u.username,u.email)), lower($6))>0 OR EXISTS (
               SELECT FROM user_branch_assignments assignment JOIN branches b
                 ON b.tenant_id=assignment.tenant_id AND b.id=assignment.branch_id
               WHERE assignment.tenant_id=$1 AND assignment.user_id=m.user_id
                 AND assignment.revoked_at IS NULL AND strpos(lower(b.name),lower($6))>0
             )) AS matches
      FROM memberships m JOIN users u ON u.id=m.user_id
      JOIN roles primary_role ON primary_role.tenant_id=m.tenant_id AND primary_role.id=m.role_id
      JOIN roles target ON target.tenant_id=m.tenant_id AND target.id=$2
      WHERE m.tenant_id=$1 AND m.user_id NOT IN (${HIDDEN_ACTORS})
    ), filtered AS (
      SELECT id, name FROM visible WHERE matches AND
        CASE $3
          WHEN 'MEMBERS' THEN assigned AND ($7='ALL' OR active=($7='ACTIVE'))
          WHEN 'ASSIGNED' THEN assigned WHEN 'AVAILABLE' THEN NOT assigned AND eligible
          ELSE NOT assigned AND NOT eligible
        END
    )
    SELECT ARRAY(SELECT id FROM filtered ORDER BY lower(name),id LIMIT $8 OFFSET $9) AS ids,
      (SELECT count(*)::int FROM filtered) AS total,
      count(*) FILTER (WHERE assigned)::int AS assigned,
      count(*) FILTER (WHERE NOT assigned AND eligible)::int AS available,
      count(*) FILTER (WHERE NOT assigned AND NOT eligible)::int AS unavailable
    FROM visible`,
    [tenantId, roleId, query.group, actorId, permissions, query.search, query.status, pageSize, (query.page - 1) * pageSize]
  );
  const { ids, total, assigned, available, unavailable } = result.rows[0]!;
  return {
    // Reuse the canonical row, but evaluate its operational joins only on this page.
    items: await teamMembersByIds(client, tenantId, ids),
    total, page: query.page, pageSize,
    counts: { ASSIGNED: assigned, AVAILABLE: available, UNAVAILABLE: unavailable }
  };
}

export async function rolesById(
  client: PoolClient,
  tenantId: string,
  roleIds: string[]
) {
  if (!roleIds.length) return [];
  const result = await client.query(
    `SELECT id, code, name, permissions, is_owner AS "isOwner"
     FROM roles WHERE tenant_id = $1 AND id = ANY($2::uuid[]) AND code NOT IN (${HIDDEN_ROLES})`,
    [tenantId, roleIds]
  );
  return result.rows;
}

export async function membershipIdForUser(client: PoolClient, tenantId: string, userId: string) {
  const result = await client.query<{ id: string }>(
    `SELECT id FROM memberships WHERE tenant_id=$1 AND user_id=$2 AND user_id NOT IN (${HIDDEN_ACTORS})`,
    [tenantId, userId]);
  return result.rows[0]?.id ?? null;
}
