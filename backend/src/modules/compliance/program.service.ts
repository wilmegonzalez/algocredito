import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { authOf, assignedPortfolioOnly } from '../../shared/http/request-helpers.js';
import { branchContextOf } from '../branches/branch-access.service.js';
import { DETAILED_REPORT_FORMATS } from '../reports/report-catalog.js';
import { renderDetailedReport } from '../reports/report-export.service.js';
import { fail, recordComplianceEvent, withCompliance } from './compliance-context.js';

const view='compliance.view';
const manage='compliance.program.manage';
const review='compliance.program.review';
const uuid=z.string().uuid();
const kinds=z.enum(['PROGRAM','OBLIGATION','ACTIVITY','TRAINING','CONTROL','FINDING','REMEDIATION']);
const year=z.coerce.number().int().min(2000).max(2200);
const states=z.enum(['DRAFT','ACTIVE','IN_REVIEW','COMPLETED']);
const day=z.iso.date();
const reason=z.string().trim().min(5).max(2000);
const definition=z.object({
  title:z.string().trim().min(3).max(180),description:z.string().trim().min(5).max(4000),
  assigneeId:uuid,startOn:day.nullable(),dueOn:day.nullable(),reminderOn:day.nullable(),
  catalogCode:z.string().regex(/^[A-Z0-9-]{3,80}$/).nullable(),basis:z.string().trim().max(2000).nullable(),
  frequency:z.string().trim().max(180).nullable(),policyVersionId:uuid.nullable()
}).strict().superRefine((value,ctx)=>{
  if(value.startOn&&value.dueOn&&value.startOn>value.dueOn)ctx.addIssue({code:'custom',path:['dueOn'],message:'El vencimiento es anterior al inicio.'});
  if(value.reminderOn&&(!value.dueOn||value.reminderOn>value.dueOn))ctx.addIssue({code:'custom',path:['reminderOn'],message:'El recordatorio requiere vencimiento y debe quedar dentro del plazo.'});
});
type Definition=z.infer<typeof definition>;
type Kind=z.infer<typeof kinds>;
const creation=z.object({id:uuid,kind:kinds,year,parentId:uuid.nullable(),definition,reason}).strict();
const basic=z.object({id:uuid,revision:z.number().int().positive(),reason});
const operation=z.discriminatedUnion('action',[
  basic.extend({action:z.enum(['OPEN','SUBMIT','APPROVE','RETURN'])}).strict(),
  basic.extend({action:z.enum(['EDIT','REVISE']),definition}).strict(),
  basic.extend({action:z.literal('LOG'),log:z.object({
    result:z.string().trim().min(2).max(1000),participantId:uuid.nullable(),
    attendance:z.enum(['PRESENT','ABSENT','EXCUSED']).nullable(),
    effectiveness:z.enum(['EFFECTIVE','PARTIAL','INEFFECTIVE']).nullable()
  }).strict()}).strict()
]);

function validateDefinition(kind:Kind,value:Definition) {
  if(kind==='OBLIGATION'&&(!value.catalogCode||!value.basis||!value.frequency)) {
    fail(422,'C7_DEFINITION','Selecciona la obligación verificada e indica fundamento y periodicidad aprobados.');
  }
  if(['ACTIVITY','TRAINING','CONTROL','REMEDIATION'].includes(kind)&&!value.dueOn) {
    fail(422,'C7_DEFINITION','Indica un vencimiento para el seguimiento.');
  }
  if(kind==='CONTROL'&&!value.frequency)fail(422,'C7_DEFINITION','Indica la frecuencia definida para el control.');
  if(kind!=='OBLIGATION'&&value.catalogCode)fail(422,'C7_DEFINITION','Vincula esa obligación desde el calendario de actividades.');
}

export async function programAccess(db:PoolClient,req:Request,permission=view){
  const auth=authOf(req);
  if(!hasPermission(auth,view)||!hasPermission(auth,permission)||assignedPortfolioOnly(req)||branchContextOf(req)?.mode!=='ALL'){
    fail(403,'C7_SCOPE','El programa requiere autorización y el contexto Todas las sucursales.');
  }
  const permitted=(await db.query<{allowed:boolean}>('SELECT compliance_program_allowed_204($1,$2,$3) AS allowed',
    [auth.tenantId,auth.userId,permission])).rows[0]?.allowed;
  if(!permitted)fail(403,'C7_SCOPE','No tienes autorización institucional para el programa.');
  return auth;
}

