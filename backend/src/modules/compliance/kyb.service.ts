import { clientNameSql } from '../../shared/client-display-name.js';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { PoolClient } from 'pg';
import type { Request } from 'express';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { assignedPortfolioOnly, authOf } from '../../shared/http/request-helpers.js';
import { CLIENT_IN_PORTFOLIO_SQL } from '../customers/client-scope.js';
import { companyClient } from '../customers/client-company.service.js';
import { computeDetermination } from '../customers/client-company-structure.service.js';
import { complianceProfile, prepareComplianceProfile, reviewComplianceProfile } from '../customers/client-compliance.service.js';
import { fail, withCompliance } from './compliance-context.js';
import { insertCheck, lists, subject } from './screening.service.js';
import type { ScreeningSubject } from './screening-match.js';

/**
 * K3 · KYB. No hay otro expediente ni otro motor: reúne el perfil de debida diligencia (160/198) del cliente
 * empresa, su estructura y beneficiarios (206), sus poderes, la evaluación de riesgo C2 con la matriz KYB y el
 * screening C3 de la empresa y de cada contraparte de su estructura, anclado al expediente de la empresa.
 * Nada de esto habilita operaciones financieras: el bloqueo de 201 sigue.
 */
const uuid = z.string().uuid();
const POWER_WARNING_DAYS = 30;
const subjectSchema = z.object({ kind: z.enum(['COMPANY', 'CLIENT', 'RELATED_PERSON', 'RELATED_ENTITY']), id: uuid }).strict();

type Counterpart = {
  kind: 'CLIENT' | 'RELATED_PERSON' | 'RELATED_ENTITY'; id: string; name: string | null; partyType: string | null;
  relationships: string[]; document: string | null; country: string | null;
};

/** Contrapartes vigentes de la estructura (también de entidades intermedias), sin repetir. */
async function counterparts(db: PoolClient, tenantId: string, companyId: string) {
  const rows = (await db.query<Counterpart & { type: string }>(`SELECT v.counterpart_kind AS kind, v.counterpart_id AS id,
      v.relationship_type AS type,
      coalesce(p.full_name, e.legal_name, CASE WHEN c.id IS NOT NULL THEN ${clientNameSql('c')} END) AS name,
      c.party_type AS "partyType",
      coalesce(p.normalized_document, e.normalized_tax_id) AS document,
      coalesce(p.nationality, p.document_country, e.tax_country) AS country
     FROM client_company_counterparties_206 v
     LEFT JOIN client_related_persons p ON (p.tenant_id,p.id)=(v.tenant_id,v.counterpart_id) AND v.counterpart_kind='RELATED_PERSON'
     LEFT JOIN client_related_entities e ON (e.tenant_id,e.id)=(v.tenant_id,v.counterpart_id) AND v.counterpart_kind='RELATED_ENTITY'
     LEFT JOIN clients c ON (c.tenant_id,c.id)=(v.tenant_id,v.counterpart_id) AND v.counterpart_kind='CLIENT'
    WHERE v.tenant_id=$1 AND v.company_client_id=$2 ORDER BY v.counterpart_kind, v.counterpart_id`, [tenantId, companyId])).rows;
  const unique = new Map<string, Counterpart>();
  for (const row of rows) {
    const key = `${row.kind}:${row.id}`;
    const item = unique.get(key) ?? { kind: row.kind, id: row.id, name: row.name, partyType: row.partyType,
      relationships: [], document: row.document, country: row.country };
    if (!item.relationships.includes(row.type)) item.relationships.push(row.type);
    unique.set(key, item);
  }
  return [...unique.values()];
}

async function latestScreening(db: PoolClient, tenantId: string, companyId: string) {
  const rows = (await db.query<{ subject: string; checkedAt: string; candidates: number; pending: number; incomplete: boolean }>(`
    SELECT coalesce(s.related_person_id::text, s.related_entity_id::text, s.client_id::text) AS subject,
           s.created_at AS "checkedAt", jsonb_array_length(s.candidates) AS candidates, s.incomplete,
           jsonb_array_length(s.candidates) - (SELECT count(*)::int FROM compliance_screening_reviews r
             WHERE r.tenant_id=s.tenant_id AND r.check_id=s.id) AS pending
      FROM (SELECT DISTINCT ON (coalesce(related_person_id, related_entity_id, client_id)) * FROM compliance_screening_checks
             WHERE tenant_id=$1 AND (client_id=$2 OR client_id IN (
               SELECT counterpart_id FROM client_company_counterparties_206 WHERE tenant_id=$1 AND company_client_id=$2
                 AND counterpart_kind='CLIENT'))
               AND (client_id=$2 OR (related_person_id IS NULL AND related_entity_id IS NULL))
             ORDER BY coalesce(related_person_id, related_entity_id, client_id), created_at DESC, id DESC) s`,
  [tenantId, companyId])).rows;
  return new Map(rows.map((row) => [row.subject, row]));
}

