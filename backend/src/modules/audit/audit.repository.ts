import type { PoolClient } from 'pg';
import { repository } from '../../core/database/repository.js';
import {
  auditSectionExpressionSql,
  auditSubjectSql,
  type AuditSection
} from './audit-sections.js';

export const auditRepository = repository;

export interface AuditFilters {
  page: number;
  limit: number;
  action: string;
  entityType: string;
  result: '' | 'SUCCESS' | 'DENIED';
  actorId: string;
  search: string;
  from: string;
  to: string;
  group: AuditGroup;
  section: AuditSection;
  branchId: string;
}

/** Familias de eventos que resumen las tarjetas de la pantalla. */
export type AuditGroup = '' | 'LAST_24H' | 'ACCESS' | 'SECURITY';

/**
 * Acciones de cada familia. Viven aquí una sola vez: el resumen que alimenta
 * las tarjetas y el filtro que se aplica al pulsarlas leen la misma lista, de
 * modo que la cifra y el listado nunca pueden discrepar.
 */
export const AUDIT_ACCESS_ACTIONS = [
  'LOGIN_SUCCESS', 'LOGIN_FAILED', 'LOGOUT', 'ORGANIZATION_SWITCHED'
] as const;

export const AUDIT_SECURITY_ACTIONS = [
  'ROLE_CREATED', 'ROLE_UPDATED', 'ROLE_DELETED',
  'MEMBER_ADDED', 'MEMBER_UPDATED', 'MEMBER_PASSWORD_RESET',
  'OWNERSHIP_TRANSFERRED', 'PASSWORD_CHANGED',
  'PROFILE_UPDATED', 'ORGANIZATION_SETTINGS_UPDATED',
  'CLIENT_AUTO_APPROVED', 'CLIENT_APPROVED',
  'CLIENT_REJECTED', 'CLIENT_RETURNED_FOR_CORRECTION',
  'CLIENT_ASSIGNMENT_UPDATED'
] as const;

/**
 * La sección pedida, acotada a las que el permiso deja ver.
 *
 * Se aplica siempre, también cuando no se pide ninguna: sin esto, un auditor
 * sin permiso de seguridad vería los inicios de sesión con solo no elegir
 * sección, y esconder la pestaña habría sido decoración.
 */
function auditSectionSql(
  alias: string,
  pedidaParametro: number,
  permitidasParametro: number
): string {
  const seccion = auditSectionExpressionSql(alias);
  return `(
    (${seccion}) = ANY($${permitidasParametro}::text[])
    AND ($${pedidaParametro}::text = '' OR (${seccion}) = $${pedidaParametro}::text)
  )`;
}

function auditGroupSql(parameter: number): string {
  const access = AUDIT_ACCESS_ACTIONS.map((item) => `'${item}'`).join(', ');
  const security = AUDIT_SECURITY_ACTIONS.map((item) => `'${item}'`).join(', ');
  return `(
    $${parameter}::text = ''
    OR (
      $${parameter}::text = 'LAST_24H'
      AND a.created_at >= CURRENT_TIMESTAMP - interval '24 hours'
    )
    OR ($${parameter}::text = 'ACCESS' AND a.action IN (${access}))
    OR ($${parameter}::text = 'SECURITY' AND a.action IN (${security}))
  )`;
}

const auditResultSql = `CASE
  WHEN a.action LIKE '%FAILED%'
    OR a.action LIKE '%BLOCKED%'
    OR a.action LIKE '%REPLAY%'
    OR a.action LIKE '%REJECTED%'
    OR COALESCE(a.metadata->>'result', '') IN ('FAILURE', 'FAILED', 'DENIED', 'REJECTED')
  THEN 'DENIED'
  ELSE 'SUCCESS'
END`;

function auditBranchScopeSql(alias: string, parameter: number) {
  return `(
    $${parameter}::uuid IS NULL
    OR ${alias}.branch_id = $${parameter}::uuid
    OR (
      ${alias}.branch_id IS NULL
      AND ${alias}.entity_type NOT IN (
        'client', 'loan', 'payment', 'receipt', 'contract',
        'document', 'guarantee', 'collection'
      )
    )
  )`;
}