const messages:Record<string,string>={
  C7_STALE:'El registro cambió. Actualiza la vista antes de continuar.',
  C7_TRANSITION:'Esa acción no está disponible en el estado actual.',
  C7_PARENT:'Selecciona un origen publicado o activo compatible con el año y el tipo de registro.',
  C7_INDEPENDENT:'Otra persona debe validar esta acción.',
  C7_DEFINITION:'Revisa el responsable, las fechas y los datos obligatorios.',
  C7_EVIDENCE:'Adjunta evidencia de la versión vigente y registra el resultado cuando corresponda.',
  C7_OBLIGATION_SOURCE:'Se requiere una obligación verificada y un perfil C1 aplicable.',
  C7_REMEDIATION:'El hallazgo requiere remediaciones completadas y validadas.'
};

async function write<T>(req:Request,permission:string,work:(db:PoolClient,auth:ReturnType<typeof authOf>)=>Promise<T>){
  try{return await withCompliance(req,async db=>work(db,await programAccess(db,req,permission)));}
  catch(error){
    const {message,code}=error as {message?:string;code?:string};
    if(message&&messages[message])fail(409,message,messages[message]!);
    if(message==='C7_SCOPE'||code==='42501')fail(403,'C7_SCOPE','No tienes autorización para esta operación.');
    if(code==='23505')fail(409,'C7_DUPLICATE','Ese programa, obligación o identificador de solicitud ya está registrado.');
    throw error;
  }
}

const currentFrom=`FROM compliance_program_items i JOIN LATERAL (
  SELECT * FROM compliance_program_events WHERE (tenant_id,item_id)=(i.tenant_id,i.id) ORDER BY revision DESC LIMIT 1
) e ON true LEFT JOIN users u ON u.id=(e.definition->>'assigneeId')::uuid`;
const currentColumns=`i.id,i.kind,i.year,i.parent_id AS "parentId",e.status,e.revision,e.definition,e.author_id AS "authorId",
  e.actor_id AS "lastActorId",e.definition_sha256 AS "sha256",u.name AS "assigneeName"`;
const timelineFrom=`FROM compliance_program_events e JOIN users u ON u.id=e.actor_id`;

export function list(req:Request){
  const q=z.object({year,kind:kinds.optional(),status:states.optional(),month:z.coerce.number().int().min(1).max(12).optional(),
    calendar:z.enum(['1']).optional(),page:z.coerce.number().int().min(1).max(500).default(1)}).parse(req.query);
  return withCompliance(req,async db=>{
    const auth=await programAccess(db,req);
    const records=await db.query(`SELECT ${currentColumns} ${currentFrom} WHERE i.tenant_id=$1 AND i.year=$2
      AND ($3::text IS NULL OR i.kind=$3) AND ($4::text IS NULL OR e.status=$4)
      AND (NOT $5::boolean OR e.definition->>'dueOn' IS NOT NULL)
      AND ($6::int IS NULL OR extract(month FROM (e.definition->>'dueOn')::date)=$6)
      ORDER BY (e.definition->>'dueOn')::date NULLS LAST,i.created_at DESC,i.id LIMIT 26 OFFSET $7`,
      [auth.tenantId,q.year,q.kind??null,q.status??null,q.calendar==='1',q.month??null,(q.page-1)*25]);
    const today=(await db.query<{day:string}>(
      "SELECT (statement_timestamp() AT TIME ZONE timezone)::date::text AS day FROM organizations WHERE id=$1",[auth.tenantId])).rows[0]!.day;
    return {items:records.rows.slice(0,25),more:records.rows.length>25,today,actorId:auth.userId,
      canManage:hasPermission(auth,manage),canReview:hasPermission(auth,review)};
  },{readOnlySnapshot:true});
}

