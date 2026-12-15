import { createHash } from 'node:crypto';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { authOf, assignedPortfolioOnly } from '../../shared/http/request-helpers.js';
import { branchContextOf } from '../branches/branch-access.service.js';
import { clientNameSql } from '../../shared/client-display-name.js';
import { makeComplianceFile, sha256 } from './compliance-report-files.js';
import { fail, withCompliance } from './compliance-context.js';
import { cashWindows, regulatoryPolicy, regulatoryPolicyCode, rosDeadline, rteDeadline, type CashFact } from './regulatory-reporting.logic.js';

const view = 'compliance.reports.view';
const prepare = 'compliance.reports.prepare';
const approve = 'compliance.reports.approve';
const release = 'compliance.reports.export';
const uuid = z.string().uuid();
const day = z.iso.date();
const month = z.string().regex(/^20\d\d-(0[1-9]|1[0-2])$/);
const reason = z.string().trim().min(10).max(2000);
const narrative = z.string().trim().min(10).max(12000);
const kind = z.enum(['ROS','RTE']);
const related = z.array(uuid).max(20).default([]);
const content = z.object({
  operationDay: day.nullable().default(null),
  operationReferences: z.string().trim().max(4000).default(''),
  conclusion: narrative,
  limitationsAcknowledged: z.boolean().default(false)
}).strict();
const creation = z.discriminatedUnion('kind',[
  z.object({kind:z.literal('ROS'),id:uuid,investigationId:uuid,reason,content,relatedClients:related,relatedUsers:related}).strict(),
  z.object({kind:z.literal('RTE'),id:uuid,beneficiaryId:uuid,month,reason,content}).strict()
]);
const revision = z.object({id:uuid,revision:z.number().int().min(1),reason});
const command = z.discriminatedUnion('event',[
  revision.extend({event:z.enum(['SUBMIT','RETURN','APPROVE','EXPORT'])}).strict(),
  revision.extend({event:z.literal('CORRECT'),content}).strict(),
  revision.extend({event:z.literal('RECORD'),receipt:z.object({
    reference:z.string().trim().min(3).max(300),sha256:z.string().regex(/^[0-9a-f]{64}$/),filedOn:day
  }).strict()}).strict()
]);
type Content = z.infer<typeof content>;
type Report = {
  id:string; kind:z.infer<typeof kind>; investigationId:string|null; beneficiaryId:string|null; period:string|null;
  relatedClients:string[]; relatedUsers:string[]; status:string; revision:number; makerId:string; snapshot:Record<string,unknown>;
};

async function access(db: PoolClient, req:Request, permission = view) {
  const auth = authOf(req);
  if (auth.isTenantOwner === true || !auth.permissions.includes(view) || !auth.permissions.includes(permission) ||
      branchContextOf(req)?.mode!=='ALL' || assignedPortfolioOnly(req)) {
    fail(403,'C6_SCOPE','El área requiere autorización específica y el contexto de Todas las sucursales.');
  }
  const granted = await db.query<{allowed:boolean}>('SELECT compliance_investigation_actor_202($1,$2,$3) AS allowed',
    [auth.tenantId,auth.userId,permission]);
  if (!granted.rows[0]?.allowed) fail(403,'C6_SCOPE','Se requiere una designación de cumplimiento vigente.');
  return auth;
}

const messages:Record<string,string> = {
  C6_STALE:'El reporte cambió. Vuelve a consultarlo.',
  C6_CASE_NOT_ESCALATED:'Abre el reporte desde una investigación escalada y autorizada.',
  C6_INDEPENDENT_REVIEW:'La revisión corresponde a otra persona autorizada con declaración vigente.',
  C6_TRANSITION:'La acción no está disponible en este estado.',
  C6_RTE_INCOMPLETE:'El reporte requiere una ventana sobre el umbral, tipos de cambio completos y validación de cobertura.',
  C6_RECEIPT_REQUIRED:'Registra una constancia válida y una fecha de presentación ya ocurrida.'
};

