import { clientNameSql } from '../../shared/client-display-name.js';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { PoolClient } from 'pg';
import type { Request, RequestHandler } from 'express';
import { pool, withTenant } from '../../core/database/database.js';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { assignedPortfolioOnly, authOf } from '../../shared/http/request-helpers.js';
import { assertClientInScope, CLIENT_IN_PORTFOLIO_SQL } from '../customers/client-scope.js';
import { startWorkerLoop, workersAreStopping } from '../../shared/worker-lifecycle.js';
import { DETAILED_REPORT_FORMATS } from '../reports/report-catalog.js';
import { renderDetailedReport } from '../reports/report-export.service.js';
import { fail, recordComplianceEvent, setComplianceActor, withCompliance } from './compliance-context.js';
import { prepareEntry, screeningCandidates, type ScreeningSubject } from './screening-match.js';
import { sourceCodes, sourceUrl } from './screening-sync.js';
import type { ListEntry, SourceCode } from './screening-sources.js';

const uuid = z.string().uuid();
const reason = z.string().trim().min(10).max(1000);
const review = z.enum(['FALSE_POSITIVE', 'REFER_FOR_INVESTIGATION']);
const classification = z.enum(['PEP', 'PEP_RELATED', 'NOT_PEP', 'UNKNOWN']);
const maximumBatch = 25;
const scope = CLIENT_IN_PORTFOLIO_SQL('c', '$3');
type Version = { source: SourceCode; version: string; sha256: string; available: boolean; fresh: boolean; checkedAt: string };
type Prepared = { id: string; entries: ReturnType<typeof prepareEntry>[] };
const cache = new Map<SourceCode, Prepared>();
let loading: Promise<{ coverage: ReturnType<typeof coverageFor>; sources: Array<{ source: SourceCode; version: string; entries: Prepared['entries'] }> }> | undefined;

const coverageFor = (versions: Version[]) => sourceCodes.map((code) => {
  const source = versions.find((item) => item.source === code);
  const unconfirmed = code === 'UN' && process.env.COMPLIANCE_SCREENING_UN_REUSE_CONFIRMED !== '1';
  const status = unconfirmed ? 'LICENSE_PENDING' : !sourceUrl(code) ? 'DISABLED'
    : !source?.version ? 'UNAVAILABLE' : !source.fresh ? 'STALE' : !source.available ? 'UNAVAILABLE' : 'READY';
  return { source: code, status, version: source?.version ?? null, sha256: source?.sha256 ?? null, checkedAt: source?.checkedAt ?? null };
});

async function versions() {
  return (await pool.query<Version>(`SELECT s.source,s.version_id AS version,v.sha256,s.error IS NULL AS available,
    s.checked_at>statement_timestamp()-interval '24 hours' AS fresh,s.checked_at AS "checkedAt"
    FROM compliance_screening_sources s LEFT JOIN compliance_screening_versions v ON v.id=s.version_id`)).rows;
}

async function loadLists() {
  const identified = await versions();
  const coverage = coverageFor(identified);
  const sources = [];
  for (const item of coverage) {
    // A previous successful list can still flag potential matches when the feed is down.
    if (!sourceUrl(item.source) || !item.version) continue;
    let prepared = cache.get(item.source);
    if (prepared?.id !== item.version) {
      const row = (await pool.query<{entries: ListEntry[]}>(
        'SELECT entries FROM compliance_screening_versions WHERE source=$1 AND id=$2', [item.source, item.version])).rows[0]!;
      prepared = { id: item.version, entries: row.entries.map(prepareEntry) };
      cache.set(item.source, prepared);
    }
    sources.push({ source: item.source, version: item.version, entries: prepared.entries });
  }
  return { coverage, sources };
}
export function lists() {
  return loading ??= loadLists().finally(() => { loading = undefined; });
}