export function options(req:Request){
  const q=z.object({year,search:z.string().trim().max(80).default('')}).parse(req.query);
  return withCompliance(req,async db=>{
    const auth=await programAccess(db,req,manage);
    const members=await db.query(`SELECT u.id,u.name FROM memberships m JOIN users u ON u.id=m.user_id AND u.is_active
      WHERE m.tenant_id=$1 AND m.is_active AND strpos(lower(u.name),lower($2))>0 ORDER BY u.name,u.id LIMIT 100`,
      [auth.tenantId,q.search]);
    const parents=await db.query(`SELECT i.id,i.kind,e.definition->>'title' AS title ${currentFrom}
      WHERE i.tenant_id=$1 AND i.year=$2 AND i.kind IN ('PROGRAM','OBLIGATION','CONTROL','FINDING')
      AND EXISTS(SELECT 1 FROM compliance_program_events p WHERE (p.tenant_id,p.item_id)=(i.tenant_id,i.id)
        AND (p.action='APPROVE' OR p.status IN ('ACTIVE','COMPLETED')))
      ORDER BY title,i.id LIMIT 100`,[auth.tenantId,q.year]);
    const catalog=await db.query(`SELECT DISTINCT c.code,c.title,c.legal_reference AS "legalReference"
      FROM compliance_obligation_catalog c JOIN compliance_regulatory_profiles p ON p.tenant_id=$1 AND p.jurisdiction=c.jurisdiction
      JOIN organizations o ON o.id=p.tenant_id
      WHERE c.verification_status='VERIFIED' AND c.kind IN ('LEGAL','SECTORIAL') AND p.status='APPROVED'
        AND p.obligated_status='OBLIGATED' AND (c.institution_types IS NULL OR p.institution_type=ANY(c.institution_types))
        AND p.effective_from<=(statement_timestamp() AT TIME ZONE o.timezone)::date
        AND coalesce(p.effective_until,'infinity')>=(statement_timestamp() AT TIME ZONE o.timezone)::date
      ORDER BY c.title,c.code`,[auth.tenantId]);
    const policies=await db.query(`SELECT v.id,v.title,p.code,v.version FROM compliance_policy_versions v
      JOIN compliance_policies p ON (p.tenant_id,p.id)=(v.tenant_id,v.policy_id)
      JOIN organizations o ON o.id=v.tenant_id
      WHERE v.tenant_id=$1 AND v.status='APPROVED' AND v.effective_from<=(statement_timestamp() AT TIME ZONE o.timezone)::date
       AND coalesce(v.review_due_on,'infinity')>=(statement_timestamp() AT TIME ZONE o.timezone)::date
      ORDER BY v.title,v.id LIMIT 100`,[auth.tenantId]);
    return {members:members.rows,parents:parents.rows,catalog:catalog.rows,policies:policies.rows};
  },{readOnlySnapshot:true});
}

export function detail(req:Request){
  const id=uuid.parse(req.params.itemId);
  const {page}=z.object({page:z.coerce.number().int().min(1).max(500).default(1)}).parse(req.query);
  return withCompliance(req,async db=>{
    const auth=await programAccess(db,req);
    const item=(await db.query(`SELECT ${currentColumns} ${currentFrom} WHERE (i.tenant_id,i.id)=($1,$2)`,[auth.tenantId,id])).rows[0]
      ?? fail(404,'C7_NOT_FOUND','No se encontró el registro autorizado.');
    const history=await db.query(`SELECT e.id,e.action,e.status,e.revision,e.payload,e.reason,e.definition_sha256 AS "sha256",
      u.name AS "actorName",e.created_at AS "createdAt" ${timelineFrom}
      WHERE (e.tenant_id,e.item_id)=($1,$2) ORDER BY revision DESC LIMIT 21 OFFSET $3`,[auth.tenantId,id,(page-1)*20]);
    const attendance=item.kind==='TRAINING'?(await db.query(`SELECT DISTINCT ON (e.payload->>'participantId')
      e.payload->>'participantId' AS "participantId",u.name,e.payload->>'attendance' AS attendance,e.payload->>'result' AS result
      FROM compliance_program_events e JOIN users u ON u.id=(e.payload->>'participantId')::uuid
      WHERE (e.tenant_id,e.item_id)=($1,$2) AND e.action='LOG'
      ORDER BY e.payload->>'participantId',e.revision DESC LIMIT 101`,[auth.tenantId,id])).rows:[];
    const published=['PROGRAM','OBLIGATION'].includes(item.kind)?(await db.query(`SELECT revision,definition
      FROM compliance_program_events WHERE (tenant_id,item_id)=($1,$2) AND action='APPROVE' AND status='ACTIVE'
      ORDER BY revision DESC LIMIT 1`,[auth.tenantId,id])).rows[0]:null;
    return {item,published,history:history.rows.slice(0,20),more:history.rows.length>20,attendance:attendance.slice(0,100),moreAttendance:attendance.length>100};
  },{readOnlySnapshot:true});
}

