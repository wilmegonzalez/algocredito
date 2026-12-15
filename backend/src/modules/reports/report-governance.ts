import type { RequestHandler } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { grantsPermission } from '../../core/security/permissions.js';
import { authOf, uuid } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { branchContextOf } from '../branches/branch-access.service.js';
import { hasAssignedPortfolioScope } from '../customers/client-workflow.service.js';
import { reportsRepository } from './reports.repository.js';
import * as financial from '../financial-reporting/financial-reporting.repository.js';
import { resolveAccountLines } from '../financial-reporting/financial-reporting.logic.js';

const kindSchema = z.enum(['MAP','GOAL']);
type Kind = z.infer<typeof kindSchema>;
const reason = z.string().trim().min(10).max(1000);
const date = z.iso.date();
export const branchGoalFormulas = {
  PLACEMENT:['EXTERNAL_NET'], RECOVERY:['PRINCIPAL','TOTAL'], SAVINGS:['NET_LEDGER'],
  PORTFOLIO_GROWTH:['CHANGE','GROWTH_RATE'], CLIENTS:['REGISTRATIONS'],
  PROFITABILITY:['NET_RESULT','NET_MARGIN'], DELINQUENCY:['PAR30','PAR60','PAR90'], EFFICIENCY:['EXPENSE_RATIO']
} as const;

const goalPayload = z.object({
  metric:z.enum(Object.keys(branchGoalFormulas) as [keyof typeof branchGoalFormulas]),
  formula:z.string().max(30), from:date,to:date,currency:z.string().regex(/^([A-Z]{3})?$/),
  responsible:uuid,direction:z.enum(['UP','DOWN']),target:z.string().regex(/^[0-9]{1,15}(\.[0-9]{1,4})?$/),
  weight:z.string().regex(/^[0-9]{1,3}(\.[0-9]{1,2})?$/).refine(value=>Number(value)>0 && Number(value)<=100)
}).strict();
export const governanceProposal = z.discriminatedUnion('kind',[
  z.object({kind:z.literal('MAP'),effectiveOn:date,reason,payload:z.object({
    baseVersion:uuid.nullable(),
    entries:z.array(z.object({accountId:uuid,lineId:uuid}).strict()).min(1).max(5000)
  }).strict().refine(value=>new Set(value.entries.map(entry=>entry.accountId.toLowerCase())).size===value.entries.length)}).strict(),
  z.object({kind:z.literal('GOAL'),branchId:uuid,effectiveOn:date,reason,payload:goalPayload}).strict()
]).superRefine((value,ctx)=>{
  if (value.kind==='GOAL' && (
    !(branchGoalFormulas[value.payload.metric] as readonly string[]).includes(value.payload.formula)
    || (value.payload.metric==='CLIENTS')!==(!value.payload.currency)
    || value.effectiveOn<value.payload.from || value.effectiveOn>value.payload.to
    || (Date.parse(value.payload.to)-Date.parse(value.payload.from))/864e5>366
  )) ctx.addIssue({code:'custom',path:['payload'],message:'Revisa el período, la fórmula y la moneda del indicador.'});
});

const selected = (body = 'payload') => `id,kind,branch_id AS "branchId",effective_on::text AS "effectiveOn",${body},reason,status,
  prepared_by AS "preparedBy",prepared_at AS "preparedAt",decided_by AS "decidedBy",decided_at AS "decidedAt",decision_reason AS "decisionReason"`;
export async function reportGovernanceAvailable(db: PoolClient) {
  return (await db.query("SELECT to_regclass('public.report_governance_230') IS NOT NULL AS available")).rows[0]?.available===true;
}

const problem = (status:number,code:string,message:string)=>({status,code,message});

export function governanceActor(req:Parameters<RequestHandler>[0],kind:Kind,action:'view'|'propose'|'review') {
  const auth=authOf(req), branch=branchContextOf(req);
  const needed=[kind==='MAP'?'accounting.view':'branches.reports.view',
    ...(action==='review' ? ['accounting.period.manage'] : action==='propose' ?
      [kind==='MAP'?'accounting.mappings.manage':'collection-goals.manage'] : [])];
  if (!branch.canViewAll || branch.mode!=='ALL' || hasAssignedPortfolioScope(auth.permissions, auth.assignedPortfolioScope)
    || !needed.every(permission=>grantsPermission(auth.permissions,permission))) {
    throw problem(403,'REPORT_GOVERNANCE_FORBIDDEN','Se requiere el alcance institucional y los permisos de esta operación.');
  }
  return auth;
}