async function latestPep(db: PoolClient, tenantId: string, companyId: string) {
  const rows = (await db.query<{ subject: string; observation: string; observedAt: string; decision: string | null }>(`
    SELECT DISTINCT ON (coalesce(p.related_person_id, p.client_id))
           coalesce(p.related_person_id, p.client_id)::text AS subject, p.observation, p.created_at AS "observedAt", r.decision
      FROM compliance_screening_pep p
      LEFT JOIN compliance_screening_pep_reviews r ON (r.tenant_id,r.observation_id)=(p.tenant_id,p.id)
     WHERE p.tenant_id=$1 AND ((p.client_id=$2) OR (p.related_person_id IS NULL AND p.client_id IN (
       SELECT counterpart_id FROM client_company_counterparties_206 WHERE tenant_id=$1 AND company_client_id=$2 AND counterpart_kind='CLIENT')))
     ORDER BY coalesce(p.related_person_id, p.client_id), p.created_at DESC, p.id DESC`, [tenantId, companyId])).rows;
  return new Map(rows.map((row) => [row.subject, row]));
}

/** Expediente KYB de un cliente empresa con los avisos de seguimiento. */
export async function dossier(req: Request) {
  const clientId = uuid.parse(req.params.clientId);
  return withCompliance(req, (db) => buildDossier(db, req, clientId), { readOnlySnapshot: true });
}

