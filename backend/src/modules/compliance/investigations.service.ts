import { clientNameSql } from '../../shared/client-display-name.js';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { branchContextOf } from '../branches/branch-access.service.js';
import { assignedPortfolioOnly, authOf } from '../../shared/http/request-helpers.js';
import { fail, withCompliance } from './compliance-context.js';
import { investigationDecision as decision, investigationSeverity as severity } from './investigation-policy.js';

const view = 'compliance.investigations.view';
const manage = 'compliance.investigations.manage';
const decide = 'compliance.investigations.decide';
const uuid = z.string().uuid();
const requiredReason = z.string().trim().min(10).max(2000);
const status = z.enum(['INVESTIGATING', 'ESCALATED', 'DISMISSED', 'CLOSED']);
const key = z.object({
  source: z.enum(['SCREENING', 'AML']), sourceId: uuid, candidate: z.coerce.number().int().min(-1).max(99)
});
const triage = key.extend({
  id: uuid, revision: z.number().int().nonnegative(), reason: requiredReason,
  assigneeId: uuid.nullable(), severity: severity.nullable(), investigationId: uuid.nullable()
}).strict();
const create = triage.omit({ investigationId: true }).extend({
  title: z.string().trim().min(3).max(180), internalUserId: uuid.nullable()
}).strict();
const event = z.object({ id: uuid, revision: z.number().int().nonnegative(), reason: requiredReason }).and(
  z.discriminatedUnion('action', [
    z.object({ action: z.literal('NOTE') }),
    z.object({ action: z.literal('ASSIGN'), assigneeId: uuid.nullable() }),
    z.object({ action: z.literal('DEADLINE'), dueOn: z.iso.date().nullable() }),
    z.object({ action: z.literal('PROPOSE'), decision }),
    z.object({ action: z.enum(['CONFIRM', 'DECLINE', 'WITHDRAW']), proposalId: uuid })
  ])
);
const pageSize = 25;
const paging = z.object({ before: z.string().max(320).optional() });
const cursor = z.tuple([z.string().max(45), uuid, z.string(), z.number()]);
type Cursor = z.infer<typeof cursor>;

function decodeCursor(value?: string): Cursor | null {
  if (!value) return null;
  try {
    const decoded = cursor.parse(JSON.parse(Buffer.from(value, 'base64url').toString()));
    if (!Number.isFinite(Date.parse(decoded[0]))) throw new Error('date');
    return decoded;
  } catch {
    return fail(400, 'C5_CURSOR', 'La página solicitada ya no es válida.');
  }
}

function page<T extends { cursorAt: string; cursorId: string; cursorSource?: string; cursorCandidate?: number }>(rows: T[]) {
  const items = rows.slice(0, pageSize);
  const last = items.at(-1);
  return {
    items,
    next: rows.length > pageSize && last
      ? Buffer.from(JSON.stringify([last.cursorAt, last.cursorId, last.cursorSource ?? '', last.cursorCandidate ?? 0])).toString('base64url')
      : null
  };
}

export async function investigationAccess(db: PoolClient, req: Request, permission = view) {
  const auth = authOf(req);
  if (branchContextOf(req)?.mode !== 'ALL' || assignedPortfolioOnly(req) ||
      !auth.permissions.includes(view) || !auth.permissions.includes(permission)) {
    fail(403, 'C5_SCOPE', 'Se requiere autorización de Cumplimiento y seleccionar Todas las sucursales.');
  }
  const access = await db.query<{ allowed: boolean }>(
    'SELECT compliance_investigation_actor_202($1,$2,$3) AS allowed', [auth.tenantId, auth.userId, permission]).catch((error: unknown) => {
    if ((error as {code?:string}).code === '42883') {
      fail(503, 'C5_SCHEMA_REQUIRED', 'Alertas e investigaciones estará disponible después de la actualización del esquema 202.');
    }
    throw error;
  });
  const allowed = access.rows[0]?.allowed;
  if (!allowed) fail(403, 'C5_SCOPE', 'Se requiere una designación vigente y autorización específica para esta acción.');
  return auth;
}

function notFound(): never {
  return fail(404, 'C5_NOT_FOUND', 'No se encontró el registro autorizado.');
}