const route = (run:(req:Parameters<RequestHandler>[0])=>Promise<unknown>,status=200):RequestHandler=>async(req,res,next)=>{
  try {
    res.set('Cache-Control','private, no-store').status(status).json(await run(req));
  } catch (error) {
    const message=(error as {message?:string}).message;
    if (message?.startsWith('REPORT_GOVERNANCE_')) return next(problem(message.endsWith('FORBIDDEN')?403:409,message,
      ({
        REPORT_GOVERNANCE_MAP_STALE:'Otra versión fue aprobada. Actualiza los mapeos y vuelve a presentar la propuesta.',
        REPORT_GOVERNANCE_MAP_DATE:'Elige una vigencia futura posterior a la última versión aprobada.',
        REPORT_GOVERNANCE_MAPPING_INVALID:'Clasifica cada cuenta que admite asientos una sola vez y en una línea válida de su naturaleza.',
        REPORT_GOVERNANCE_GOAL_OVERLAP:'Ya existe una meta superpuesta o una versión posterior para el indicador, sucursal y moneda.',
        REPORT_GOVERNANCE_INDEPENDENT_DECISION:'La decisión corresponde a otra persona autorizada.'
      } as Record<string,string>)[message] ?? 'No se pudo validar la configuración.'));
    next(error);
  }
};

export const governanceList = route(async req=>{
  const kind=kindSchema.parse(req.params.kind), auth=governanceActor(req,kind,'view');
  const offset=z.coerce.number().int().min(0).max(10000).default(0).parse(req.query.offset);
  return reportsRepository.withTenant(auth.tenantId,async db=>{
    if (!await reportGovernanceAvailable(db)) return {available:false,items:[],hasMore:false};
    const {rows}=await db.query(`WITH page AS (
      SELECT ${selected("payload-'entries' AS payload")} FROM report_governance_230 WHERE tenant_id=$1 AND kind=$2
      ORDER BY prepared_at DESC,id DESC LIMIT 21 OFFSET $3
    )
    SELECT p.*,maker.name AS "preparedName",checker.name AS "decidedName",owner.name AS "responsibleName",b.name AS "branchName"
    FROM page p JOIN users maker ON maker.id=p."preparedBy"
    LEFT JOIN users checker ON checker.id=p."decidedBy"
    LEFT JOIN branches b ON (b.tenant_id,b.id)=($1,p."branchId")
    LEFT JOIN users owner ON owner.id=(p.payload->>'responsible')::uuid
    ORDER BY p."preparedAt" DESC,p.id DESC`,[auth.tenantId,kind,offset]);
    return {available:true,items:rows.slice(0,20),hasMore:rows.length>20};
  });
});

export const branchGoalOptions = route(async req=>{
  const auth=governanceActor(req,'GOAL','propose');
  return reportsRepository.withTenant(auth.tenantId,async db=>{
    if (!await reportGovernanceAvailable(db)) return {users:[],branches:[]};
    const users=(await db.query(`SELECT u.id,u.name,(membership_is_owner_237(m.tenant_id,m.id) OR 'branches.view-all'=ANY(membership_effective_permissions_058(m.tenant_id,m.id))) AS "allBranches",
      ARRAY(SELECT a.branch_id FROM user_branch_assignments a
        WHERE (a.tenant_id,a.user_id)=(m.tenant_id,m.user_id) AND a.revoked_at IS NULL) AS branches
      FROM memberships m JOIN users u ON u.id=m.user_id
      WHERE m.tenant_id=$1 AND m.is_active AND u.is_active ORDER BY u.name,u.id`,[auth.tenantId])).rows;
    const branches=(await db.query("SELECT id,name FROM branches WHERE tenant_id=$1 AND status='ACTIVE' ORDER BY name,id",[auth.tenantId])).rows;
    return {users,branches};
  });
});

async function mutation(db:PoolClient,userId:string) {
  if (!await reportGovernanceAvailable(db)) throw problem(409,'REPORT_SCHEMA_230_REQUIRED','Esta administración requiere el esquema 230.');
  await db.query("SELECT set_config('app.report_governance_actor',$1,true)",[userId]);
}

export const governancePropose = route(async req=>{
  const proposal=governanceProposal.parse(req.body), auth=governanceActor(req,proposal.kind,'propose');
  return reportsRepository.withTenant(auth.tenantId,async db=>{
    await mutation(db,auth.userId);
    const {rows:[item]}=await db.query(`INSERT INTO report_governance_230 (tenant_id,kind,branch_id,effective_on,payload,reason,prepared_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING ${selected()}`,[auth.tenantId,proposal.kind,
      proposal.kind==='GOAL'?proposal.branchId:null,proposal.effectiveOn,JSON.stringify(proposal.payload),proposal.reason,auth.userId]);
    await audit(db,auth.tenantId,auth.userId,'REPORT_GOVERNANCE_PROPOSED','report-governance',item.id,{kind:proposal.kind});
    return item;
  });
},201);

