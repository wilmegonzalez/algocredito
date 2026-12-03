import {randomUUID} from 'node:crypto';
import type { Request } from 'express';
import {z} from 'zod';
import type {PoolClient} from 'pg';
import {hasPermission} from '../../core/security/auth.middleware.js';
import {pool,withTenant} from '../../core/database/database.js';
import {branchContextOf} from '../branches/branch-access.service.js';
import {assignedPortfolioOnly,authOf} from '../../shared/http/request-helpers.js';
import {reportWorkerIssue,startWorkerLoop,workersAreStopping} from '../../shared/worker-lifecycle.js';
import {assertConfidentialAccess,fail,recordComplianceEvent,setComplianceActor,withCompliance} from './compliance-context.js';
import {amlConfiguration, type AmlConfiguration} from './aml-rules.js';
import {amlBatchSize,evaluateAmlSlice} from './aml-evaluation.js';

const uuid=z.string().uuid();
const reason=z.string().trim().min(10).max(2000);
const day=z.iso.date();
const mode=z.enum(['SIMULATION','RETROSPECTIVE']);
type Rule={id:string; code:string; title:string; prepared_by:string; status:string; effective_from:string; configuration:unknown; version:number};
type Run={id:string; rule_id:string; mode:'SIMULATION'|'RETROSPECTIVE'|'PERIODIC'; work_day:string; to_day:string; last_subject:string|null; cutoff_at:string; failures:number};
const localDay = "(statement_timestamp() AT TIME ZONE o.timezone)::date";

async function authorize(req:Request,permission='compliance.view') {
  const auth=authOf(req);
  if(!hasPermission(auth,'compliance.view') || !hasPermission(auth,permission) ||
    branchContextOf(req)?.mode!=='ALL' || assignedPortfolioOnly(req)) {
    fail(403,'COMPLIANCE_AML_SCOPE','El monitoreo requiere autorización institucional y el contexto de todas las sucursales.');
  }
  await assertConfidentialAccess(req);
  const allowed=await withCompliance(req,async db=>(await db.query<{allowed:boolean}>(
    'SELECT compliance_aml_actor_200($1,$2,$3) AS allowed',[auth.tenantId,auth.userId,permission])).rows[0]?.allowed);
  if(!allowed) fail(403,'COMPLIANCE_AML_SCOPE','La designación y el alcance institucional deben estar vigentes.');
  return auth;
}

/** Recheck the native database gate in the final confidential release transaction. */
export async function monitoringAccess(db: PoolClient, req: Request) {
  const auth = authOf(req);
  if (branchContextOf(req)?.mode !== 'ALL' || assignedPortfolioOnly(req) ||
      !(await db.query<{ allowed: boolean }>('SELECT compliance_aml_actor_200($1,$2,$3) AS allowed',
        [auth.tenantId, auth.userId, 'compliance.view'])).rows[0]?.allowed) {
    fail(403, 'COMPLIANCE_AML_SCOPE', 'La designación y el alcance institucional deben estar vigentes.');
  }
}

const audit=(db:PoolClient, tenantId:string, actor:string,action:string, id:string, detail:Record<string,unknown>={})=>
  recordComplianceEvent(db,tenantId,actor,{action,entityType:'aml-monitoring',entityId:id,detail,
    confidential:true,recordClass:'COMPLIANCE_AUDIT'});