const errors: Record<string, string> = {
  C5_STALE: 'El registro cambió. Actualiza la vista antes de continuar.',
  C5_ALERT_UNAVAILABLE: 'La alerta ya no está disponible para esta operación.',
  C5_POLICY_REQUIRED: 'La operación requiere una política institucional vigente y respaldada.',
  C5_ASSIGNEE: 'La persona seleccionada ya no es elegible.',
  C5_TRANSITION: 'La operación no está disponible en el estado actual.',
  C5_INDEPENDENT_REVIEW: 'La decisión exige otra persona autorizada con declaración vigente.'
};

async function write<T>(req: Request, permission: string, operation: (db: PoolClient, auth: ReturnType<typeof authOf>) => Promise<T>) {
  try {
    return await withCompliance(req, async db => operation(db, await investigationAccess(db, req, permission)));
  } catch (error) {
    const dbError = error as { message?: string; code?: string };
    if (dbError.message && errors[dbError.message]) fail(409, dbError.message, errors[dbError.message]!);
    if (dbError.message === 'C5_SCOPE' || dbError.code === '42501') fail(403, 'C5_SCOPE', 'No tienes autorización para esta operación.');
    if (dbError.code === '23505' || dbError.code === '23503') fail(409, 'C5_CONFLICT', 'El registro cambió o ya existe. Actualiza la vista.');
    throw error;
  }
}

const alertColumns = `s.source,s.source_id AS "sourceId",s.candidate,s.subject_kind AS "subjectKind",s.subject_id AS "subjectId",
  s.detected_at AS "detectedAt",s.label,s.source_decision AS "sourceDecision",
  CASE WHEN c.id IS NOT NULL THEN ${clientNameSql('c')} ELSE b.name END AS "subjectName", t.assignee_id AS "assigneeId",t.severity,t.severity_label AS "severityLabel",t.investigation_id AS "investigationId",
  coalesce(t.revision,0) AS revision, t.reason, u.name AS "assigneeName",
  s.detected_at::text AS "cursorAt",s.source_id AS "cursorId",s.source AS "cursorSource",s.candidate AS "cursorCandidate"`;
const alertJoins = `
  LEFT JOIN LATERAL (SELECT * FROM compliance_investigation_triage t WHERE
    (t.tenant_id,t.source,t.source_id,t.candidate)=(s.tenant_id,s.source,s.source_id,s.candidate)
    ORDER BY t.revision DESC LIMIT 1) t ON true
  LEFT JOIN clients c ON s.subject_kind='CLIENT' AND (c.tenant_id,c.id)=(s.tenant_id,s.subject_id)
  LEFT JOIN branches b ON s.subject_kind='BRANCH' AND (b.tenant_id,b.id)=(s.tenant_id,s.subject_id)
  LEFT JOIN users u ON u.id=t.assignee_id`;
const caseColumns = `i.id,i.title,i.subject_kind AS "subjectKind",i.subject_id AS "subjectId",
  CASE WHEN c.id IS NOT NULL THEN ${clientNameSql('c')} ELSE b.name END AS "subjectName",i.created_at AS "createdAt",i.created_at::text AS "cursorAt",i.id AS "cursorId",
  coalesce(e.status,'INVESTIGATING') AS status, coalesce(e.revision,0) AS revision,e.due_on::text AS "dueOn",
  e.assignee_id AS "assigneeId",u.name AS "assigneeName",e.pending_id AS "pendingId",
  p.actor_id AS "proposerId",p.proposal AS "pendingDecision",p.reason AS "pendingReason"`;
const caseJoins = `
  LEFT JOIN LATERAL (SELECT * FROM compliance_investigation_events e WHERE (e.tenant_id,e.investigation_id)=(i.tenant_id,i.id)
    ORDER BY e.revision DESC LIMIT 1) e ON true
  LEFT JOIN compliance_investigation_events p ON (p.tenant_id,p.id)=(i.tenant_id,e.pending_id)
  LEFT JOIN users u ON u.id=e.assignee_id
  LEFT JOIN clients c ON i.subject_kind='CLIENT' AND (c.tenant_id,c.id)=(i.tenant_id,i.subject_id)
  LEFT JOIN branches b ON i.subject_kind='BRANCH' AND (b.tenant_id,b.id)=(i.tenant_id,i.subject_id)`;