/** Expediente KYB dentro de una transacción ya abierta (K4-A lo reutiliza en sus validaciones previas). */
export async function buildDossier(db: PoolClient, req: Request, clientId: string) {
  const auth = authOf(req);
  {
    await companyClient(db, req, clientId);
    const company = (await db.query(`SELECT ${clientNameSql('c')} AS name, c.document_number AS rnc,
        (statement_timestamp() AT TIME ZONE o.timezone)::date::text AS today,
        cp.version AS "profileVersion", cp.status AS "profileStatus", cp.legal_form AS "legalForm",
        cp.economic_activity AS "economicActivity", cp.relationship_purpose AS "relationshipPurpose",
        cp.commercial_registry_valid_until::text AS "registryValidUntil"
       FROM clients c JOIN organizations o ON o.id=c.tenant_id
       LEFT JOIN LATERAL (SELECT * FROM client_company_profiles WHERE tenant_id=c.tenant_id AND client_id=c.id
         ORDER BY version DESC LIMIT 1) cp ON true
      WHERE c.tenant_id=$1 AND c.id=$2`, [auth.tenantId, clientId])).rows[0]!;
    const kyb = (await db.query(`SELECT p.id, p.version, p.pep_status AS "pepStatus", p.risk_rating AS "riskRating",
        p.due_diligence_level AS "dueDiligenceLevel", p.source_of_funds AS "sourceOfFunds",
        p.expected_monthly_band AS "expectedMonthlyBand", p.next_review_on::text AS "nextReviewOn", r.decision
       FROM client_compliance_profiles p LEFT JOIN client_compliance_reviews r ON (r.tenant_id,r.profile_id)=(p.tenant_id,p.id)
      WHERE p.tenant_id=$1 AND p.client_id=$2 ORDER BY p.version DESC LIMIT 1`, [auth.tenantId, clientId])).rows[0] ?? null;
    const risk = (await db.query(`SELECT a.id, a.version, a.result->'band'->>'code' AS band,
        a.result->'band'->>'procedure' AS procedure, a.prepared_at AS "preparedAt", r.decision, r.next_review_on::text AS "nextReviewOn",
        a.profile_id AS "profileId"
       FROM compliance_risk_assessments a LEFT JOIN compliance_risk_assessment_reviews r ON (r.tenant_id,r.assessment_id)=(a.tenant_id,a.id)
      WHERE a.tenant_id=$1 AND a.client_id=$2 ORDER BY a.version DESC LIMIT 1`, [auth.tenantId, clientId])).rows[0] ?? null;
    const determination = (await db.query<{ status: string; version: number; fingerprint: string }>(`SELECT status, version,
        structure_fingerprint AS fingerprint FROM client_beneficial_owner_determinations
      WHERE tenant_id=$1 AND company_client_id=$2 AND status IN ('APPROVED','PENDING_REVIEW') ORDER BY version DESC`,
    [auth.tenantId, clientId])).rows;
    const live = await computeDetermination(db, auth.tenantId, clientId);
    const approved = determination.find((d) => d.status === 'APPROVED') ?? null;
    const powers = (await db.query<{ id: string; representative: string; validUntil: string | null; expired: boolean; expiring: boolean }>(`
      SELECT w.id, coalesce(p.full_name, ${clientNameSql('c')}) AS representative, w.valid_until::text AS "validUntil",
             w.valid_until < t.today AS expired, w.valid_until BETWEEN t.today AND t.today + $3::int AS expiring
        FROM client_representation_powers w
        JOIN client_company_relationships rel ON (rel.tenant_id,rel.id)=(w.tenant_id,w.relationship_id)
        LEFT JOIN client_related_persons p ON (p.tenant_id,p.id)=(rel.tenant_id,rel.counterpart_person_id)
        LEFT JOIN clients c ON (c.tenant_id,c.id)=(rel.tenant_id,rel.counterpart_client_id)
        CROSS JOIN LATERAL (SELECT (statement_timestamp() AT TIME ZONE o.timezone)::date AS today
          FROM organizations o WHERE o.id=w.tenant_id) t
       WHERE w.tenant_id=$1 AND w.company_client_id=$2 AND w.status='APPROVED' AND rel.status='ACTIVE'
       ORDER BY w.valid_until NULLS LAST, w.id`, [auth.tenantId, clientId, POWER_WARNING_DAYS])).rows;
    const checks = await latestScreening(db, auth.tenantId, clientId);
    const peps = await latestPep(db, auth.tenantId, clientId);
    const parties = (await counterparts(db, auth.tenantId, clientId)).map((item) => ({
      kind: item.kind, id: item.id, partyType: item.partyType, relationships: item.relationships,
      name: item.name ?? 'Cliente no visible desde tu acceso', visible: item.kind !== 'CLIENT' || item.name !== null,
      screening: checks.get(item.id) ?? null, pep: peps.get(item.id) ?? null
    }));
    const companyPep = (await db.query<{ pep: boolean }>('SELECT client_company_has_pep_207($1,$2) AS pep', [auth.tenantId, clientId])).rows[0]!.pep;
    const flags: string[] = [];
    const today = company.today as string;
    if (!kyb) flags.push('KYB_PROFILE_MISSING');
    else if (!kyb.decision) flags.push('KYB_PROFILE_PENDING');
    else if (kyb.decision === 'RETURNED') flags.push('KYB_PROFILE_RETURNED');
    else if (kyb.nextReviewOn < today) flags.push('KYB_REVIEW_DUE');
    if (!risk) flags.push('RISK_MISSING');
    else if (!risk.decision) flags.push('RISK_PENDING');
    else if (risk.nextReviewOn && risk.nextReviewOn <= today) flags.push('RISK_REVIEW_DUE');
    if (risk && kyb && risk.profileId !== kyb.id) flags.push('RISK_PROFILE_CHANGED');
    if (!approved) flags.push('BENEFICIAL_OWNER_MISSING');
    else if (approved.fingerprint !== live.fingerprint) flags.push('BENEFICIAL_OWNER_STALE');
    if (live.result.blocking) flags.push('STRUCTURE_INCONSISTENT');
    if (powers.some((p) => p.expired)) flags.push('POWER_EXPIRED');
    if (powers.some((p) => p.expiring)) flags.push('POWER_EXPIRING');
    if (company.registryValidUntil && company.registryValidUntil < today) flags.push('REGISTRY_EXPIRED');
    if (!checks.has(clientId) || parties.some((p) => p.visible && !p.screening)) flags.push('SCREENING_MISSING');
    if ([...checks.values()].some((c) => c.pending > 0)) flags.push('SCREENING_PENDING_REVIEW');
    if (companyPep) flags.push('PEP_IN_STRUCTURE');
    if (companyPep && risk && risk.procedure !== 'ENHANCED') flags.push('PEP_REQUIRES_ENHANCED');
    return {
      clientId, company, kybProfile: kyb, risk, companyPep, flags,
      beneficialOwners: {
        approvedVersion: approved?.version ?? null, pending: determination.some((d) => d.status === 'PENDING_REVIEW'),
        stale: Boolean(approved && approved.fingerprint !== live.fingerprint),
        method: live.result.method, blocking: live.result.blocking,
        owners: live.result.owners.map((o) => ({ kind: o.party.kind, id: o.party.id, name: o.party.name })),
        issues: live.result.issues.map((i) => i.code)
      },
      powers, screening: checks.get(clientId) ?? null, pep: peps.get(clientId) ?? null, counterparts: parties,
      financialOperationsEnabled: false,
      canScreen: hasPermission(auth, 'compliance.screening.run'), canObservePep: hasPermission(auth, 'compliance.pep.manage')
    };
  }
}