export async function subject(db: PoolClient, req: Request, clientId: string) {
  await assertClientInScope(db, req, clientId, { hideArchived: true });
  const row = (await db.query<ScreeningSubject & { pepStatus: string | null }>(`SELECT
    ${clientNameSql('c')} AS name, c.normalized_document_number AS document,
    p.nationality AS country,NULL::text AS dob,p.pep_status AS "pepStatus"
    FROM clients c LEFT JOIN LATERAL (
      SELECT nationality,pep_status FROM client_compliance_profiles WHERE tenant_id=c.tenant_id AND client_id=c.id
      ORDER BY version DESC LIMIT 1
    ) p ON true WHERE c.tenant_id=$1 AND c.id=$2 AND NOT c.is_archived AND NOT c.is_anonymized`,
  [authOf(req).tenantId, clientId])).rows[0];
  if (!row) fail(404, 'CLIENT_NOT_FOUND', 'Cliente no encontrado.');
  return row;
}

export const respond = (action: (req: Request) => Promise<unknown>, status = 200): RequestHandler =>
  async (req, res, next) => { try { res.status(status).json(await action(req)); } catch (error) { next(error); } };

export async function exportCoverage(req: Request) {
  const { format } = z.object({ format: z.enum(DETAILED_REPORT_FORMATS) }).strict().parse(req.query);
  const auth = authOf(req);
  if (!['compliance.screening.view', 'clients.compliance.view', 'reports.export']
    .every(permission => hasPermission(auth, permission))) {
    fail(403, 'SCREENING_SCOPE', 'No tienes autorización para exportar la cobertura de fuentes.');
  }
  const coverage = coverageFor(await versions());
  return withCompliance(req, async db => {
    const org = (await db.query<{ name: string; timezone: string; day: string }>(
      `SELECT name, timezone, (statement_timestamp() AT TIME ZONE timezone)::date::text AS day
       FROM organizations WHERE id = $1`, [auth.tenantId])).rows[0]!;
    const incomplete = coverage.some(source => source.status !== 'READY');
    const rows = coverage.map(source => ({
      source: source.source, status: source.status, version: source.version,
      checkedAt: source.checkedAt ? new Date(source.checkedAt).toISOString() : null,
      overall: incomplete ? 'Cobertura incompleta' : 'Fuentes configuradas disponibles'
    }));
    const file = await renderDetailedReport({
      definition: {
        title: 'Cobertura actual de fuentes de screening',
        description: 'Informe interno de disponibilidad de listas. Alcance de las fuentes configuradas.',
        supportsDateRange: false,
        columns: [
          { key: 'source', label: 'Fuente', type: 'text' },
          { key: 'status', label: 'Estado', type: 'text' },
          { key: 'version', label: 'Versión', type: 'text' },
          { key: 'checkedAt', label: 'Última comprobación UTC', type: 'text' },
          { key: 'overall', label: 'Cobertura', type: 'text' }
        ]
      },
      organization: { ...org, currency: '' },
      period: { from: org.day, to: org.day, operationalDate: org.day },
      filters: {},
      summary: [],
      rows
    }, format);
    await recordComplianceEvent(db, auth.tenantId, auth.userId, {
      action: 'SCREENING_COVERAGE_EXPORTED', entityType: 'screening-coverage', recordClass: 'COMPLIANCE_AUDIT',
      detail: { format, incomplete, rowCount: rows.length }
    });
    return { ...file, fileName: `cobertura-screening-${org.day}.${format}` };
  });
}