export function overview(req: Request) {
  return withCompliance(req, async db => {
    const auth = await investigationAccess(db, req);
    const policy = (await db.query<{ id: string; content: Record<string, unknown> }>(
      'SELECT * FROM compliance_investigation_policy_202($1)', [auth.tenantId])).rows[0];
    const actions = z.array(decision).safeParse(policy?.content.actions);
    const severities = z.record(severity, z.string().trim().min(1).max(100)).safeParse(policy?.content.severities);
    const officers = (await db.query(`SELECT DISTINCT u.id,u.name FROM compliance_officer_designations d
        JOIN users u ON u.id=d.user_id WHERE d.tenant_id=$1 AND d.status='ACTIVE'
        AND compliance_investigation_actor_202(d.tenant_id,d.user_id,$2) ORDER BY u.name,u.id`, [auth.tenantId,view])).rows;
    return {
      actorId: auth.userId, officers, canManage: auth.permissions.includes(manage), canDecide: auth.permissions.includes(decide),
      policy: policy ? { id: policy.id, actions: actions.data ?? [], severities: severities.data ?? {}, allowDeadline: policy.content.allowDeadline === true } : null
    };
  }, { readOnlySnapshot: true });
}

export function alerts(req: Request) {
  const filters = paging.extend({
    source: key.shape.source.optional(),
    state: z.enum(['PENDING','REFERRED','LINKED','FALSE_POSITIVE']).optional(),
    severity: severity.optional(), assigneeId: uuid.optional(), investigationId: uuid.optional()
  }).parse(req.query);
  const next = decodeCursor(filters.before);
  return withCompliance(req, async db => {
    const auth = await investigationAccess(db, req);
    const rows = (await db.query(`SELECT ${alertColumns} FROM compliance_investigation_sources s ${alertJoins}
      WHERE s.tenant_id=$1 AND ($2::text IS NULL OR s.source=$2)
        AND ($3::text IS NULL OR $3=(CASE WHEN s.source_decision='FALSE_POSITIVE' THEN 'FALSE_POSITIVE'
          WHEN t.investigation_id IS NOT NULL THEN 'LINKED' WHEN s.source_decision IS NOT NULL THEN 'REFERRED' ELSE 'PENDING' END))
        AND ($4::text IS NULL OR t.severity=$4) AND ($5::uuid IS NULL OR t.assignee_id=$5)
        AND ($6::uuid IS NULL OR t.investigation_id=$6)
        AND ($7::timestamptz IS NULL OR (s.detected_at,s.source_id,s.source,s.candidate)<($7,$8,$9,$10))
      ORDER BY s.detected_at DESC,s.source_id DESC,s.source DESC,s.candidate DESC LIMIT ${pageSize+1}`,
    [auth.tenantId,filters.source??null,filters.state??null,filters.severity??null,filters.assigneeId??null,filters.investigationId??null,
      ...(next??[null,null,null,null])])).rows;
    return page(rows);
  }, { readOnlySnapshot: true });
}

export function cases(req: Request) {
  const filters = paging.extend({ status: status.optional(), assigneeId: uuid.optional(), source: key.shape.source.optional(),
    sourceId: uuid.optional(), candidate: key.shape.candidate.optional() }).parse(req.query);
  const sourceKey = filters.source ? key.parse(filters) : null;
  const next = decodeCursor(filters.before);
  return withCompliance(req, async db => {
    const auth = await investigationAccess(db, req);
    const rows = (await db.query(`SELECT ${caseColumns} FROM compliance_investigations i ${caseJoins}
      WHERE i.tenant_id=$1 AND ($2::text IS NULL OR coalesce(e.status,'INVESTIGATING')=$2) AND ($3::uuid IS NULL OR e.assignee_id=$3)
        AND ($4::text IS NULL OR EXISTS (SELECT 1 FROM compliance_investigation_sources s
           WHERE (s.tenant_id,s.source,s.source_id,s.candidate,s.subject_kind,s.subject_id)=(i.tenant_id,$4,$5,$6,i.subject_kind,i.subject_id)))
        AND ($7::timestamptz IS NULL OR (i.created_at,i.id)<($7,$8))
      ORDER BY i.created_at DESC,i.id DESC LIMIT ${pageSize+1}`,
    [auth.tenantId,filters.status??null,filters.assigneeId??null,sourceKey?.source??null,sourceKey?.sourceId??null,sourceKey?.candidate??null,
      next?.[0]??null,next?.[1]??null])).rows;
    return page(rows);
  }, { readOnlySnapshot: true });
}