export async function dashboard(req:Request) {
  const auth=await authorize(req);
  const filter=z.object({runId:uuid.optional(),before:uuid.optional(),page:z.coerce.number().int().min(1).max(10000).default(1)}).strict().parse(req.query);
  return withCompliance(req,async db=>{
    const rules=(await db.query(`SELECT id,code,version,title,basis,configuration,effective_from::text AS "effectiveFrom",status,
      prepared_by AS "preparedBy",approved_at AS "approvedAt",approval_reason AS "approvalReason",disabled_at AS "disabledAt"
      FROM compliance_aml_rules WHERE tenant_id=$1 ORDER BY prepared_at DESC,id DESC LIMIT 26 OFFSET $2`,
      [auth.tenantId,(filter.page-1)*25])).rows;
    const runs=(await db.query(`SELECT a.id,a.mode,a.state,a.processed,a.failures,
      a.rule_id AS "ruleId",r.code,r.version,a.from_day::text AS "fromDay",a.to_day::text AS "toDay",
      a.work_day::text AS "workDay",a.cutoff_at AS "cutoffAt",a.finished_at AS "finishedAt",a.next_attempt_at AS "nextAttemptAt"
      FROM compliance_aml_runs a JOIN compliance_aml_rules r ON (r.tenant_id,r.id)=(a.tenant_id,a.rule_id)
      WHERE a.tenant_id=$1 ORDER BY a.cutoff_at DESC,a.id DESC LIMIT 26 OFFSET $2`,[auth.tenantId,(filter.page-1)*25])).rows;
    const items=(await db.query(`SELECT f.id,r.code,r.title,r.version,f.simulation,f.subject_kind AS "subjectKind",
      f.subject_id AS "subjectId", f.operational_date::text AS day,f.currency,f.measurements,
      jsonb_array_length(f.evidence) AS "operationCount",v.decision,v.reason AS "reviewReason",f.detected_at AS "detectedAt",
      (NOT f.simulation AND v.decision IS NULL AND ar.requested_by<>$4 AND r.prepared_by<>$4 AND
      user_conflict_declaration_current_161(f.tenant_id,$4)) AS "canReview"
      FROM compliance_aml_findings f JOIN compliance_aml_rules r ON (r.tenant_id,r.id)=(f.tenant_id,f.rule_id)
      JOIN compliance_aml_runs ar ON (ar.tenant_id,ar.id)=(f.tenant_id,f.run_id)
      LEFT JOIN compliance_aml_reviews v ON (v.tenant_id,v.finding_id)=(f.tenant_id,f.id)
      WHERE f.tenant_id=$1 AND (CASE WHEN $2::uuid IS NULL THEN NOT f.simulation ELSE f.run_id=$2 END)
       AND ($3::uuid IS NULL OR (f.detected_at,f.id) <
        (SELECT p.detected_at,p.id FROM compliance_aml_findings p WHERE (p.tenant_id,p.id)=(f.tenant_id,$3)))
      ORDER BY f.detected_at DESC,f.id DESC LIMIT 26`,[auth.tenantId,filter.runId ?? null,filter.before ?? null,auth.userId])).rows;
    return {rules:rules.slice(0,25),runs:runs.slice(0,25),hasNext:rules.length>25||runs.length>25,
      items:items.slice(0,25),next:items.length>25?items[24]!.id:null, actorId:auth.userId};
  },{readOnlySnapshot:true});
}

export async function findingDetails(req:Request) {
  const auth=await authorize(req);
  const id=uuid.parse(req.params.findingId);
  const {page}=z.object({page:z.coerce.number().int().min(1).max(10000).default(1)}).strict().parse(req.query);
  return withCompliance(req,async db=>{
    const found=(await db.query(`SELECT f.measurements,r.basis,r.configuration,a.cutoff_at AS "cutoffAt",
      jsonb_array_length(f.evidence) AS total,
      coalesce((SELECT jsonb_agg(m.value ORDER BY m.ordinal) FROM (
        SELECT e.value,e.ordinal FROM jsonb_array_elements(f.evidence) WITH ORDINALITY e(value,ordinal) ORDER BY e.ordinal LIMIT 50 OFFSET $3
      ) m),'[]'::jsonb) AS operations
      FROM compliance_aml_findings f JOIN compliance_aml_rules r ON (r.tenant_id,r.id)=(f.tenant_id,f.rule_id)
      JOIN compliance_aml_runs a ON (a.tenant_id,a.id)=(f.tenant_id,f.run_id) WHERE (f.tenant_id,f.id)=($1,$2)`,[auth.tenantId,id,(page-1)*50])).rows[0];
    if(!found) fail(404,'COMPLIANCE_AML_NOT_FOUND','Hallazgo no disponible.');
    await audit(db,auth.tenantId,auth.userId,'AML_FINDING_READ',id);
    return found;
  });
}