export async function dashboard(req: Request) {
  const auth = authOf(req);
  const filter = z.object({ clientId: uuid.optional(), before: uuid.optional(),
    pending: z.enum(['true', 'false']).optional(), pepBefore: uuid.optional() }).strict().parse(req.query);
  const coverage = coverageFor(await versions());
  return withCompliance(req, async (db) => {
    const selection = filter.clientId ? await subject(db, req, filter.clientId) : null;
    const args = [auth.tenantId, assignedPortfolioOnly(req), auth.userId, filter.clientId ?? null, filter.before ?? null, filter.pending === 'true'];
    const items = (await db.query(`SELECT s.id,s.client_id AS "clientId",s.actor_id AS "actorId",s.policy_version_id AS "policyVersionId",
      coalesce(rp.full_name,re.legal_name,${clientNameSql('c')}) AS name,s.created_at AS "createdAt",s.coverage,s.incomplete,s.candidates,
      CASE WHEN s.related_person_id IS NOT NULL THEN 'RELATED_PERSON' WHEN s.related_entity_id IS NOT NULL THEN 'RELATED_ENTITY'
        ELSE 'CLIENT' END AS "subjectKind",
      CASE WHEN s.related_person_id IS NOT NULL OR s.related_entity_id IS NOT NULL THEN ${clientNameSql('c')} END AS "anchorName",
      coalesce(r.reviews,'[]'::jsonb) AS reviews
      FROM compliance_screening_checks s JOIN clients c ON (c.tenant_id,c.id)=(s.tenant_id,s.client_id)
      LEFT JOIN client_related_persons rp ON (rp.tenant_id,rp.id)=(s.tenant_id,s.related_person_id)
      LEFT JOIN client_related_entities re ON (re.tenant_id,re.id)=(s.tenant_id,s.related_entity_id)
      LEFT JOIN LATERAL (
        SELECT jsonb_agg(jsonb_build_object('index',candidate_index,'decision',decision,'reason',reason,
          'actorId',actor_id,'createdAt',created_at) ORDER BY candidate_index) reviews
        FROM compliance_screening_reviews WHERE tenant_id=s.tenant_id AND check_id=s.id
      ) r ON true
      WHERE s.tenant_id=$1 AND (NOT $2::boolean OR ${scope}) AND ($4::uuid IS NULL OR s.client_id=$4)
        AND ($5::uuid IS NULL OR (s.created_at,s.id)<(SELECT b.created_at,b.id FROM compliance_screening_checks b
          JOIN clients cursor_client ON (cursor_client.tenant_id,cursor_client.id)=(b.tenant_id,b.client_id)
          WHERE b.tenant_id=s.tenant_id AND b.id=$5 AND (NOT $2::boolean OR ${CLIENT_IN_PORTFOLIO_SQL('cursor_client', '$3')})))
        AND (NOT $6::boolean OR jsonb_array_length(s.candidates)>coalesce(jsonb_array_length(r.reviews),0))
      ORDER BY s.created_at DESC,s.id DESC LIMIT 21`, args)).rows;
    const documentsAllowed = hasPermission(auth, 'clients.documents.view');
    const pep = filter.clientId ? (await db.query(`SELECT p.id,p.observation,p.source,p.reason,p.created_at AS "createdAt",
      p.actor_id AS "actorId",CASE WHEN $3::boolean THEN p.document_id END AS "documentId",
      r.decision,r.reason AS "reviewReason",r.policy_version_id AS "policyVersionId",
      p.related_person_id AS "relatedPersonId",rp.full_name AS "relatedPersonName"
      FROM compliance_screening_pep p LEFT JOIN client_related_persons rp ON (rp.tenant_id,rp.id)=(p.tenant_id,p.related_person_id) LEFT JOIN compliance_screening_pep_reviews r ON (r.tenant_id,r.observation_id)=(p.tenant_id,p.id)
      WHERE p.tenant_id=$1 AND p.client_id=$2 AND ($4::uuid IS NULL OR (p.created_at,p.id)<(
        SELECT b.created_at,b.id FROM compliance_screening_pep b WHERE (b.tenant_id,b.client_id,b.id)=(p.tenant_id,p.client_id,$4)
      )) ORDER BY p.created_at DESC,p.id DESC LIMIT 21`,
    [auth.tenantId, filter.clientId, documentsAllowed, filter.pepBefore ?? null])).rows : [];
    const eligiblePep = filter.clientId && hasPermission(auth,'compliance.pep.approve') && (await db.query(`SELECT 1
      FROM compliance_policy_versions v JOIN compliance_policies p ON (p.tenant_id,p.id)=(v.tenant_id,v.policy_id)
      JOIN organizations o ON o.id=v.tenant_id AND o.is_active
      WHERE v.tenant_id=$1 AND p.code='C3-PEP-HIGH-MANAGEMENT' AND p.category='DUE_DILIGENCE' AND v.status='APPROVED'
        AND v.effective_from<=(statement_timestamp() AT TIME ZONE o.timezone)::date
        AND (v.review_due_on IS NULL OR v.review_due_on>=(statement_timestamp() AT TIME ZONE o.timezone)::date)
        AND compliance_screening_policy_object_199(v.content)->>'schema'='pep-management-v1'
        AND jsonb_typeof(compliance_screening_policy_object_199(v.content)->'approvers')='array'
        AND compliance_screening_policy_object_199(v.content)->'approvers' ? $2::text
        AND EXISTS (SELECT 1 FROM compliance_evidence e WHERE e.tenant_id=v.tenant_id AND e.target_type='POLICY_VERSION' AND e.target_id=v.id)
        AND user_conflict_declaration_current_161(v.tenant_id,$2::uuid)`,[auth.tenantId,auth.userId])).rowCount;
    return { coverage, canReviewPep:Boolean(eligiblePep), items: items.slice(0,20), next: items.length>20 ? items[19]!.id : null,
      pep: pep.slice(0,20), nextPep: pep.length>20 ? pep[19]!.id : null, pepStatus: selection?.pepStatus ?? null, actorId: auth.userId };
  }, { readOnlySnapshot: true });
}