async function write<T>(req:Request, permission:string, work:(db:PoolClient,auth:ReturnType<typeof authOf>)=>Promise<T>) {
  try { return await withCompliance(req, async db => work(db,await access(db,req,permission))); }
  catch (error) {
    const {message,code} = error as {message?:string;code?:string};
    if (message && messages[message]) fail(409,message,messages[message]!);
    if (message==='C6_SCOPE' || code==='42501') fail(403,'C6_SCOPE','No tienes autorización para esta acción.');
    if (code==='23505') fail(409,'C6_CONFLICT','El origen seleccionado no está disponible para iniciar otro reporte.');
    throw error;
  }
}

async function approvedPolicy(db:PoolClient,tenant:string,lock=false) {
  const row = (await db.query<{id:string;content:string;sha256:string}>(`SELECT v.id,v.content,v.content_sha256 AS sha256
    FROM compliance_policy_versions v JOIN compliance_policies p ON (p.tenant_id,p.id)=(v.tenant_id,v.policy_id)
    WHERE v.tenant_id=$1 AND p.code=$2 AND p.category='REPORTING' AND v.status='APPROVED'
      AND v.prepared_by<>v.decided_by AND v.effective_from<=(now() AT TIME ZONE 'America/Santo_Domingo')::date
      AND coalesce(v.review_due_on,'infinity'::date)>=(now() AT TIME ZONE 'America/Santo_Domingo')::date
      AND EXISTS(SELECT 1 FROM compliance_evidence e WHERE (e.tenant_id,e.target_id)=(v.tenant_id,v.id) AND e.target_type='POLICY_VERSION')
    ORDER BY v.version DESC LIMIT 1 ${lock?'FOR SHARE OF v':''}`,[tenant,regulatoryPolicyCode])).rows[0];
  if (!row) return null;
  try { return {id:row.id,sha256:row.sha256,policy:regulatoryPolicy.parse(JSON.parse(row.content))}; }
  catch { return null; }
}

const reportColumns = `r.id,r.kind,r.investigation_id AS "investigationId",r.beneficiary_id AS "beneficiaryId",r.period_start::text AS period,
  r.related_clients AS "relatedClients",r.related_users AS "relatedUsers",e.revision,e.status,e.maker_id AS "makerId",d.snapshot`;
const reportFrom = `  FROM compliance_regulatory_reports r
  JOIN LATERAL (SELECT revision,status,maker_id FROM compliance_regulatory_report_events
     WHERE (tenant_id,report_id)=(r.tenant_id,r.id) ORDER BY revision DESC LIMIT 1) e ON true
  JOIN LATERAL (SELECT snapshot FROM compliance_regulatory_report_events
     WHERE (tenant_id,report_id)=(r.tenant_id,r.id) AND snapshot IS NOT NULL ORDER BY revision DESC LIMIT 1) d ON true`;

async function report(db:PoolClient,tenant:string,id:string) {
  return (await db.query<Report>(`SELECT ${reportColumns} ${reportFrom} WHERE (r.tenant_id,r.id)=($1,$2)`,[tenant,id])).rows[0]
    ?? fail(404,'C6_NOT_FOUND','No se encontró el reporte autorizado.');
}

async function rosSnapshot(db:PoolClient, tenant:string, id:string, draft:Content, dayNow:string, procedure:Awaited<ReturnType<typeof approvedPolicy>>) {
  if (!draft.operationDay || draft.operationDay>dayNow) fail(422,'C6_OPERATION_DAY','Indica la fecha de la operación realizada o intentada.');
  const original = (await db.query(`SELECT i.title,i.subject_kind AS "subjectKind",i.subject_id AS "subjectId", e.reason AS "escalationBasis",
    e.id AS "escalationEventId",e.policy_version_id AS "escalationPolicyVersionId"
    FROM compliance_investigations i JOIN LATERAL (SELECT id,reason,policy_version_id FROM compliance_investigation_events
      WHERE (tenant_id,investigation_id)=(i.tenant_id,i.id) AND action='CONFIRM' AND proposal='ESCALATE' AND status='ESCALATED'
      ORDER BY revision DESC LIMIT 1) e ON true
    WHERE (i.tenant_id,i.id)=($1,$2)`,
    [tenant,id])).rows[0] ?? fail(404,'C6_NOT_FOUND','No se encontró la investigación escalada.');
  const sources = (await db.query(`SELECT DISTINCT source,source_id AS "sourceId",candidate FROM compliance_investigation_triage
    WHERE (tenant_id,investigation_id)=($1,$2) ORDER BY source, "sourceId",candidate LIMIT 501`,[tenant,id])).rows;
  const evidence = (await db.query(`SELECT id,title,sha256,created_at AS "createdAt" FROM compliance_evidence
    WHERE (tenant_id,target_id)=($1,$2) AND target_type='INVESTIGATION' ORDER BY created_at,id LIMIT 501`,[tenant,id])).rows;
  if (sources.length>500 || evidence.length>500) fail(409,'C6_SNAPSHOT_LIMIT','El caso supera la capacidad segura de preparación.');
  return { original,sources,evidence,dueOn:rosDeadline(draft.operationDay,procedure?.policy.calendar),
    deadlineBasis:'Ley 155-17, artículo 55' };
}