export async function propose(req:Request) {
  const auth=await authorize(req,'compliance.policies.manage');
  const input=z.object({code:z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9-]{1,39}$/),
    title:z.string().trim().min(3).max(180),basis:z.string().trim().min(10).max(3000),effectiveFrom:day,requestId:uuid,
    configuration:amlConfiguration}).strict().parse(req.body);
  return withCompliance(req,async db=>{
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended('aml-policy:'||$1,200))",[auth.tenantId]);
    const prior=(await db.query(`SELECT id,(code,title,basis,effective_from,configuration,prepared_by)=($3,$4,$5,$6::date,$7::jsonb,$8) AS matches
      FROM compliance_aml_rules WHERE (tenant_id,request_id)=($1,$2)`,[auth.tenantId,input.requestId,input.code,input.title,input.basis,
      input.effectiveFrom,JSON.stringify(input.configuration),auth.userId])).rows[0];
    if(prior) {
      if(!prior.matches) fail(409,'COMPLIANCE_AML_DUPLICATE','La referencia ya se usó para otra versión.');
      return {id:prior.id};
    }
    const item=(await db.query<{id:string}>(`INSERT INTO compliance_aml_rules (tenant_id,code,version,request_id,title,basis,effective_from,configuration,prepared_by)
      SELECT $1,$2,coalesce(max(version),0)+1,$3,$4,$5,$6,$7,$8 FROM compliance_aml_rules WHERE tenant_id=$1 AND code=$2 RETURNING id`,
      [auth.tenantId,input.code,input.requestId,input.title,input.basis,input.effectiveFrom,JSON.stringify(input.configuration),auth.userId])).rows[0]!;
    await audit(db,auth.tenantId,auth.userId,'AML_RULE_DRAFTED',item.id);
    return item;
  });
}

export async function transition(req:Request) {
  const auth=await authorize(req,'compliance.policies.approve');
  const id=uuid.parse(req.params.ruleId);
  const {action,justification}=z.object({action:z.enum(['APPROVE','DISABLE']),justification:reason}).strict().parse(req.body);
  return withCompliance(req,async db=>{
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended('aml-policy:'||$1,200))",[auth.tenantId]);
    const current=(await db.query<Rule>(`SELECT * FROM compliance_aml_rules WHERE (tenant_id,id)=($1,$2) FOR UPDATE`,[auth.tenantId,id])).rows[0];
    if(!current) fail(404,'COMPLIANCE_AML_NOT_FOUND','Regla no disponible.');
    if(action==='APPROVE' && current.prepared_by===auth.userId) fail(409,'COMPLIANCE_AML_INDEPENDENT_REVIEW','Otra persona debe aprobar esta versión.');
    if((action==='APPROVE' && current.status!=='DRAFT') || (action==='DISABLE' && current.status!=='ACTIVE'))
      fail(409,'COMPLIANCE_AML_TRANSITION','El estado de la regla cambió. Actualiza el listado.');
    if(action==='APPROVE') {
      amlConfiguration.parse(current.configuration);
      if((await db.query("SELECT 1 FROM compliance_aml_rules WHERE tenant_id=$1 AND code=$2 AND status='ACTIVE'",[auth.tenantId,current.code])).rowCount)
        fail(409,'COMPLIANCE_AML_ACTIVE_EXISTS','Desactiva la versión activa antes de aprobar otra con el mismo código.');
      await db.query(`UPDATE compliance_aml_rules SET status='ACTIVE',approved_by=$3,approved_at=statement_timestamp(),approval_reason=$4
        WHERE (tenant_id,id)=($1,$2)`,[auth.tenantId,id,auth.userId,justification]);
    } else {
      await db.query(`UPDATE compliance_aml_rules SET status='DISABLED',disabled_by=$3,disabled_at=statement_timestamp(),disable_reason=$4
        WHERE (tenant_id,id)=($1,$2)`,[auth.tenantId,id,auth.userId,justification]);
    }
    await audit(db,auth.tenantId,auth.userId,action==='APPROVE'?'AML_RULE_APPROVED':'AML_RULE_DISABLED',id);
    return {id};
  });
}