export async function runCheck(req: Request) {
  const auth = authOf(req);
  const data = z.object({ requestId: uuid, clientIds: z.array(uuid).min(1).max(maximumBatch),
    birthDate: z.iso.date().optional() }).strict().parse(req.body);
  const ids = [...new Set(data.clientIds)].sort();
  const requestHash = createHash('sha256').update(JSON.stringify([ids, data.birthDate ?? null])).digest('hex');
  if (ids.length > 1 && data.birthDate) fail(400, 'COMPLIANCE_SCREENING_BIRTH_DATE', 'La fecha solo corresponde a una consulta individual.');
  // Pre-authorize before loading publicly available but potentially large sources.
  await withCompliance(req, async (db) => { for (const id of ids) await subject(db, req, id); }, { readOnlySnapshot: true });
  const { coverage, sources } = await lists();
  return withCompliance(req, async (db) => {
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended('screening-request:' || $1 || ':' || $2,199))", [auth.tenantId,data.requestId]);
    const old = (await db.query<{ id: string; client_id: string; actor_id: string; request_hash: string }>(
      `SELECT id,client_id,actor_id,request_hash FROM compliance_screening_checks WHERE tenant_id=$1 AND request_id=$2
        AND related_person_id IS NULL AND related_entity_id IS NULL ORDER BY client_id`,
      [auth.tenantId, data.requestId])).rows;
    if (old.length) {
      if (old.length !== ids.length || old.some((item,i) => item.client_id !== ids[i] || item.actor_id !== auth.userId || item.request_hash !== requestHash))
        fail(409, 'COMPLIANCE_SCREENING_REQUEST_REUSED', 'La referencia de la consulta ya está en uso.');
      return { ids: old.map((item) => item.id), replayed: true };
    }
    const checks = [];
    for (const clientId of ids) {
      const identity = await subject(db, req, clientId);
      checks.push(await insertCheck(db, { tenantId: auth.tenantId, clientId, actorId: auth.userId,
        requestId: data.requestId, requestHash }, { ...identity, dob: data.birthDate ?? null }, { coverage, sources }));
    }
    return { ids: checks, replayed: false };
  });
}

export async function insertCheck(db: PoolClient, check: {
  tenantId:string; clientId:string; actorId:string; requestId:string; requestHash:string; policyId?:string;
  /** K3: contraparte de la estructura del cliente empresa al que la verificación queda anclada. */
  relatedPersonId?: string; relatedEntityId?: string;
}, identity: ScreeningSubject, { coverage, sources }: Awaited<ReturnType<typeof loadLists>>) {
  const result = screeningCandidates(identity, sources);
  const rows = await db.query<{ id: string }>(`INSERT INTO compliance_screening_checks
    (tenant_id,client_id,actor_id,request_id,request_hash,policy_version_id,coverage,candidates,incomplete,
     related_person_id,related_entity_id)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`, [check.tenantId,check.clientId,check.actorId,check.requestId,
    check.requestHash,check.policyId ?? null,JSON.stringify(coverage),JSON.stringify(result.items),
    result.truncated || coverage.some(item => item.status !== 'READY'),
    check.relatedPersonId ?? null, check.relatedEntityId ?? null]);
  const id = rows.rows[0]!.id;
  await recordComplianceEvent(db, check.tenantId, check.actorId, {
    action: 'SCREENING_PERFORMED',entityType: 'screening-check',entityId: id,recordClass: 'COMPLIANCE_AUDIT',
    detail: { candidateCount: result.items.length, truncated: result.truncated, methodology: 'screening-v1',
      ...(check.relatedPersonId && { subject: 'RELATED_PERSON' }), ...(check.relatedEntityId && { subject: 'RELATED_ENTITY' }),
      ...(check.policyId && {policyVersionId:check.policyId}) }
  });
  return id;
}