const listQuery = z.object({ page: z.coerce.number().int().min(1).max(10000).default(1),
  search: z.string().trim().max(80).default('') }).strict();

/** Clientes empresa con su estado KYB resumido, para la bandeja de seguimiento. */
export async function list(req: Request) {
  const auth = authOf(req);
  const { page, search } = listQuery.parse(req.query);
  return withCompliance(req, async (db) => {
    const rows = (await db.query(`SELECT c.id AS "clientId", ${clientNameSql('c')} AS name, c.document_number AS rnc,
        k.decision AS "kybDecision", k.next_review_on::text AS "kybNextReviewOn",
        a.decision AS "riskDecision", a.band AS "riskBand", a.next_review_on::text AS "riskNextReviewOn",
        b.status AS "determinationStatus",
        EXISTS (SELECT 1 FROM client_representation_powers w WHERE w.tenant_id=c.tenant_id AND w.company_client_id=c.id
          AND w.status='APPROVED' AND w.valid_until <= t.today + $6::int) AS "powerAttention",
        client_company_has_pep_207(c.tenant_id, c.id) AS "pepInStructure",
        NOT EXISTS (SELECT 1 FROM compliance_screening_checks s WHERE s.tenant_id=c.tenant_id AND s.client_id=c.id
          AND s.related_person_id IS NULL AND s.related_entity_id IS NULL) AS "screeningMissing"
       FROM clients c
       CROSS JOIN LATERAL (SELECT (statement_timestamp() AT TIME ZONE o.timezone)::date AS today FROM organizations o WHERE o.id=c.tenant_id) t
       LEFT JOIN LATERAL (SELECT p.next_review_on, r.decision FROM client_compliance_profiles p
         LEFT JOIN client_compliance_reviews r ON (r.tenant_id,r.profile_id)=(p.tenant_id,p.id)
         WHERE p.tenant_id=c.tenant_id AND p.client_id=c.id ORDER BY p.version DESC LIMIT 1) k ON true
       LEFT JOIN LATERAL (SELECT r.decision, r.next_review_on, x.result->'band'->>'code' AS band FROM compliance_risk_assessments x
         LEFT JOIN compliance_risk_assessment_reviews r ON (r.tenant_id,r.assessment_id)=(x.tenant_id,x.id)
         WHERE x.tenant_id=c.tenant_id AND x.client_id=c.id ORDER BY x.version DESC LIMIT 1) a ON true
       LEFT JOIN LATERAL (SELECT status FROM client_beneficial_owner_determinations d
         WHERE d.tenant_id=c.tenant_id AND d.company_client_id=c.id AND d.status IN ('APPROVED','PENDING_REVIEW')
         ORDER BY d.version DESC LIMIT 1) b ON true
      WHERE c.tenant_id=$1 AND c.party_type='COMPANY' AND NOT c.is_archived AND NOT c.is_anonymized
        AND (NOT $2::boolean OR ${CLIENT_IN_PORTFOLIO_SQL('c', '$3::uuid')})
        AND ($4 = '' OR lower(${clientNameSql('c')}) LIKE '%' || lower($4) || '%' OR c.document_number LIKE '%' || $4 || '%')
      ORDER BY lower(${clientNameSql('c')}), c.id LIMIT 21 OFFSET $5`,
    [auth.tenantId, assignedPortfolioOnly(req), auth.userId, search, (page - 1) * 20, POWER_WARNING_DAYS])).rows;
    return { items: rows.slice(0, 20), hasMore: rows.length > 20, page };
  }, { readOnlySnapshot: true });
}