export const governanceReview = route(async req=>{
  const kind=kindSchema.parse(req.params.kind), id=uuid.parse(req.params.id), auth=governanceActor(req,kind,'review');
  const verdict=z.object({status:z.enum(['APPROVED','REJECTED']),reason}).strict().parse(req.body);
  return reportsRepository.withTenant(auth.tenantId,async db=>{
    await mutation(db,auth.userId);
    const {rows:[item]}=await db.query(`UPDATE report_governance_230 SET status=$4,decided_by=$5,decision_reason=$6
      WHERE tenant_id=$1 AND kind=$2 AND id=$3 AND status='PROPOSED' RETURNING ${selected()}`,
    [auth.tenantId,kind,id,verdict.status,auth.userId,verdict.reason]);
    if (!item) throw problem(409,'REPORT_PROPOSAL_NOT_OPEN','La propuesta ya fue decidida o no está disponible.');
    await audit(db,auth.tenantId,auth.userId,'REPORT_GOVERNANCE_DECIDED','report-governance',id,{kind,status:verdict.status});
    return item;
  });
});

export type MappingEntry = {accountId:string;lineId:string};
export async function approvedMapping(db:PoolClient,tenantId:string,on:string,excluded?:string) {
  const {rows:[version]}=await db.query<{id:string; effectiveOn:string; payload:{entries:MappingEntry[]}}>(`
    SELECT id,effective_on::text AS "effectiveOn",payload FROM report_governance_230
    WHERE tenant_id=$1 AND kind='MAP' AND status='APPROVED' AND effective_on<=$2::date AND ($3::uuid IS NULL OR id<>$3)
    ORDER BY effective_on DESC LIMIT 1`,[tenantId,on,excluded??null]);
  return version;
}

export const mappingPreview=route(async req=>{
  const auth=governanceActor(req,'MAP','view');
  const query=z.object({on:date,from:date.optional(),baselineOn:date.optional(),currency:z.string().regex(/^[A-Z]{3}$/).optional(),id:uuid.optional()}).strict().parse(req.query);
  return reportsRepository.withTenant(auth.tenantId,async db=>{
    if (!await reportGovernanceAvailable(db)) return {available:false};
    await financial.ensureSeeded(db,auth.tenantId);
    const settings=await financial.settings(db,auth.tenantId);
    const [accounts,lines,original,version]=await Promise.all([
      financial.accounts(db,auth.tenantId),financial.reportLines(db,auth.tenantId),financial.reportMappings(db,auth.tenantId),
      approvedMapping(db,auth.tenantId,query.baselineOn ?? query.on,query.id)
    ]);
    const baseline=resolveAccountLines(accounts,version?version.payload.entries.map(x=>({accountId:x.accountId,reportLineId:x.lineId})):original);
    const currencies=query.currency ?? settings.baseCurrency;
    const from=query.from ?? `${query.on.slice(0,7)}-01`;
    if (from>query.on) throw problem(422,'REPORT_PREVIEW_RANGE_INVALID','El inicio es posterior al corte.');
    const lineFilters={currency:currencies,branchId:null,allowedBranchIds:null,productId:null,officerUserId:null,cashRegisterId:null,bankAccountId:null};
    const [[totals],[result]]=await Promise.all([
      financial.accountSums(db,auth.tenantId,lineFilters,[{from:null,to:query.on}]),
      financial.accountSums(db,auth.tenantId,lineFilters,[{from,to:query.on}],{excludeClosing:true})
    ]);
    const proposal=query.id ? (await db.query<{payload:{entries:MappingEntry[]}}>(
      "SELECT payload FROM report_governance_230 WHERE tenant_id=$1 AND id=$2 AND kind='MAP'",[auth.tenantId,query.id])).rows[0] : undefined;
    if (query.id && !proposal) throw problem(404,'REPORT_PROPOSAL_NOT_FOUND','No se encontró la propuesta.');
    const after=proposal ? resolveAccountLines(accounts,proposal.payload.entries.map(x=>({accountId:x.accountId,reportLineId:x.lineId}))) : baseline;
    return {available:true,lines,currency:currencies,version:version?.id ?? null,accounts:accounts.map(account=>({
      ...account, before:baseline.get(account.id) ?? '',after:after.get(account.id) ?? '',
      debitMinusCredit:((['INCOME','EXPENSE'].includes(account.accountType)?result:totals)?.get(account.id) ?? 0n).toString()
    }))};
  });
});