const periodic = z.object({ schema: z.literal('screening-schedule-v1'),
  intervalDays:z.number().int().min(1).max(365), clientIds:z.array(uuid).min(1).max(maximumBatch) }).strict();
function parseSchedule(content:string) {
  try {const parsed=periodic.safeParse(JSON.parse(content)); return parsed.success ? parsed.data : undefined;}
  catch {return undefined;}
}

export function startPeriodicScreening() {
  return startWorkerLoop({name:'screening-periodic', intervalMs: 15*60_000, run: async () => {
    if (process.env.COMPLIANCE_SCREENING_PERIODIC !== '1') return;
    // Organizations are read using the existing deployment-scoped runtime; policies and checks are tenant-local.
    const reference = await lists();
    const tenants = await pool.query<{id:string}>('SELECT id FROM organizations WHERE is_active ORDER BY id');
    for (const tenant of tenants.rows) {
      if (workersAreStopping()) break;
      await withTenant(tenant.id, async db => {
        const lock=(await db.query<{locked:boolean}>(`SELECT pg_try_advisory_xact_lock(hashtextextended('screening-periodic:'||$1,199)) AS locked`,[tenant.id])).rows[0];
        if (!lock?.locked) return;
        const policy = (await db.query<{ id:string; actorId:string; content:string }>(`SELECT v.id,v.prepared_by AS "actorId",v.content
          FROM compliance_policy_versions v JOIN compliance_policies p ON (p.tenant_id,p.id)=(v.tenant_id,v.policy_id)
          JOIN organizations o ON o.id=p.tenant_id WHERE p.tenant_id=$1 AND p.code='C3-SCREENING-SCHEDULE' AND p.category='SANCTIONS'
          AND v.status='APPROVED' AND v.effective_from <= (statement_timestamp() AT TIME ZONE o.timezone)::date
          AND (v.review_due_on IS NULL OR v.review_due_on >= (statement_timestamp() AT TIME ZONE o.timezone)::date)
          AND compliance_risk_permission_198(v.tenant_id,v.prepared_by,'compliance.screening.run')
          AND compliance_risk_permission_198(v.tenant_id,v.prepared_by,'compliance.screening.view')
          AND compliance_risk_permission_198(v.tenant_id,v.prepared_by,'clients.compliance.view')
          AND EXISTS(SELECT 1 FROM compliance_evidence e WHERE e.tenant_id=v.tenant_id AND e.target_type='POLICY_VERSION' AND e.target_id=v.id)
          FOR SHARE OF v`,[tenant.id])).rows[0];
        const schedule = policy && parseSchedule(policy.content);
        if (!schedule || !policy) return;
        const due = await db.query<ScreeningSubject & {id:string}>(`SELECT c.id,${clientNameSql('c')} AS name,
          c.normalized_document_number AS document,p.nationality AS country,NULL::text AS dob
          FROM clients c JOIN memberships m ON m.tenant_id=c.tenant_id AND m.user_id=$3 AND m.is_active
          JOIN roles r ON (r.tenant_id,r.id)=(m.tenant_id,m.role_id)
          LEFT JOIN LATERAL (SELECT nationality FROM client_compliance_profiles WHERE tenant_id=c.tenant_id AND client_id=c.id
            ORDER BY version DESC LIMIT 1) p ON true
          WHERE c.tenant_id=$1 AND c.id=ANY($2::uuid[]) AND NOT c.is_archived AND NOT c.is_anonymized
          AND (membership_is_owner_237(m.tenant_id,m.id) OR compliance_risk_permission_198(c.tenant_id,$3,'branches.view-all')
              OR EXISTS (SELECT 1 FROM user_branch_assignments ba
                WHERE (ba.tenant_id,ba.user_id,ba.branch_id)=(c.tenant_id,$3,coalesce(c.servicing_branch_id,c.origin_branch_id)) AND ba.revoked_at IS NULL))
          AND ((NOT m.assigned_portfolio_scope AND NOT ('portfolio.assigned'=ANY(membership_effective_permissions_058(m.tenant_id,m.id)))) OR ${scope})
          AND NOT user_client_conflicted_161(c.tenant_id,$3,c.id)
          AND NOT EXISTS (SELECT 1 FROM compliance_screening_checks a
            WHERE (a.tenant_id,a.client_id,a.policy_version_id)=(c.tenant_id,c.id,$4)
            AND a.created_at>statement_timestamp()-$5::int*interval '1 day')
          ORDER BY c.id`,[tenant.id,schedule.clientIds,policy.actorId,policy.id,schedule.intervalDays]);
        if (!due.rows.length) return;
        const requestId=randomUUID();
        const requestHash=createHash('sha256').update(requestId).digest('hex');
        await setComplianceActor(db, policy.actorId);
        for (const row of due.rows) await insertCheck(db,{tenantId:tenant.id,clientId:row.id,actorId:policy.actorId,
          requestId,requestHash,policyId:policy.id},row,reference);
      });
    }
  }});
}