async function rteApplicable(db:PoolClient,tenant:string,period?:string) {
  return (await db.query<{valid:boolean}>(`SELECT EXISTS(SELECT 1 FROM compliance_regulatory_profiles
    WHERE tenant_id=$1 AND status='APPROVED' AND jurisdiction='DO' AND obligated_status='OBLIGATED'
      AND institution_type NOT LIKE 'CASINO%'
      AND effective_from<=coalesce($2::date,(now() AT TIME ZONE 'America/Santo_Domingo')::date)
      AND (effective_until IS NULL OR effective_until>=coalesce(
        ($2::date + interval '1 month - 1 day')::date,(now() AT TIME ZONE 'America/Santo_Domingo')::date))) AS valid`,
    [tenant,period?`${period}-01`:null])).rows[0]?.valid===true;
}

async function rteSnapshot(db:PoolClient,tenant:string, beneficiary:string, period:string, draft:Content, procedure:Awaited<ReturnType<typeof approvedPolicy>>) {
  if (!procedure || !await rteApplicable(db,tenant,period)) fail(409,'C6_POLICY_REQUIRED','El RTE requiere un perfil de sujeto obligado y un procedimiento aplicables al período.');
  const {rows} = await db.query<CashFact>(`SELECT ref_key AS ref,currency,amount::text,recorded_at::text AS "occurredAt",
     day::text,reversed_at::text AS "reversedAt",branch_id AS "branchId"
     FROM compliance_aml_operations
     WHERE tenant_id=$1 AND client_id=$2 AND channel='CASH'
       AND kind IN ('PAYMENT','DISBURSEMENT','DEPOSIT','WITHDRAWAL')
       AND day >= $3::date-1 AND day < $3::date+interval '1 month'
     ORDER BY recorded_at,ref_key LIMIT 5001`,[tenant,beneficiary,`${period}-01`]);
  if (rows.length>5000) fail(409,'C6_SNAPSHOT_LIMIT','El período supera la capacidad segura de preparación.');
  const cash = cashWindows(rows,period,procedure.policy);
  const calendarDate = new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Santo_Domingo'});
  const inconsistent = rows.filter(row => calendarDate.format(new Date(row.occurredAt))!==row.day).map(row=>row.ref);
  return { cash:{...cash,complete:cash.complete && inconsistent.length===0 && draft.limitationsAcknowledged},
    inconsistentDates:inconsistent, dueOn:rteDeadline(period),deadlineBasis:'Ley 155-17, artículos 52–54' };
}

async function makeSnapshot(db:PoolClient,tenant:string,origin:Pick<Report,'kind'|'investigationId'|'beneficiaryId'|'period'>,draft:Content) {
  const proc=await approvedPolicy(db,tenant,true);
  const { today } = (await db.query<{today:string}>(`SELECT (now() AT TIME ZONE 'America/Santo_Domingo')::date::text AS today`)).rows[0]!;
  if (origin.kind==='RTE' && origin.period!.slice(0,7)>=today.slice(0,7)) fail(422,'C6_PERIOD_OPEN','Elige un mes cerrado.');
  const originData = origin.kind==='ROS' ? await rosSnapshot(db,tenant,origin.investigationId!,draft,today,proc)
    : await rteSnapshot(db,tenant,origin.beneficiaryId!,origin.period!.slice(0,7),draft,proc);
  return {format:'INTERNAL_PREPARATION',kind:origin.kind,officialSubmissionReady:false,procedureId:proc?.id??null,
    procedureSha256:proc?.sha256??null,remindDays:proc?.policy.remindDays??null,...draft,...originData};
}