async function lockRequest(db:PoolClient,tenant:string,id:string){
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,204))',[`c7-request:${tenant}:${id}`]);
}
async function append(db:PoolClient,tenant:string,actor:string,itemId:string,id:string,revision:number,action:string,note:string,payload:unknown){
  return (await db.query(`INSERT INTO compliance_program_events(tenant_id,id,item_id,revision,action,actor_id,reason,payload)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb) RETURNING id,status,revision`,[tenant,id,itemId,revision,action,actor,note,payload])).rows[0];
}

export function create(req:Request){
  const data=creation.parse(req.body);
  validateDefinition(data.kind,data.definition);
  return write(req,manage,async(db,auth)=>{
    await lockRequest(db,auth.tenantId,data.id);
    const previous=(await db.query(`SELECT EXISTS(
      SELECT 1 FROM compliance_program_events e JOIN compliance_program_items i ON (i.tenant_id,i.id)=(e.tenant_id,e.item_id)
      WHERE (e.tenant_id,e.id,e.item_id,e.actor_id,e.action) = ($1,$2,$2,$3,'CREATE')
      AND i.kind=$4 AND i.year=$5 AND i.parent_id IS NOT DISTINCT FROM $6::uuid AND e.reason=$7 AND e.payload=$8::jsonb
    ) AS replay`,[auth.tenantId,data.id,auth.userId,data.kind,data.year,data.parentId,data.reason,data.definition])).rows[0];
    if(previous?.replay)return {id:data.id};
    await db.query(`INSERT INTO compliance_program_items(tenant_id,id,kind,year,parent_id,created_by,catalog_code)
      VALUES($1,$2,$3,$4,$5,$6,$7)`,[auth.tenantId,data.id,data.kind,data.year,data.parentId,auth.userId,data.definition.catalogCode]);
    await append(db,auth.tenantId,auth.userId,data.id,data.id,1,'CREATE',data.reason,data.definition);
    return {id:data.id};
  });
}

export function transition(req:Request){
  const itemId=uuid.parse(req.params.itemId);
  const data=operation.parse(req.body);
  const permission=data.action==='APPROVE'||data.action==='RETURN'?review:manage;
  return write(req,permission,async(db,auth)=>{
    await lockRequest(db,auth.tenantId,data.id);
    const kind=(await db.query<{kind:Kind}>('SELECT kind FROM compliance_program_items WHERE (tenant_id,id)=($1,$2)',[auth.tenantId,itemId])).rows[0]?.kind;
    if(!kind)fail(404,'C7_NOT_FOUND','No se encontró el registro autorizado.');
    const payload='definition'in data?data.definition:'log'in data?data.log:{};
    if('definition'in data)validateDefinition(kind,data.definition);
    const found=(await db.query(`SELECT id,revision,status FROM compliance_program_events
      WHERE (tenant_id,id,item_id,revision,action,actor_id,reason,payload)=($1,$2,$3,$4,$5,$6,$7,$8::jsonb)`,
      [auth.tenantId,data.id,itemId,data.revision+1,data.action,auth.userId,data.reason,payload])).rows[0];
    return found??await append(db,auth.tenantId,auth.userId,itemId,data.id,data.revision+1,data.action,data.reason,payload);
  });
}

export function managementReport(req:Request){
  const q=z.object({year,audit:z.enum(['1']).optional()}).parse(req.query);
  return withCompliance(req,async db=>{
    const auth=await programAccess(db,req,q.audit?manage:view);
    const { totals, policyCounts } = await managementSummary(db, auth.tenantId, q.year);
    if (!q.audit) return { year: q.year, totals, policyCounts };
    const evidence=(await db.query(`SELECT i.id AS "itemId",i.kind,e.id AS "evidenceId",e.title,e.sha256
      FROM compliance_program_items i JOIN compliance_evidence e ON (e.tenant_id,e.target_id)=(i.tenant_id,i.id)
      WHERE i.tenant_id=$1 AND i.year=$2 AND e.target_type='PROGRAM_ITEM' ORDER BY i.id,e.id LIMIT 1001`,
      [auth.tenantId,q.year])).rows;
    if(evidence.length>1000)fail(409,'C7_REPORT_LIMIT','El volumen supera el límite del índice de evidencias del período.');
    await recordComplianceEvent(db,auth.tenantId,auth.userId,{action:'PROGRAM_REPORT_EXPORTED',entityType:'compliance-program',
      recordClass:'COMPLIANCE_GOVERNANCE',detail:{year:q.year}});
    return {year:q.year,totals,policyCounts,evidence};
  },{readOnlySnapshot:!q.audit});
}

