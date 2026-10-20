import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { companyWideRead } from '../../core/database/company-wide-read.js';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { dateInTimeZone } from '../../shared/date-time.js';
import { authOf } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { identityRepository as repository } from './identity.repository.js';
import {
  DECLARATION_DEFAULT_MONTHS, DECLARATION_MAX_MONTHS, addMonths, conflictListSchema, createLinkSchema,
  declarationSchema, maskDocument, resolveLinkSchema, reviewDeclarationSchema
} from './identity.rules.js';

/**
 * Identidad y conflictos de interés (161).
 *
 * Reutiliza usuarios, membresías, empleados y clientes: no crea personas. Una
 * coincidencia documental no prueba identidad, pero mientras esté pendiente
 * bloquea las decisiones sensibles; otra persona sin relación la confirma o la
 * descarta con motivo. Una declaración negativa nunca anula una coincidencia
 * objetiva: la base la sigue evaluando.
 */
function fail(status: number, code: string, message: string): never {
  throw Object.assign(new Error(message), { status, code });
}

async function tenantToday(client: PoolClient, tenantId: string) {
  const org = await client.query<{ timezone: string }>('SELECT timezone FROM organizations WHERE id=$1', [tenantId]);
  return dateInTimeZone(new Date(), org.rows[0]!.timezone);
}

async function declarationCurrent(client: PoolClient, tenantId: string, userId: string) {
  const result = await client.query<{ current: boolean }>(
    'SELECT user_conflict_declaration_current_161($1,$2) AS current', [tenantId, userId]);
  return result.rows[0]?.current === true;
}

/** Quien gestiona o aprueba operaciones sensibles debe tener una declaración vigente. */
export function declarationRequiredFor(auth: ReturnType<typeof authOf>) {
  return hasPermission(auth, 'accounts.approve') || hasPermission(auth, 'accounts.manage')
    || hasPermission(auth, 'accounts.holds.manage') || hasPermission(auth, 'accounts.deposits.create')
    || hasPermission(auth, 'accounts.withdrawals.request') || hasPermission(auth, 'accounts.withdrawals.execute')
    || hasPermission(auth, 'accounts.withdrawals.approve') || hasPermission(auth, 'accounts.withdrawals.reject')
    || hasPermission(auth, 'identity.conflicts.manage') || hasPermission(auth, 'clients.compliance.review');
}

const declarationColumns = `d.id, d.version, d.statement, d.valid_until::text AS "validUntil", d.notes,
  d.declared_at AS "declaredAt", r.decision AS "reviewDecision", r.reason AS "reviewReason",
  reviewer.name AS "reviewedByName", r.reviewed_at AS "reviewedAt"`;

async function relationsOf(client: PoolClient, tenantId: string, declarationIds: string[]) {
  if (!declarationIds.length) return new Map<string, unknown[]>();
  const rows = await client.query<{ declarationId: string }>(`SELECT r.declaration_id AS "declarationId", r.relationship,
      r.client_id AS "clientId", r.description, c.first_name AS "clientFirstName", c.last_name AS "clientLastName"
    FROM conflict_declaration_relations r
    LEFT JOIN clients c ON c.tenant_id=r.tenant_id AND c.id=r.client_id
    WHERE r.tenant_id=$1 AND r.declaration_id = ANY($2::uuid[]) ORDER BY r.relationship`, [tenantId, declarationIds]);
  const map = new Map<string, unknown[]>();
  for (const row of rows.rows) map.set(row.declarationId, [...(map.get(row.declarationId) ?? []), row]);
  return map;
}

export async function myDeclaration(req: Request) {
  const auth = authOf(req);
  return repository.withTenant(auth.tenantId, client => companyWideRead(client, async () => {
    const history = await client.query<{ id: string }>(`SELECT ${declarationColumns}
        FROM conflict_declarations d
        LEFT JOIN conflict_declaration_reviews r ON r.tenant_id=d.tenant_id AND r.declaration_id=d.id
        LEFT JOIN users reviewer ON reviewer.id=r.reviewed_by
       WHERE d.tenant_id=$1 AND d.user_id=$2 ORDER BY d.version DESC LIMIT 20`, [auth.tenantId, auth.userId]);
    const relations = await relationsOf(client, auth.tenantId, history.rows.slice(0, 1).map(row => row.id));
    const current = history.rows[0] ? { ...history.rows[0], relations: relations.get(history.rows[0].id) ?? [] } : null;
    return { current, history: history.rows, isCurrent: await declarationCurrent(client, auth.tenantId, auth.userId),
      required: declarationRequiredFor(auth), maxMonths: DECLARATION_MAX_MONTHS };
  }));
}