export function details(req: Request) {
  const id = uuid.parse(req.params.investigationId);
  return withCompliance(req, async db => {
    const auth = await investigationAccess(db, req);
    return (await db.query(`SELECT ${caseColumns} FROM compliance_investigations i ${caseJoins} WHERE (i.tenant_id,i.id)=($1,$2)`,
      [auth.tenantId,id])).rows[0] ?? notFound();
  }, { readOnlySnapshot: true });
}

export function history(req: Request) {
  const id = uuid.parse(req.params.investigationId);
  const next = decodeCursor(paging.parse(req.query).before);
  return withCompliance(req, async db => {
    const auth = await investigationAccess(db, req);
    const rows = (await db.query(`WITH events AS (
      SELECT e.id,e.created_at,e.actor_id,e.action,e.reason,e.payload,e.policy_version_id
        FROM compliance_investigation_events e WHERE (e.tenant_id,e.investigation_id)=($1,$2)
      UNION ALL
      SELECT t.id,t.created_at,t.actor_id,'TRIAGE',t.reason,
        jsonb_build_object('source',t.source,'sourceId',t.source_id,'candidate',t.candidate,'severity',t.severity,'assigneeId',t.assignee_id),
        t.policy_version_id FROM compliance_investigation_triage t WHERE (t.tenant_id,t.investigation_id)=($1,$2)
      UNION ALL
      SELECT i.id,i.created_at,i.created_by,'OPEN','Expediente abierto','{}'::jsonb,NULL::uuid
        FROM compliance_investigations i WHERE (i.tenant_id,i.id)=($1,$2))
      SELECT e.id,e.created_at AS "createdAt",e.created_at::text AS "cursorAt",e.id AS "cursorId",e.action,e.reason,e.payload,
        e.policy_version_id AS "policyVersionId",u.name AS "actorName"
      FROM events e LEFT JOIN users u ON u.id=e.actor_id
      WHERE ($3::timestamptz IS NULL OR (e.created_at,e.id)<($3,$4))
      ORDER BY e.created_at DESC,e.id DESC LIMIT ${pageSize+1}`,[auth.tenantId,id,next?.[0]??null,next?.[1]??null])).rows;
    return page(rows);
  }, { readOnlySnapshot: true });
}

export function sourceDetail(req: Request) {
  const ref = key.parse(req.params);
  const { offset } = z.object({ offset:z.coerce.number().int().nonnegative().max(2147483600).default(0) }).parse(req.query);
  return withCompliance(req, async db => {
    const auth = await investigationAccess(db, req);
    const exists = (await db.query(`SELECT 1 FROM compliance_investigation_sources
      WHERE (tenant_id,source,source_id,candidate)=($1,$2,$3,$4)`,[auth.tenantId,ref.source,ref.sourceId,ref.candidate])).rowCount;
    if (!exists) notFound();
    if (ref.source==='SCREENING') return (await db.query(`SELECT coverage, candidates->$3::int AS candidate,
      policy_version_id AS "policyVersionId", incomplete FROM compliance_screening_checks WHERE (tenant_id,id)=($1,$2)`,
      [auth.tenantId,ref.sourceId,ref.candidate])).rows[0] ?? notFound();
    const result = (await db.query(`SELECT f.currency,f.operational_date::text AS "operationalDate",f.measurements,a.code,a.version,
      f.rule_id AS "ruleId",f.run_id AS "runId",jsonb_array_length(f.evidence) AS total,
      (SELECT coalesce(jsonb_agg(o.value ORDER BY o.ordinality),'[]') FROM
         (SELECT x.value,x.ordinality FROM jsonb_array_elements(f.evidence) WITH ORDINALITY x(value,ordinality)
           OFFSET $3 LIMIT ${pageSize}) o) AS operations
      FROM compliance_aml_findings f JOIN compliance_aml_rules a ON (a.tenant_id,a.id)=(f.tenant_id,f.rule_id)
      WHERE (f.tenant_id,f.id)=($1,$2)`,[auth.tenantId,ref.sourceId,offset])).rows[0];
    return result ?? notFound();
  }, { readOnlySnapshot: true });
}