interface ManagementSummary {
  totals: Array<{ kind: string; status: string; total: number; overdue: number }>;
  policyCounts: Array<{ status: string; total: number }>;
  organizationName: string;
  timezone: string;
  today: string;
}

async function managementSummary(db: PoolClient, tenantId: string, reportYear: number) {
  const result = await db.query<ManagementSummary>(`
    WITH items AS (
      SELECT i.kind, e.status, count(*)::int AS total, count(*) FILTER (
        WHERE e.status <> 'COMPLETED' AND i.kind NOT IN ('PROGRAM', 'OBLIGATION')
          AND (e.definition->>'dueOn')::date < (statement_timestamp() AT TIME ZONE o.timezone)::date
      )::int AS overdue
      ${currentFrom}
      JOIN organizations o ON o.id = i.tenant_id
      WHERE i.tenant_id = $1 AND i.year = $2
      GROUP BY i.kind, e.status
    ), policies AS (
      SELECT status, count(*)::int AS total FROM compliance_policy_versions
      WHERE tenant_id = $1 AND effective_from >= make_date($2, 1, 1)
        AND effective_from < make_date($2 + 1, 1, 1)
      GROUP BY status
    )
    SELECT o.name AS "organizationName", o.timezone,
      (statement_timestamp() AT TIME ZONE o.timezone)::date::text AS today,
      COALESCE((SELECT jsonb_agg(items ORDER BY kind, status) FROM items), '[]'::jsonb) AS totals,
      COALESCE((SELECT jsonb_agg(policies ORDER BY status) FROM policies), '[]'::jsonb) AS "policyCounts"
    FROM organizations o WHERE o.id = $1`, [tenantId, reportYear]);
  if (!result.rows[0]) fail(404, 'C7_SCOPE', 'No se encontró la institución autorizada.');
  return result.rows[0];
}

export async function exportManagementReport(req: Request) {
  const { year: reportYear, format } = z.object({ year, format: z.enum(DETAILED_REPORT_FORMATS) }).strict().parse(req.query);
  return withCompliance(req, async db => {
    const auth = await programAccess(db, req);
    if (!hasPermission(auth, 'reports.export')) fail(403, 'C7_SCOPE', 'No tienes permiso para exportar el informe.');
    const summary = await managementSummary(db, auth.tenantId, reportYear);
    const rows = [
      ...summary.totals.map(row => ({ year: reportYear, ...row })),
      ...summary.policyCounts.map(row => ({ year: reportYear, kind: 'POLICY_VERSION', ...row, overdue: null }))
    ];
    const file = await renderDetailedReport({
      definition: {
        title: 'Programa anual de cumplimiento',
        description: 'Informe interno. Avance por tipo y estado, más versiones de políticas con vigencia iniciada en el año.',
        supportsDateRange: true,
        columns: [
          { key: 'year', label: 'Año', type: 'integer' },
          { key: 'kind', label: 'Tipo', type: 'text' },
          { key: 'status', label: 'Estado', type: 'text' },
          { key: 'total', label: 'Total', type: 'integer' },
          { key: 'overdue', label: 'Vencidos', type: 'integer' }
        ]
      },
      organization: { name: summary.organizationName, timezone: summary.timezone, currency: '' },
      period: { from: `${reportYear}-01-01`, to: `${reportYear}-12-31`, operationalDate: summary.today },
      filters: { Año: String(reportYear) },
      summary: [],
      rows
    }, format);
    await recordComplianceEvent(db, auth.tenantId, auth.userId, {
      action: 'PROGRAM_REPORT_EXPORTED', entityType: 'compliance-program',
      recordClass: 'COMPLIANCE_GOVERNANCE', detail: { year: reportYear, format, rowCount: rows.length }
    });
    return { ...file, fileName: `programa-anual-${reportYear}.${format}` };
  });
}