async function append(db:PoolClient,tenant:string,actor:string,id:string,requestId:string,next:number,event:string,why:string,snapshot:unknown=null,receipt:unknown=null) {
  return (await db.query(`INSERT INTO compliance_regulatory_report_events(tenant_id,id,report_id,revision,event,actor_id,reason,snapshot,receipt)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb) RETURNING id,revision,status`,
    [tenant,requestId,id,next,event,actor,why,snapshot,receipt])).rows[0];
}

export function list(req:Request) {
  const filter=z.object({kind:kind.optional(),status:z.enum(['DRAFT','IN_REVIEW','APPROVED','EXPORTED','RECORDED']).optional(),
    page:z.coerce.number().int().min(1).max(1000).default(1)}).parse(req.query);
  return withCompliance(req,async db=>{
    const auth=await access(db,req);
    const result=await db.query(`SELECT r.id,r.kind,e.status,e.revision,r.period_start::text AS period,d.snapshot->>'dueOn' AS "dueOn",
      d.snapshot->>'remindDays' AS "remindDays",d.snapshot->'original'->>'title' AS title,r.created_at AS "createdAt"
      ${reportFrom}
      WHERE r.tenant_id=$1 AND ($2::text IS NULL OR r.kind=$2) AND ($3::text IS NULL OR e.status=$3)
      ORDER BY r.created_at DESC,r.id DESC LIMIT 26 OFFSET $4`,[auth.tenantId,filter.kind??null,filter.status??null,25*(filter.page-1)]);
    const policy=await approvedPolicy(db,auth.tenantId);
    const {today}=(await db.query<{today:string}>(`SELECT (now() AT TIME ZONE 'America/Santo_Domingo')::date::text AS today`)).rows[0]!;
    return { items:result.rows.slice(0,25),more:result.rows.length>25,today,actorId:auth.userId,hasPolicy:!!policy && await rteApplicable(db,auth.tenantId),
      canPrepare:auth.permissions.includes(prepare),canApprove:auth.permissions.includes(approve),canExport:auth.permissions.includes(release) };
  },{readOnlySnapshot:true});
}

export function origins(req:Request) {
  const query=z.discriminatedUnion('kind',[
    z.object({kind:z.literal('ROS')}),
    z.object({kind:z.literal('RTE'),month,search:z.string().trim().min(2).max(80)})
  ]).parse(req.query);
  return withCompliance(req,async db=>{
    const auth=await access(db,req,prepare);
    if(query.kind==='ROS') return (await db.query(`SELECT i.id,i.title AS label FROM compliance_investigations i
        JOIN LATERAL(SELECT status FROM compliance_investigation_events WHERE (tenant_id,investigation_id)=(i.tenant_id,i.id)
         ORDER BY revision DESC LIMIT 1) e ON e.status='ESCALATED'
        WHERE i.tenant_id=$1 AND NOT EXISTS(SELECT 1 FROM compliance_regulatory_reports r
          WHERE (r.tenant_id,r.investigation_id)=(i.tenant_id,i.id))
        ORDER BY i.created_at DESC,i.id LIMIT 30`,[auth.tenantId])).rows;
    if (!await rteApplicable(db,auth.tenantId,query.month) || !await approvedPolicy(db,auth.tenantId)) {
      fail(409,'C6_POLICY_REQUIRED','El RTE requiere un perfil y un procedimiento aplicables al período.');
    }
    return (await db.query(`SELECT c.id,${clientNameSql('c')} AS label FROM clients c
      WHERE c.tenant_id=$1 AND NOT c.is_anonymized AND NOT c.is_archived AND strpos(lower(${clientNameSql('c')}),lower($2))>0
        AND NOT user_client_conflicted_161(c.tenant_id,$4,c.id)
        AND EXISTS(SELECT 1 FROM compliance_aml_operations o WHERE o.tenant_id=c.tenant_id AND o.client_id=c.id
           AND o.channel='CASH' AND o.kind IN ('PAYMENT','DISBURSEMENT','DEPOSIT','WITHDRAWAL')
           AND o.day >= $3::date AND o.day < $3::date+interval '1 month')
      ORDER BY label,c.id LIMIT 30`,[auth.tenantId,query.search,`${query.month}-01`,auth.userId])).rows;
  },{readOnlySnapshot:true});
}