type Triage = z.infer<typeof triage>;

function triageValues(tenant: string, actor: string, body: Triage) {
  return [tenant,body.id,body.source,body.sourceId,body.candidate,body.revision,body.investigationId,
    body.assigneeId,body.severity,body.reason,actor];
}

async function saveTriage(db: PoolClient, tenant: string, actor: string, body: Triage) {
  const values = triageValues(tenant,actor,body);
  const previous = (await db.query(`SELECT revision FROM compliance_investigation_triage
    WHERE (tenant_id,id,source,source_id,candidate,revision,reason,actor_id)=($1,$2,$3,$4,$5,$6::int+1,$10,$11)
      AND investigation_id IS NOT DISTINCT FROM $7::uuid AND assignee_id IS NOT DISTINCT FROM $8::uuid
      AND severity IS NOT DISTINCT FROM $9::text`,values)).rows[0];
  if (previous) return previous;
  return (await db.query(`INSERT INTO compliance_investigation_triage(
    tenant_id,id,source,source_id,candidate,revision,investigation_id,assignee_id,severity,reason,actor_id)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING revision`,values)).rows[0];
}

export function updateAlert(req: Request) {
  const body = triage.parse(req.body);
  return write(req,manage, async (db,auth) => {
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,202))', [`c5-request:${auth.tenantId}:${body.id}`]);
    return saveTriage(db,auth.tenantId,auth.userId,body);
  });
}

export function openCase(req: Request) {
  const body = create.parse(req.body);
  return write(req,manage, async (db,auth) => {
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,202))', [`c5-request:${auth.tenantId}:${body.id}`]);
    const row = (await db.query(`SELECT subject_kind,subject_id FROM compliance_investigation_sources
      WHERE (tenant_id,source,source_id,candidate)=($1,$2,$3,$4)`,[auth.tenantId,body.source,body.sourceId,body.candidate])).rows[0] ?? notFound();
    const existing = (await db.query('SELECT title,created_by,internal_user_id FROM compliance_investigations WHERE (tenant_id,id)=($1,$2)',
      [auth.tenantId,body.id])).rows[0];
    if (existing) {
      if (existing.title!==body.title || existing.created_by!==auth.userId || existing.internal_user_id!==body.internalUserId)
        fail(409,'C5_CONFLICT','La solicitud corresponde a otro expediente.');
      // An existing case must only return a replay of its original triage event.
      const first = (await db.query('SELECT source,source_id,candidate FROM compliance_investigation_triage WHERE (tenant_id,id)=($1,$2)',
        [auth.tenantId,body.id])).rows[0];
      if (!first || first.source!==body.source || first.source_id!==body.sourceId || first.candidate!==body.candidate)
        fail(409,'C5_CONFLICT','La solicitud corresponde a otro expediente.');
    } else {
      await db.query(`INSERT INTO compliance_investigations(tenant_id,id,subject_kind,subject_id,internal_user_id,title,created_by)
        VALUES($1,$2,$3,$4,$5,$6,$7)`,[auth.tenantId,body.id,row.subject_kind,row.subject_id,body.internalUserId,body.title,auth.userId]);
    }
    await saveTriage(db,auth.tenantId,auth.userId,{...body,investigationId:body.id});
    return { id:body.id };
  });
}

export function addEvent(req: Request) {
  const id = uuid.parse(req.params.investigationId);
  const { id: requestId, revision, reason, action, ...payload } = event.parse(req.body);
  return write(req,action==='CONFIRM'||action==='DECLINE'?decide:manage, async (db,auth) => {
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,202))', [`c5-request:${auth.tenantId}:${requestId}`]);
    const values = [auth.tenantId,requestId,id,revision,action,reason,JSON.stringify(payload),auth.userId];
    const previous = (await db.query(`SELECT id,revision FROM compliance_investigation_events
      WHERE (tenant_id,id,investigation_id,revision,action,reason,payload,actor_id)=($1,$2,$3,$4::int+1,$5,$6,$7::jsonb,$8)`,values)).rows[0];
    if (previous) return previous;
    return (await db.query(`INSERT INTO compliance_investigation_events(tenant_id,id,investigation_id,revision,action,reason,payload,actor_id)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id,revision`,values)).rows[0];
  });
}