export async function schedule(req:Request) {
  const auth=await authorize(req,'compliance.policies.manage');
  const input=z.object({ruleId:uuid,requestId:uuid,mode,fromDay:day,toDay:day}).strict().parse(req.body);
  return withCompliance(req,async db=>{
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended('aml-run:'||$1||':'||$2,200))",[auth.tenantId,input.requestId]);
    const replay=(await db.query(`SELECT id,(rule_id,mode,from_day,to_day,requested_by)=($3,$4,$5::date,$6::date,$7) AS matches
      FROM compliance_aml_runs WHERE (tenant_id,request_id)=($1,$2)`,[auth.tenantId,input.requestId,input.ruleId,
      input.mode,input.fromDay,input.toDay,auth.userId])).rows[0];
    if(replay) {
      if(!replay.matches) fail(409,'COMPLIANCE_AML_DUPLICATE','Esa referencia ya corresponde a otra ejecución.');
      return {id:replay.id};
    }
    const rule=(await db.query<{status:string;valid:boolean;inEffect:boolean}>(`SELECT r.status,
      ($3::date<=$4::date AND ($4::date-$3::date)<90 AND $4::date<${localDay}) AS valid,
      r.effective_from<=${localDay} AND $4::date>=r.effective_from AS "inEffect"
      FROM compliance_aml_rules r JOIN organizations o ON o.id=r.tenant_id WHERE (r.tenant_id,r.id)=($1,$2) FOR SHARE OF r`,
      [auth.tenantId,input.ruleId,input.fromDay,input.toDay])).rows[0];
    if(!rule) fail(404,'COMPLIANCE_AML_NOT_FOUND','Regla no disponible.');
    if(!rule.valid) fail(422,'COMPLIANCE_AML_PERIOD','Selecciona hasta 90 días operativos anteriores a hoy.');
    if(input.mode==='RETROSPECTIVE' && (rule.status!=='ACTIVE'||!rule.inEffect))
      fail(409,'COMPLIANCE_AML_TRANSITION','Para monitorear, la regla debe estar aprobada y vigente para el período.');
    const inserted=(await db.query<{id:string}>(`INSERT INTO compliance_aml_runs
      (tenant_id,rule_id,request_id,requested_by,mode,from_day,to_day,work_day)
      VALUES($1,$2,$3,$4,$5,$6,$7,$6) RETURNING id`,[auth.tenantId,input.ruleId,input.requestId,auth.userId,input.mode,input.fromDay,input.toDay])).rows[0]!;
    await audit(db,auth.tenantId,auth.userId,'AML_RUN_QUEUED',inserted.id,{mode:input.mode});
    return inserted;
  });
}