/**
 * Screening de la empresa y de sus contrapartes con el motor C3. Una contraparte cliente se verifica en su propio
 * expediente; una persona o entidad relacionada, en el de la empresa. La base comprueba que la relación esté vigente.
 */
export async function screen(req: Request) {
  const auth = authOf(req);
  const companyId = uuid.parse(req.params.clientId);
  const data = z.object({ requestId: uuid, subjects: z.array(subjectSchema).min(1).max(25) }).strict().parse(req.body);
  const keys = [...new Set(data.subjects.map((s) => `${s.kind}:${s.id}`))].sort();
  const requestHash = createHash('sha256').update(JSON.stringify(['kyb', companyId, keys])).digest('hex');
  const resolve = async (db: PoolClient) => {
    await companyClient(db, req, companyId);
    const parties = new Map((await counterparts(db, auth.tenantId, companyId)).map((p) => [`${p.kind}:${p.id}`, p]));
    const resolved: Array<{ key: string; clientId: string; relatedPersonId?: string; relatedEntityId?: string; identity: ScreeningSubject }> = [];
    for (const key of keys) {
      const [kind, id] = key.split(':') as [string, string];
      if (kind === 'COMPANY') {
        if (id !== companyId) fail(400, 'COMPLIANCE_SCREENING_SUBJECT_INVALID', 'La empresa indicada no corresponde al expediente.');
        resolved.push({ key, clientId: companyId, identity: await subject(db, req, companyId) });
        continue;
      }
      const party = parties.get(key);
      if (!party) fail(400, 'COMPLIANCE_SCREENING_SUBJECT_INVALID', 'La persona o entidad no tiene una relación vigente con la empresa.');
      if (kind === 'CLIENT') resolved.push({ key, clientId: id, identity: await subject(db, req, id) });
      else resolved.push({ key, clientId: companyId, ...(kind === 'RELATED_PERSON' ? { relatedPersonId: id } : { relatedEntityId: id }),
        identity: { name: party!.name ?? '', document: party!.document, country: party!.country, dob: null } });
    }
    return resolved;
  };
  // Autoriza antes de cargar las listas, como C3.
  await withCompliance(req, resolve, { readOnlySnapshot: true });
  const loaded = await lists();
  return withCompliance(req, async (db) => {
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended('screening-request:' || $1 || ':' || $2,199))", [auth.tenantId, data.requestId]);
    const old = (await db.query<{ id: string; actor_id: string; request_hash: string }>(
      'SELECT id,actor_id,request_hash FROM compliance_screening_checks WHERE tenant_id=$1 AND request_id=$2 ORDER BY id',
      [auth.tenantId, data.requestId])).rows;
    if (old.length) {
      if (old.length !== keys.length || old.some((o) => o.actor_id !== auth.userId || o.request_hash !== requestHash))
        fail(409, 'COMPLIANCE_SCREENING_REQUEST_REUSED', 'La referencia de la consulta ya está en uso.');
      return { ids: old.map((o) => o.id), replayed: true };
    }
    const ids = [];
    for (const item of await resolve(db)) {
      ids.push(await insertCheck(db, { tenantId: auth.tenantId, clientId: item.clientId, actorId: auth.userId,
        requestId: data.requestId, requestHash, relatedPersonId: item.relatedPersonId, relatedEntityId: item.relatedEntityId },
      item.identity, loaded));
    }
    return { ids, replayed: false };
  });
}

/** Perfil de debida diligencia de la empresa: el mismo de 160/198, sin la licencia del módulo de cuentas. */
async function assertCompany(req: Request) {
  const auth = authOf(req);
  await withCompliance(req, (db) => companyClient(db, req, uuid.parse(req.params.clientId)), { readOnlySnapshot: true });
  return auth;
}
export async function profile(req: Request) { await assertCompany(req); return complianceProfile(req); }
export async function prepareProfile(req: Request) { await assertCompany(req); return prepareComplianceProfile(req); }
export async function reviewProfile(req: Request) { await assertCompany(req); return reviewComplianceProfile(req); }