export function details(req:Request) {
  const id=uuid.parse(req.params.reportId);
  const version=z.coerce.number().int().positive().optional().parse(req.query.version);
  const page=z.coerce.number().int().min(1).max(1000).default(1).parse(req.query.page);
  return withCompliance(req,async db=>{
    const auth=await access(db,req);
    const current=await report(db,auth.tenantId,id);
    const {rows}=await db.query(`SELECT e.id,e.revision,e.event,e.status,e.reason,e.created_at AS "createdAt",
      e.snapshot_sha256 AS "sha256",e.receipt,
      CASE WHEN e.revision=$4::int THEN e.snapshot END AS snapshot,u.name AS "actorName"
      FROM compliance_regulatory_report_events e JOIN users u ON u.id=e.actor_id
      WHERE (e.tenant_id,e.report_id)=($1,$2) ORDER BY e.revision DESC LIMIT 16 OFFSET $3`,
    [auth.tenantId,id,(page-1)*15,version??null]);
    return {report:current,history:rows.slice(0,15),more:rows.length>15};
  },{readOnlySnapshot:true});
}

async function lockRequest(db:PoolClient, tenant:string,id:string) {
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,203))',[`c6-request:${tenant}:${id}`]);
}
function intent(value:unknown) { return createHash('sha256').update(JSON.stringify(value)).digest('hex'); }