export async function reviewCandidate(req: Request) {
  const auth = authOf(req);
  const checkId = uuid.parse(req.params.checkId);
  const data = z.object({ index: z.number().int().min(0).max(99), decision: review, reason }).strict().parse(req.body);
  return withCompliance(req, async (db) => {
    const check = (await db.query(`SELECT client_id,actor_id,jsonb_array_length(candidates) AS count
      FROM compliance_screening_checks WHERE tenant_id=$1 AND id=$2`, [auth.tenantId, checkId])).rows[0];
    if (!check || data.index >= check.count) fail(404, 'COMPLIANCE_SCREENING_NOT_FOUND', 'La coincidencia no está disponible.');
    await subject(db, req, check.client_id);
    if (check.actor_id === auth.userId) fail(409, 'COMPLIANCE_SCREENING_SELF_REVIEW', 'Otra persona debe revisar esta coincidencia.');
    const inserted = await db.query(`INSERT INTO compliance_screening_reviews(tenant_id,check_id,candidate_index,actor_id,decision,reason)
      VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
    [auth.tenantId, checkId, data.index, auth.userId, data.decision, data.reason]);
    if (!inserted.rowCount) {
      const replay = await db.query(`SELECT 1 FROM compliance_screening_reviews
        WHERE (tenant_id,check_id,candidate_index,actor_id,decision,reason)=($1,$2,$3,$4,$5,$6)`,
      [auth.tenantId, checkId, data.index, auth.userId, data.decision, data.reason]);
      if (replay.rowCount) return { reviewed: true };
      fail(409, 'COMPLIANCE_SCREENING_ALREADY_REVIEWED', 'La coincidencia ya fue revisada. Actualiza el historial.');
    }
    await recordComplianceEvent(db, auth.tenantId, auth.userId, {
      action: 'SCREENING_REVIEWED', entityType: 'screening-check', entityId: checkId, recordClass: 'COMPLIANCE_AUDIT',
      detail: { candidateIndex: data.index, decision: data.decision }
    });
    return { reviewed: true };
  });
}

export interface PepConnector {
  // Optional licensed provider. Nothing in C3 executes this contract automatically.
  lookup(subject: ScreeningSubject, signal: AbortSignal): Promise<{ observation: z.infer<typeof classification>; source: string }>;
}

export async function addPep(req: Request) {
  const auth = authOf(req);
  // K3: relatedPersonId registra la verificación de una persona de la estructura de un cliente empresa
  // (representante, socio o beneficiario) anclada al expediente de la empresa; la base comprueba la relación.
  const data = z.object({ clientId: uuid, requestId: uuid, observation: classification, source: z.string().trim().min(3).max(200),
    reason, documentId: uuid.optional(), relatedPersonId: uuid.optional() }).strict().parse(req.body);
  if (data.documentId && data.relatedPersonId) fail(400,'COMPLIANCE_SCREENING_SUBJECT_INVALID','El documento corresponde al cliente, no a la persona relacionada.');
  if (data.documentId && !hasPermission(auth,'clients.documents.view')) fail(403,'PERMISSION_DENIED','No tienes acceso al documento.');
  return withCompliance(req, async (db) => {
    await subject(db, req, data.clientId);
    const values = [auth.tenantId,data.clientId,auth.userId,data.requestId,data.observation,data.source,data.reason,
      data.documentId ?? null,data.relatedPersonId ?? null];
    const item = (await db.query<{ id: string }>(`INSERT INTO compliance_screening_pep
      (tenant_id,client_id,actor_id,request_id,observation,source,reason,document_id,related_person_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING RETURNING id`, values)).rows[0];
    if (!item) {
      const replay = (await db.query(`SELECT id FROM compliance_screening_pep
        WHERE (tenant_id,client_id,actor_id,request_id,observation,source,reason)=($1,$2,$3,$4,$5,$6,$7)
          AND document_id IS NOT DISTINCT FROM $8 AND related_person_id IS NOT DISTINCT FROM $9`, values)).rows[0];
      if (replay) return { id: replay.id };
      fail(409, 'COMPLIANCE_SCREENING_REQUEST_REUSED', 'La referencia de la consulta ya está en uso.');
    }
    await recordComplianceEvent(db, auth.tenantId, auth.userId, {
      action: 'SCREENING_PEP_OBSERVED', entityType: 'screening-pep', entityId: item.id, recordClass: 'COMPLIANCE_AUDIT',
      ...(data.relatedPersonId && { detail: { subject: 'RELATED_PERSON' } })
    });
    return item;
  });
}

export async function reviewPep(req: Request) {
  const auth=authOf(req);
  const id=uuid.parse(req.params.observationId);
  const input=z.object({decision:z.enum(['APPROVED','RETURNED']),reason}).strict().parse(req.body);
  return withCompliance(req,async db=>{
    const entry=(await db.query<{client_id:string;actor_id:string}>(`SELECT client_id,actor_id FROM compliance_screening_pep
      WHERE tenant_id=$1 AND id=$2 AND observation IN ('PEP','PEP_RELATED')`,[auth.tenantId,id])).rows[0];
    if(!entry) fail(404,'COMPLIANCE_SCREENING_NOT_FOUND','La verificación PEP no está disponible.');
    await subject(db,req,entry.client_id);
    if(entry.actor_id===auth.userId) fail(409,'COMPLIANCE_SCREENING_SELF_REVIEW','Otra persona debe efectuar la revisión.');
    const policy=(await db.query<{id:string|null}>('SELECT compliance_screening_pep_policy_199($1,$2) AS id',[auth.tenantId,auth.userId])).rows[0]!.id;
    if(!policy) fail(403,'COMPLIANCE_SCREENING_POLICY_REQUIRED','Se requiere una política vigente con aprobación formal y autorización de alta gerencia.');
    const changed=await db.query(`INSERT INTO compliance_screening_pep_reviews(tenant_id,observation_id,actor_id,policy_version_id,decision,reason)
      VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,[auth.tenantId,id,auth.userId,policy,input.decision,input.reason]);
    if(!changed.rowCount) {
      const prior=await db.query(`SELECT 1 FROM compliance_screening_pep_reviews
        WHERE (tenant_id,observation_id,actor_id,decision,reason)=($1,$2,$3,$4,$5)`,[auth.tenantId,id,auth.userId,input.decision,input.reason]);
      if(prior.rowCount) return {reviewed:true};
      fail(409,'COMPLIANCE_SCREENING_ALREADY_REVIEWED','La verificación PEP ya tiene una decisión.');
    }
    await recordComplianceEvent(db,auth.tenantId,auth.userId,{action:'SCREENING_PEP_REVIEWED',entityType:'screening-pep',entityId:id,
      recordClass:'COMPLIANCE_AUDIT',detail:{decision:input.decision,policyVersionId:policy}});
    return {reviewed:true};
  });
}