export async function findTenantUser(
  client: PoolClient,
  tenantId: string,
  userId: string
) {
  const result = await client.query(
    `SELECT u.id, u.name, u.email
     FROM memberships m
     JOIN users u ON u.id = m.user_id
     WHERE m.tenant_id = $1
       AND m.user_id = $2`,
    [tenantId, userId]
  );
  return result.rows[0] ?? null;
}

export async function findAuditLogs(
  client: PoolClient,
  tenantId: string,
  query: AuditFilters,
  forcedActorId = '',
  branchId = '',
  allowedSections: readonly string[] = ['INTERNAL', 'ADMIN']
) {
  const actorId = forcedActorId || query.actorId;
  const offset = (query.page - 1) * query.limit;
  /*
   * El alcance por sucursal ($9) y el filtro por sucursal ($13) son cosas
   * distintas: el primero limita lo que esta persona puede ver, el segundo es
   * lo que ha pedido mirar. Mezclarlos dejaría que elegir una sucursal
   * ampliara el alcance en vez de estrecharlo.
   */
  const filters = `
    a.tenant_id = $1
    AND a.created_at >= CURRENT_TIMESTAMP - interval '30 days'
    AND ($2::text = '' OR a.action = $2)
    AND ($3::text = '' OR a.entity_type = $3)
    AND (NULLIF($4::text, '') IS NULL OR a.user_id = NULLIF($4::text, '')::uuid)
    AND (
      $5::text = ''
      OR a.action ILIKE '%' || $5 || '%'
      OR a.entity_type ILIKE '%' || $5 || '%'
      OR COALESCE(u.name, '') ILIKE '%' || $5 || '%'
      OR COALESCE(u.email, '') ILIKE '%' || $5 || '%'
      OR COALESCE(a.entity_id::text, '') ILIKE '%' || $5 || '%'
    )
    AND ($6::timestamptz IS NULL OR a.created_at >= $6::timestamptz)
    AND ($7::timestamptz IS NULL OR a.created_at < $7::timestamptz)
    AND ($8::text = '' OR (${auditResultSql}) = $8)
    AND ${auditBranchScopeSql('a', 9)}
    AND ${auditGroupSql(10)}
    AND ${auditSectionSql('a', 11, 12)}
    AND ($13::uuid IS NULL OR a.branch_id = $13::uuid)`;
  const params = [
    tenantId,
    query.action,
    query.entityType,
    actorId,
    query.search,
    query.from || null,
    query.to || null,
    query.result,
    branchId || null,
    query.group,
    query.section,
    [...allowedSections],
    query.branchId || null
  ];

  // Las consultas comparten una transacción y un PoolClient. Se ejecutan
  // secuencialmente para no solapar query() sobre la misma conexión.
  const itemsResult = await client.query(
    `SELECT a.id, a.action, a.entity_type AS "entityType",
            a.entity_id AS "entityId", a.metadata,
            a.request_id AS "requestId",
            host(a.ip_address) AS "ipAddress",
            a.user_agent AS "userAgent", a.created_at AS "createdAt",
            a.branch_id AS "branchId", branch.name AS "branchName",
            u.id AS "actorId", u.name AS "actorName", u.email AS "actorEmail",
            ${auditResultSql} AS result,
            ${auditSectionExpressionSql('a')} AS section,
            ${auditSubjectSql('a')} AS subject
     FROM audit_logs a
     LEFT JOIN users u ON u.id = a.user_id
     LEFT JOIN branches branch
       ON branch.tenant_id = a.tenant_id AND branch.id = a.branch_id
     WHERE ${filters}
     ORDER BY a.created_at DESC, a.id DESC
     LIMIT $14 OFFSET $15`,
    [...params, query.limit, offset]
  );
  const countResult = await client.query(
    `SELECT COUNT(*)::int AS total
     FROM audit_logs a
     LEFT JOIN users u ON u.id = a.user_id
     WHERE ${filters}`,
    params
  );
  /*
   * El resumen se cuenta con el mismo recorte de secciones que el listado, y
   * sin el filtro de sección elegido: las pestañas tienen que seguir diciendo
   * cuántos eventos hay en cada una mientras se mira una sola.
   */
  const resumenFiltros = `
    a.tenant_id = $1
    AND a.created_at >= CURRENT_TIMESTAMP - interval '30 days'
    AND (NULLIF($2::text, '') IS NULL OR a.user_id = NULLIF($2::text, '')::uuid)
    AND ${auditBranchScopeSql('a', 3)}
    AND (${auditSectionExpressionSql('a')}) = ANY($4::text[])`;
  const resumenParametros = [
    tenantId, actorId, branchId || null, [...allowedSections]
  ];
  const summaryResult = await client.query(
    `SELECT COUNT(*)::int AS total,
            COUNT(*) FILTER (
              WHERE a.created_at >= CURRENT_TIMESTAMP - interval '24 hours'
            )::int AS "last24Hours",
            COUNT(*) FILTER (
              WHERE a.action IN (${AUDIT_ACCESS_ACTIONS.map((item) => `'${item}'`).join(', ')})
            )::int AS "accessEvents",
            COUNT(*) FILTER (
              WHERE a.action IN (${AUDIT_SECURITY_ACTIONS.map((item) => `'${item}'`).join(', ')})
            )::int AS "securityEvents",
            COUNT(*) FILTER (
              WHERE (${auditSectionExpressionSql('a')}) = 'INTERNAL'
            )::int AS "internalEvents",
            COUNT(*) FILTER (
              WHERE (${auditSectionExpressionSql('a')}) = 'SECURITY'
            )::int AS "securitySectionEvents",
            COUNT(*) FILTER (
              WHERE (${auditSectionExpressionSql('a')}) = 'ADMIN'
            )::int AS "adminEvents",
            COUNT(*) FILTER (
              WHERE (${auditSectionExpressionSql('a')}) = 'SYSTEM'
            )::int AS "systemEvents"
     FROM audit_logs a
     WHERE ${resumenFiltros}`,
    resumenParametros
  );
  /*
   * Las listas de acciones, módulos y sucursales se calculan dentro de la
   * sección elegida. Ofrecer acciones de otra sección llenaba el desplegable
   * de opciones que siempre devolvían cero resultados.
   */
  const opcionesFiltros = `${resumenFiltros}
    AND ($5::text = '' OR (${auditSectionExpressionSql('a')}) = $5::text)`;
  const opcionesParametros = [...resumenParametros, query.section];
  const actionsResult = await client.query(
    `SELECT DISTINCT a.action
     FROM audit_logs a
     WHERE ${opcionesFiltros}
     ORDER BY a.action`,
    opcionesParametros
  );
  const entityTypesResult = await client.query(
    `SELECT DISTINCT a.entity_type AS "entityType"
     FROM audit_logs a
     WHERE ${opcionesFiltros}
     ORDER BY a.entity_type`,
    opcionesParametros
  );
  const actorsResult = await client.query(
    `SELECT u.id, u.name, u.email
     FROM audit_logs a
     JOIN users u ON u.id = a.user_id
     WHERE a.tenant_id = $1
       AND a.created_at >= CURRENT_TIMESTAMP - interval '30 days'
       AND ${auditBranchScopeSql('a', 2)}
       AND (${auditSectionExpressionSql('a')}) = ANY($3::text[])
     GROUP BY u.id
     ORDER BY u.name`,
    [tenantId, branchId || null, [...allowedSections]]
  );
  const branchesResult = await client.query(
    `SELECT branch.id, branch.name
     FROM audit_logs a
     JOIN branches branch
       ON branch.tenant_id = a.tenant_id AND branch.id = a.branch_id
     WHERE ${opcionesFiltros}
     GROUP BY branch.id, branch.name
     ORDER BY branch.name`,
    opcionesParametros
  );
  const total = Number(countResult.rows[0]?.total ?? 0);
  return {
    items: itemsResult.rows,
    pagination: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / query.limit))
    },
    summary: summaryResult.rows[0],
    sections: allowedSections,
    options: {
      actions: actionsResult.rows.map((row) => row.action),
      entityTypes: entityTypesResult.rows.map((row) => row.entityType),
      results: ['SUCCESS', 'DENIED'],
      actors: actorsResult.rows,
      branches: branchesResult.rows
    }
  };
}