export function create(req:Request) {
  const data=creation.parse(req.body);
  return write(req,prepare,async (db,auth)=>{
    await lockRequest(db,auth.tenantId,data.id);
    const {kind,id}=data;
    const current=(await db.query(`SELECT snapshot->>'requestHash' AS hash FROM compliance_regulatory_report_events
      WHERE (tenant_id,id,actor_id)=($1,$2,$3)`,[auth.tenantId,id,auth.userId])).rows[0];
    if (current?.hash===intent(data)) return {id};
    if (current) fail(409,'C6_CONFLICT','El identificador ya se utilizó con otros datos.');
    const origin=kind==='ROS' ? {kind,investigationId:data.investigationId,beneficiaryId:null,period:null}
      : {kind,investigationId:null,beneficiaryId:data.beneficiaryId,period:`${data.month}-01`};
    await db.query(`INSERT INTO compliance_regulatory_reports(tenant_id,id,kind,investigation_id,beneficiary_id,period_start,
      prepared_by,related_clients,related_users) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [auth.tenantId,id,kind,origin.investigationId,origin.beneficiaryId,origin.period,auth.userId,
      kind==='ROS'?data.relatedClients:[],kind==='ROS'?data.relatedUsers:[]]);
    const snapshot=await makeSnapshot(db,auth.tenantId,origin,data.content);
    await append(db,auth.tenantId,auth.userId,id,id,1,'DRAFT',data.reason,{...snapshot,requestHash:intent(data)});
    return {id};
  });
}

export function transition(req:Request) {
  const id=uuid.parse(req.params.reportId);
  const data=command.parse(req.body);
  const permission=data.event==='APPROVE'||data.event==='RETURN'?approve:data.event==='EXPORT'||data.event==='RECORD'?release:prepare;
  return write(req,permission,async (db,auth)=>{
    await lockRequest(db,auth.tenantId,data.id);
    const current=await report(db,auth.tenantId,id);
    if (current.kind==='RTE' && (data.event==='APPROVE'||data.event==='SUBMIT') &&
        !await rteApplicable(db,auth.tenantId,current.period!.slice(0,7))) {
      fail(409,'C6_POLICY_REQUIRED','El perfil regulatorio ya no acredita la aplicabilidad al período.');
    }
    const previous=(await db.query(`SELECT id,revision,status,event,reason,snapshot,receipt FROM compliance_regulatory_report_events
      WHERE (tenant_id,id,report_id,actor_id)=($1,$2,$3,$4)`,[auth.tenantId,data.id,id,auth.userId])).rows[0];
    const replay=previous && previous.event===data.event && previous.reason===data.reason && previous.revision===data.revision+1 &&
      (data.event!=='CORRECT'||previous.snapshot?.requestHash===intent(data)) &&
      (data.event!=='RECORD'||Object.entries(data.receipt).every(([key,value])=>previous.receipt?.[key]===value));
    if(previous&&!replay) fail(409,'C6_CONFLICT','El identificador ya se utilizó con otros datos.');
    const snapshot=data.event==='CORRECT'&&!previous?{...await makeSnapshot(db,auth.tenantId,current,data.content),requestHash:intent(data)}:null;
    const result=previous??await append(db,auth.tenantId,auth.userId,id,data.id,data.revision+1,data.event,data.reason,
      snapshot,data.event==='RECORD'?data.receipt:null);
    if(data.event!=='EXPORT') return {id,revision:result.revision,status:result.status};
    const exported=(await db.query(`SELECT snapshot::text AS snapshot, snapshot_sha256 AS sha256 FROM compliance_regulatory_report_events
      WHERE (tenant_id,report_id)=($1,$2) AND revision < $3 AND snapshot IS NOT NULL ORDER BY revision DESC LIMIT 1`,
      [auth.tenantId,id,result.revision])).rows[0];
    return {id,kind:current.kind,format:'INTERNAL_PREPARATION',officialSubmissionReady:false,revision:result.revision,
      snapshot:exported.snapshot,sha256:exported.sha256,relatedClients:current.relatedClients,relatedUsers:current.relatedUsers};
  });
}

/** Render an already released and still-current C6 revision without another transition. */
export async function releasedReportFile(req: Request) {
  const { reportId: id, revision } = z.object({ reportId: uuid,
    revision: z.number().int().positive().max(2147483647) }).strict().parse(req.body);
  async function load(db: PoolClient) {
    const auth = await access(db, req, release);
    const current = await report(db, auth.tenantId, id);
    if (revision !== current.revision || !['EXPORTED', 'RECORDED'].includes(current.status)) {
      fail(409, 'C6_FILE_REVISION', 'Selecciona una revisión vigente expedida por el flujo interno.');
    }
    const sealed = (await db.query<{
      snapshot: string; sha256: string; snapshotRevision: number; approvalRevision: number;
    }>(`
      SELECT d.snapshot::text AS snapshot,d.snapshot_sha256 AS sha256,
        d.revision AS "snapshotRevision",a.revision AS "approvalRevision"
      FROM compliance_regulatory_report_events d
      JOIN LATERAL (
        SELECT e.revision FROM compliance_regulatory_report_events e
        WHERE (e.tenant_id,e.report_id)=(d.tenant_id,d.report_id)
          AND e.revision>d.revision AND e.revision<=$3 AND e.event='APPROVE' AND e.actor_id<>d.actor_id
        ORDER BY e.revision DESC LIMIT 1
      ) a ON true
      WHERE (d.tenant_id,d.report_id)=($1,$2) AND d.revision=(
        SELECT max(e.revision) FROM compliance_regulatory_report_events e
        WHERE (e.tenant_id,e.report_id)=($1,$2) AND e.snapshot IS NOT NULL AND e.revision<=$3)`,
      [auth.tenantId,id,revision])).rows[0];
    if (!sealed || sha256(sealed.snapshot) !== sealed.sha256) {
      fail(409, 'C6_FILE_SEAL', 'No se pudo verificar la revisión sellada y su aprobación.');
    }
    const { requestHash: _requestHash, ...snapshot } = JSON.parse(sealed.snapshot) as Record<string, unknown>;
    const sections = Object.entries(snapshot).map(([label, value]) => ({ label, records: Array.isArray(value) ? value : [value] }));
    return { title: `${current.kind} · expediente interno`, entityId: id, revision,
      snapshotRevision: sealed.snapshotRevision, approvalRevision: sealed.approvalRevision, sourceSha256: sealed.sha256,
      sections: [{ label: 'Origen autorizado', records: [{ periodo: current.period, beneficiario: current.beneficiaryId,
        investigacion: current.investigationId, clientesRelacionados: current.relatedClients, usuariosRelacionados: current.relatedUsers }] },
      ...sections] };
  }
  return makeComplianceFile(req, 'C6_SEALED_RELEASE', true,
    () => withCompliance(req, load, { readOnlySnapshot: true }),
    async db => {
      const auth = authOf(req);
      await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,203))', [`c6-report:${auth.tenantId}:${id}`]);
      await load(db);
    });
}