export async function submitDeclaration(req: Request) {
  const auth = authOf(req), data = declarationSchema.parse(req.body);
  await repository.withTenant(auth.tenantId, async client => {
    const today = await tenantToday(client, auth.tenantId);
    const validUntil = data.validUntil ?? addMonths(today, DECLARATION_DEFAULT_MONTHS);
    if (validUntil < today || validUntil > addMonths(today, DECLARATION_MAX_MONTHS)) {
      fail(422, 'CONFLICT_DECLARATION_VALIDITY_INVALID', 'La declaración debe revisarse dentro de los próximos 13 meses.');
    }
    const clientIds = [...new Set(data.relations.map(item => item.clientId).filter((id): id is string => Boolean(id)))];
    if (clientIds.length) {
      // Solo la lectura usa el alcance de empresa: una escritura fallida no debe
      // ocultarse tras la restauración del alcance.
      const found = await companyWideRead(client, () =>
        client.query('SELECT id FROM clients WHERE tenant_id=$1 AND id = ANY($2::uuid[])', [auth.tenantId, clientIds]));
      if (found.rowCount !== clientIds.length) fail(404, 'CLIENT_NOT_FOUND', 'Uno de los clientes indicados no existe.');
    }
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 161))', [`conflict-declaration:${auth.tenantId}:${auth.userId}`]);
    const next = await client.query<{ version: number }>(
      'SELECT COALESCE(max(version),0)+1 AS version FROM conflict_declarations WHERE tenant_id=$1 AND user_id=$2',
      [auth.tenantId, auth.userId]);
    const version = next.rows[0]!.version;
    const inserted = await client.query<{ id: string }>(`INSERT INTO conflict_declarations(tenant_id,user_id,version,statement,
        valid_until,notes) VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,
    [auth.tenantId, auth.userId, version, data.statement, validUntil, data.notes]);
    const declarationId = inserted.rows[0]!.id;
    for (const relation of data.relations) {
      await client.query(`INSERT INTO conflict_declaration_relations(tenant_id,declaration_id,client_id,relationship,description)
        VALUES($1,$2,$3,$4,$5)`, [auth.tenantId, declarationId, relation.clientId, relation.relationship, relation.description]);
      // «Soy este cliente»: se propone el vínculo para que otra persona lo confirme.
      if (relation.relationship === 'SELF' && relation.clientId) {
        await client.query(`INSERT INTO user_client_links(tenant_id,user_id,client_id,basis,status,created_by)
          SELECT $1,$2,$3,'DECLARED','PENDING',$2
           WHERE NOT EXISTS (SELECT 1 FROM user_client_links WHERE tenant_id=$1 AND user_id=$2 AND client_id=$3
                              AND status IN ('PENDING','CONFIRMED'))`, [auth.tenantId, auth.userId, relation.clientId]);
      }
    }
    await audit(client, auth.tenantId, auth.userId, 'CONFLICT_DECLARATION_SUBMITTED', 'conflict-declaration', declarationId,
      { version, statement: data.statement, relations: data.relations.length });
  });
  return myDeclaration(req);
}

/** Registra como PENDING las coincidencias documentales empleado-cliente aún no revisadas. */
async function scanDocumentMatches(client: PoolClient, tenantId: string) {
  await client.query(`INSERT INTO user_client_links(tenant_id,user_id,client_id,employee_id,basis,status)
    SELECT DISTINCT ON (e.user_id, c.id) e.tenant_id, e.user_id, c.id, e.id, 'DOCUMENT_MATCH', 'PENDING'
      FROM employees e
      JOIN memberships m ON m.tenant_id=e.tenant_id AND m.user_id=e.user_id
      JOIN clients c ON c.tenant_id=e.tenant_id
       AND c.normalized_document_number = identity_document_normalize_161(e.document_number)
       AND c.document_type::text = e.document_type
       AND (c.document_type::text <> 'PASSPORT' OR c.issuing_country IS NOT DISTINCT FROM e.issuing_country)
     WHERE e.tenant_id=$1 AND e.user_id IS NOT NULL AND e.document_number IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM user_client_links l WHERE l.tenant_id=e.tenant_id AND l.user_id=e.user_id
                        AND l.client_id=c.id AND l.status IN ('PENDING','CONFIRMED','DISMISSED'))
     ORDER BY e.user_id, c.id`, [tenantId]);
}

const linkColumns = `l.id, l.user_id AS "userId", u.name AS "userName", l.client_id AS "clientId",
  c.first_name AS "clientFirstName", c.last_name AS "clientLastName", c.document_type::text AS "documentType",
  c.normalized_document_number AS "documentNumber", l.basis, l.status, l.detected_at AS "detectedAt",
  l.resolution_reason AS "resolutionReason", resolver.name AS "resolvedByName", l.resolved_at AS "resolvedAt", l.version,
  (SELECT count(*)::int FROM customer_account_parties p WHERE p.tenant_id=l.tenant_id AND p.client_id=l.client_id
     AND p.valid_until IS NULL) AS "accountsAsParty"`;

export async function listConflicts(req: Request) {
  const auth = authOf(req), filters = conflictListSchema.parse(req.query ?? {});
  return repository.withTenant(auth.tenantId, client => companyWideRead(client, async () => {
    await scanDocumentMatches(client, auth.tenantId);
    const rows = await client.query<{ documentNumber: string | null; userId: string }>(`SELECT ${linkColumns}
        FROM user_client_links l
        JOIN users u ON u.id=l.user_id
        JOIN clients c ON c.tenant_id=l.tenant_id AND c.id=l.client_id
        LEFT JOIN users resolver ON resolver.id=l.resolved_by
       WHERE l.tenant_id=$1 AND ($2::text IS NULL OR l.status=$2)
       ORDER BY (l.status='PENDING') DESC, l.detected_at DESC LIMIT 200`, [auth.tenantId, filters.status ?? null]);
    return { items: rows.rows.map(row => ({ ...row, documentNumber: maskDocument(row.documentNumber),
      canResolve: row.userId !== auth.userId })) };
  }));
}

export async function resolveConflict(req: Request) {
  const auth = authOf(req), data = resolveLinkSchema.parse(req.body);
  const linkId = String(req.params.linkId);
  await repository.withTenant(auth.tenantId, async client => {
    if (!await declarationCurrent(client, auth.tenantId, auth.userId)) {
      fail(409, 'CONFLICT_DECLARATION_REQUIRED', 'Registra o actualiza tu declaración de conflictos de interés antes de resolver vínculos.');
    }
    const link = await client.query<{ user_id: string; status: string; version: number }>(
      'SELECT user_id, status, version FROM user_client_links WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [auth.tenantId, linkId]);
    const row = link.rows[0];
    if (!row) fail(404, 'IDENTITY_LINK_NOT_FOUND', 'Vínculo no encontrado.');
    if (row.version !== data.version) fail(409, 'IDENTITY_LINK_VERSION_CONFLICT', 'El vínculo cambió. Actualiza y vuelve a intentarlo.');
    if (row.user_id === auth.userId) fail(403, 'IDENTITY_LINK_SELF_RESOLUTION', 'Un vínculo lo resuelve otra persona.');
    await client.query(`UPDATE user_client_links SET status=$3, resolved_by=$4, resolved_at=now(), resolution_reason=$5,
        version=version+1 WHERE tenant_id=$1 AND id=$2`, [auth.tenantId, linkId, data.decision, auth.userId, data.reason]);
    await audit(client, auth.tenantId, auth.userId, 'IDENTITY_LINK_RESOLVED', 'identity-link', linkId,
      { previousStatus: row.status, newStatus: data.decision });
  });
  return listConflicts(Object.assign(Object.create(req), { query: {} }) as Request);
}

export async function createLink(req: Request) {
  const auth = authOf(req), data = createLinkSchema.parse(req.body);
  if (data.userId === auth.userId) fail(403, 'IDENTITY_LINK_SELF_RESOLUTION', 'Un vínculo lo registra otra persona.');
  await repository.withTenant(auth.tenantId, async client => {
    if (!await declarationCurrent(client, auth.tenantId, auth.userId)) {
      fail(409, 'CONFLICT_DECLARATION_REQUIRED', 'Registra o actualiza tu declaración de conflictos de interés antes de registrar vínculos.');
    }
    const member = await client.query('SELECT 1 FROM memberships WHERE tenant_id=$1 AND user_id=$2', [auth.tenantId, data.userId]);
    if (!member.rowCount) fail(404, 'USER_NOT_FOUND', 'Usuario no encontrado en la empresa.');
    const found = await companyWideRead(client, () =>
      client.query('SELECT 1 FROM clients WHERE tenant_id=$1 AND id=$2', [auth.tenantId, data.clientId]));
    if (!found.rowCount) fail(404, 'CLIENT_NOT_FOUND', 'Cliente no encontrado.');
    await client.query('SAVEPOINT identity_link');
    try {
      const inserted = await client.query<{ id: string }>(`INSERT INTO user_client_links(tenant_id,user_id,client_id,basis,status,
          created_by,resolved_by,resolved_at,resolution_reason) VALUES($1,$2,$3,'ADMIN','CONFIRMED',$4,$4,now(),$5) RETURNING id`,
      [auth.tenantId, data.userId, data.clientId, auth.userId, data.reason]);
      await client.query('RELEASE SAVEPOINT identity_link');
      await audit(client, auth.tenantId, auth.userId, 'IDENTITY_LINK_CREATED', 'identity-link', inserted.rows[0]!.id, { basis: 'ADMIN' });
    } catch (error) {
      await client.query('ROLLBACK TO SAVEPOINT identity_link');
      if ((error as { code?: string }).code === '23505') fail(409, 'IDENTITY_LINK_EXISTS', 'Ya existe un vínculo abierto entre ese usuario y ese cliente.');
      throw error;
    }
  });
  return listConflicts(Object.assign(Object.create(req), { query: {} }) as Request);
}

export async function listDeclarations(req: Request) {
  const auth = authOf(req);
  return repository.withTenant(auth.tenantId, client => companyWideRead(client, async () => {
    const rows = await client.query<{ id: string; userId: string }>(`SELECT DISTINCT ON (d.user_id) ${declarationColumns},
        d.user_id AS "userId", u.name AS "userName",
        user_conflict_declaration_current_161(d.tenant_id, d.user_id) AS "isCurrent"
        FROM conflict_declarations d
        JOIN users u ON u.id=d.user_id
        LEFT JOIN conflict_declaration_reviews r ON r.tenant_id=d.tenant_id AND r.declaration_id=d.id
        LEFT JOIN users reviewer ON reviewer.id=r.reviewed_by
       WHERE d.tenant_id=$1 ORDER BY d.user_id, d.version DESC`, [auth.tenantId]);
    const relations = await relationsOf(client, auth.tenantId, rows.rows.map(row => row.id));
    return { items: rows.rows.map(row => ({ ...row, relations: relations.get(row.id) ?? [],
      canReview: row.userId !== auth.userId })) };
  }));
}

export async function reviewDeclaration(req: Request) {
  const auth = authOf(req), data = reviewDeclarationSchema.parse(req.body);
  const declarationId = String(req.params.declarationId);
  await repository.withTenant(auth.tenantId, async client => {
    const row = await client.query<{ user_id: string; latest: boolean; reviewed: boolean }>(`SELECT d.user_id,
        d.version = (SELECT max(version) FROM conflict_declarations x WHERE x.tenant_id=d.tenant_id AND x.user_id=d.user_id) AS latest,
        EXISTS (SELECT 1 FROM conflict_declaration_reviews r WHERE r.tenant_id=d.tenant_id AND r.declaration_id=d.id) AS reviewed
        FROM conflict_declarations d WHERE d.tenant_id=$1 AND d.id=$2`, [auth.tenantId, declarationId]);
    const declaration = row.rows[0];
    if (!declaration) fail(404, 'CONFLICT_DECLARATION_NOT_FOUND', 'Declaración no encontrada.');
    if (declaration.user_id === auth.userId) fail(403, 'CONFLICT_DECLARATION_SELF_REVIEW', 'Nadie revisa su propia declaración.');
    if (!declaration.latest) fail(409, 'CONFLICT_DECLARATION_SUPERSEDED', 'Existe una versión más reciente de la declaración.');
    if (declaration.reviewed) fail(409, 'CONFLICT_DECLARATION_ALREADY_REVIEWED', 'La declaración ya fue revisada.');
    await client.query(`INSERT INTO conflict_declaration_reviews(tenant_id,declaration_id,decision,reason,reviewed_by)
      VALUES($1,$2,$3,$4,$5)`, [auth.tenantId, declarationId, data.decision, data.reason, auth.userId]);
    await audit(client, auth.tenantId, auth.userId, 'CONFLICT_DECLARATION_REVIEWED', 'conflict-declaration', declarationId,
      { decision: data.decision });
  });
  return listDeclarations(req);
}