export async function findLoanAuditLogs(
  client: PoolClient,
  tenantId: string,
  loanId: string,
  query: AuditFilters
) {
  const offset = (query.page - 1) * query.limit;
  const relationFilter = `(
    (audit.entity_type = 'loan' AND audit.entity_id = $2)
    OR audit.metadata->>'loanId' = $2::text
  )`;
  const filters = `
    audit.tenant_id = $1
    AND ${relationFilter}
    AND audit.created_at >= CURRENT_TIMESTAMP - interval '30 days'
    AND ($3::text = '' OR audit.action = $3)
    AND (NULLIF($4::text, '') IS NULL OR audit.user_id = NULLIF($4::text, '')::uuid)
    AND ($5::timestamptz IS NULL OR audit.created_at >= $5::timestamptz)
    AND ($6::timestamptz IS NULL OR audit.created_at < $6::timestamptz)
    AND ($7::text = '' OR (${auditResultSql.replaceAll('a.', 'audit.')}) = $7)
  `;
  const params = [
    tenantId,
    loanId,
    query.action,
    query.actorId || null,
    query.from || null,
    query.to || null,
    query.result
  ];
  const items = await client.query(
    `SELECT audit.id, audit.action,
            audit.entity_type AS "entityType",
            audit.entity_id AS "entityId",
            audit.metadata,
            audit.request_id AS "requestId",
            host(audit.ip_address) AS "ipAddress",
            audit.user_agent AS "userAgent",
            audit.created_at AS "createdAt",
            actor.id AS "actorId",
            actor.name AS "actorName",
            actor.email AS "actorEmail",
            ${auditResultSql.replaceAll('a.', 'audit.')} AS result,
            ${auditSectionExpressionSql('audit')} AS section,
            ${auditSubjectSql('audit')} AS subject
     FROM audit_logs audit
     LEFT JOIN users actor ON actor.id = audit.user_id
     WHERE ${filters}
     ORDER BY audit.created_at DESC, audit.id DESC
     LIMIT $8 OFFSET $9`,
    [...params, query.limit, offset]
  );
  const count = await client.query(
    `SELECT COUNT(*)::int AS total
     FROM audit_logs audit
     WHERE ${filters}`,
    params
  );
  const actions = await client.query(
    `SELECT DISTINCT audit.action
     FROM audit_logs audit
     WHERE audit.tenant_id = $1
       AND ${relationFilter}
       AND audit.created_at >= CURRENT_TIMESTAMP - interval '30 days'
     ORDER BY audit.action`,
    [tenantId, loanId]
  );
  const total = Number(count.rows[0]?.total ?? 0);
  return {
    items: items.rows,
    pagination: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / query.limit))
    },
    options: {
      actions: actions.rows.map((row) => row.action),
      entityTypes: [],
      results: ['SUCCESS', 'DENIED'],
      actors: [],
      branches: []
    },
    /*
     * El expediente de un préstamo no se divide en secciones: todo lo que
     * aparece ahí es del préstamo, y quien lo abre ya tiene permiso para verlo.
     */
    sections: [],
    summary: {
      total,
      last24Hours: items.rows.filter(
        (item) => Date.now() - new Date(item.createdAt).getTime() <= 86_400_000
      ).length,
      accessEvents: 0,
      securityEvents: 0,
      internalEvents: total,
      securitySectionEvents: 0,
      adminEvents: 0,
      systemEvents: 0
    }
  };
}