export async function reviewFinding(req:Request) {
  const auth=await authorize(req,'compliance.policies.approve');
  const id=uuid.parse(req.params.findingId);
  const input=z.object({decision:z.enum(['FALSE_POSITIVE','REFER']),justification:reason}).strict().parse(req.body);
  return withCompliance(req,async db=>{
    if(!(await db.query('SELECT 1 FROM compliance_aml_findings WHERE tenant_id=$1 AND id=$2 AND NOT simulation',[auth.tenantId,id])).rowCount)
      fail(404,'COMPLIANCE_AML_NOT_FOUND','Hallazgo no disponible.');
    const change=await db.query(`INSERT INTO compliance_aml_reviews (tenant_id,finding_id,reviewed_by,decision,reason)
      VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,[auth.tenantId,id,auth.userId,input.decision,input.justification]);
    if(!change.rowCount) {
      const prior=await db.query(`SELECT 1 FROM compliance_aml_reviews WHERE
        (tenant_id,finding_id,reviewed_by,decision,reason)=($1,$2,$3,$4,$5)`,[auth.tenantId,id,auth.userId,input.decision,input.justification]);
      if(prior.rowCount) return {id};
      fail(409,'COMPLIANCE_AML_DUPLICATE','El hallazgo ya tiene una revisión.');
    }
    await audit(db,auth.tenantId,auth.userId,'AML_FINDING_REVIEWED',id,{decision:input.decision});
    return {id};
  });
}

async function queuePeriodic(db:PoolClient,tenantId:string,actorId:string) {
  const rules=(await db.query<{id:string; configuration:unknown; today:string; due:string|null}>(`
    SELECT r.id,r.configuration,${localDay}::text AS today,
      (SELECT max(a.scheduled_day) FROM compliance_aml_runs a WHERE a.tenant_id=r.tenant_id AND a.rule_id=r.id)::text AS due
    FROM compliance_aml_rules r JOIN organizations o ON o.id=r.tenant_id WHERE r.tenant_id=$1 AND
      r.status='ACTIVE' AND r.effective_from<${localDay} AND r.configuration ? 'periodic'
      AND public.compliance_aml_actor_200(r.tenant_id,$2,'compliance.policies.manage')
    ORDER BY 4 ASC NULLS FIRST,r.id LIMIT 20 FOR SHARE OF r SKIP LOCKED`,[tenantId,actorId])).rows;
  for (const rule of rules) {
    const config=amlConfiguration.safeParse(rule.configuration);
    if(!config.success || !config.data.periodic) continue;
    const {intervalDays,scanDays}=config.data.periodic;
    const item=(await db.query<{id:string}>(`INSERT INTO compliance_aml_runs
      (tenant_id,rule_id,request_id,requested_by,mode,from_day,to_day,scheduled_day,work_day)
      SELECT $1,$2,$3,$4,'PERIODIC',greatest(d.scheduled_day-$6::integer,r.effective_from),d.scheduled_day-1,d.scheduled_day,
        greatest(d.scheduled_day-$6::integer,r.effective_from)
      FROM compliance_aml_rules r
      CROSS JOIN LATERAL (SELECT coalesce($7::date+$8::integer,$5::date) AS scheduled_day) d
      WHERE (r.tenant_id,r.id)=($1,$2) AND d.scheduled_day<=$5::date
        AND NOT EXISTS (SELECT 1 FROM compliance_aml_runs active
          WHERE (active.tenant_id,active.rule_id)=(r.tenant_id,r.id) AND active.mode='PERIODIC' AND active.state='PENDING')
      ON CONFLICT DO NOTHING RETURNING id`,[tenantId,rule.id,randomUUID(),actorId,rule.today,scanDays,rule.due,intervalDays])).rows[0];
    if(item) await audit(db,tenantId,actorId,'AML_RUN_QUEUED',item.id,{mode:'PERIODIC'});
  }
}

async function finishRun(db:PoolClient, tenant:string,actor:string,id:string,state:'COMPLETE'|'CANCELED') {
  await db.query(`UPDATE compliance_aml_runs SET state=$3,finished_at=statement_timestamp() WHERE (tenant_id,id)=($1,$2)`,[tenant,id,state]);
  await audit(db,tenant,actor,state==='COMPLETE'?'AML_RUN_COMPLETED':'AML_RUN_CANCELED',id);
}

async function resumeBatch(db:PoolClient,tenantId:string,actor:string,run:Run) {
  const rule=(await db.query<Rule>("SELECT id,configuration,status,effective_from::text FROM compliance_aml_rules WHERE (tenant_id,id)=($1,$2) FOR SHARE",
    [tenantId,run.rule_id])).rows[0];
  if(!rule || (run.mode!=='SIMULATION' && rule.status!=='ACTIVE')) {
    await finishRun(db,tenantId,actor,run.id,'CANCELED');
    return;
  }
  const config:AmlConfiguration=amlConfiguration.parse(rule.configuration);
  const skip=run.mode!=='SIMULATION' && run.work_day<rule.effective_from;
  const slice=skip ? {subjects:0,findings:[],after_key:null} : await evaluateAmlSlice(db,{
    tenantId,day:run.work_day,cutoff:run.cutoff_at,after:run.last_subject,rule:config
  });
  if(slice.findings.length) {
    const result=await db.query(`INSERT INTO compliance_aml_findings
      (tenant_id,run_id,rule_id,simulation,operational_date,currency,subject_kind,subject_id,measurements,evidence)
      SELECT $1,$2,$3,$4,$5,$6,f.subject_kind,f.subject_id,f.measurements,f.evidence
      FROM jsonb_to_recordset($7::jsonb) AS f(subject_kind text,subject_id uuid,measurements jsonb,evidence jsonb)
      ON CONFLICT DO NOTHING`,[tenantId,run.id,rule.id,run.mode==='SIMULATION',run.work_day,config.currency,JSON.stringify(slice.findings)]);
    if(result.rowCount) await audit(db,tenantId,actor,'AML_FINDINGS_DETECTED',run.id,{count:result.rowCount,mode:run.mode,day:run.work_day});
  }
  const done=slice.subjects<amlBatchSize;
  await db.query(`UPDATE compliance_aml_runs SET processed=processed+$3,failures=0,next_attempt_at=statement_timestamp(),
    last_subject=$4,work_day=CASE WHEN $5 AND work_day<to_day THEN work_day+1 ELSE work_day END
    WHERE (tenant_id,id)=($1,$2)`,[tenantId,run.id,slice.subjects,done?null:slice.after_key,done]);
  if(done && run.work_day===run.to_day) await finishRun(db,tenantId,actor,run.id,'COMPLETE');
}

export async function runAmlTenant(tenantId:string,options:{periodic?:boolean}={}) {
  return withTenant(tenantId,async db=>{
    const locked=(await db.query<{ok:boolean}>("SELECT pg_try_advisory_xact_lock(hashtextextended('aml-worker:'||$1,200)) AS ok",[tenantId])).rows[0]?.ok;
    if(!locked) return false;
    const actor=(await db.query<{user_id:string}>(`SELECT d.user_id FROM compliance_officer_designations d
      JOIN organizations o ON o.id=d.tenant_id AND o.is_active
      WHERE d.tenant_id=$1 AND d.status='ACTIVE' AND
        compliance_aml_actor_200(d.tenant_id,d.user_id,'compliance.policies.manage')
      ORDER BY d.designation_role DESC,d.user_id LIMIT 1`,[tenantId])).rows[0]?.user_id;
    if(!actor) return false;
    await setComplianceActor(db,actor);
    if(options.periodic) await queuePeriodic(db,tenantId,actor);
    const run=(await db.query<Run>(`SELECT id,rule_id,mode,work_day::text,to_day::text,last_subject,cutoff_at::text,failures
      FROM compliance_aml_runs WHERE tenant_id=$1 AND state='PENDING' AND next_attempt_at<=statement_timestamp()
      ORDER BY next_attempt_at,id LIMIT 1 FOR UPDATE SKIP LOCKED`,[tenantId])).rows[0];
    if(!run) return false;
    await db.query('SAVEPOINT aml_slice');
    try {
      await resumeBatch(db,tenantId,actor,run);
    } catch (error) {
      await db.query('ROLLBACK TO SAVEPOINT aml_slice');
      const terminal=run.failures>=4;
      await db.query(`UPDATE compliance_aml_runs SET failures=failures+1,
         next_attempt_at=statement_timestamp()+power(2,failures)*interval '1 minute',
         state=CASE WHEN $3::boolean THEN 'FAILED' ELSE 'PENDING' END,
         finished_at=CASE WHEN $3::boolean THEN statement_timestamp() END WHERE (tenant_id,id)=($1,$2)`,
        [tenantId,run.id,terminal]);
      await audit(db,tenantId,actor,terminal?'AML_RUN_FAILED':'AML_RUN_RETRY_SCHEDULED',run.id);
      reportWorkerIssue(error);
    }
    await db.query('RELEASE SAVEPOINT aml_slice');
    return true;
  });
}

export function startAmlWorker() {
  return startWorkerLoop({name:'compliance-monitoring',intervalMs:5000,run:async()=>{
    const tenants=(await pool.query<{id:string}>(`SELECT id FROM organizations WHERE is_active ORDER BY id`)).rows;
    for(const tenant of tenants) {
      if(workersAreStopping()) break;
      try { await runAmlTenant(tenant.id,{periodic:true}); }
      catch(error) {reportWorkerIssue(error);}
    }
  }});
}
