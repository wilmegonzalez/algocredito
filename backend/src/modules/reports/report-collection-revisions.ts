import type { Request, RequestHandler } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { grantsPermission } from '../../core/security/permissions.js';
import { authOf, uuid } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { branchContextOf } from '../branches/branch-access.service.js';
import { hasAssignedPortfolioScope } from '../customers/client-workflow.service.js';
import { reportsRepository } from './reports.repository.js';

const reason = z.string().trim().min(10).max(1000);
const proposal = z.object({ opensOn: z.iso.date(), closesOn: z.iso.date(), reason }).strict();
const decision = z.object({ status: z.enum(['APPROVED','REJECTED']), reason }).strict();

function institutionActor(req: Request, permission?: string) {
  const auth = authOf(req);
  const scope = branchContextOf(req);
  if (!scope.canViewAll || scope.mode !== 'ALL' || hasAssignedPortfolioScope(auth.permissions, auth.assignedPortfolioScope)
    || ['reports.view','collections.view','payments.view',...(permission ? [permission] : [])]
      .some(key => !grantsPermission(auth.permissions,key))) {
    throw { status: 403, code: 'COLLECTION_REVISION_FORBIDDEN', message: 'Se requiere acceso institucional autorizado.' };
  }
  return auth;
}
export async function collectionRevisionsAvailable(client: PoolClient) {
  const { rows } = await client.query<{ available: boolean }>(
    "SELECT to_regclass('public.report_collection_revisions') IS NOT NULL AS available");
  return rows[0]?.available === true;
}

const revisionColumns = `id,version,opens_on::text AS "opensOn",closes_on::text AS "closesOn",method_version AS "methodVersion",
  recorded_through AS "recordedThrough",status,reason,proposed_by AS "proposedBy",decided_by AS "decidedBy",
  decision_reason AS "decisionReason",evidence_complete AS "evidenceComplete"`;

export async function collectRevision(client: PoolClient, tenantId: string, opensOn: string, closesOn: string) {
  const result = await client.query(`
    WITH periods AS (
      SELECT o.observed_at AS opened_at,c.observed_at AS closed_at,m.version,
        o.observed_at>=migration.applied_at AS covered
      FROM report_collection_boundaries o JOIN report_collection_boundaries c ON c.tenant_id=o.tenant_id
      JOIN LATERAL (
        SELECT applied_at FROM schema_migrations
        WHERE version=222 OR (version>=222 AND name='baseline_v'||version::text)
        ORDER BY (version=222) DESC,version LIMIT 1
      ) migration ON true
      JOIN LATERAL (SELECT version FROM report_collection_methods WHERE tenant_id=o.tenant_id AND status='APPROVED'
        AND effective_on<=o.boundary_date AND decided_at<=o.observed_at ORDER BY effective_on DESC LIMIT 1) m ON true
      WHERE o.tenant_id=$1 AND o.boundary_date=$2::date AND c.boundary_date=$3::date
        AND (c.boundary_date=(o.boundary_date+interval '1 month')::date
          OR (date_trunc('quarter',o.boundary_date::timestamp)::date=o.boundary_date
            AND c.boundary_date=(o.boundary_date+interval '3 months')::date)
          OR (date_trunc('year',o.boundary_date::timestamp)::date=o.boundary_date
            AND c.boundary_date=(o.boundary_date+interval '1 year')::date))
    ), starts AS (
      SELECT e.loan_id,d.id AS disbursement_id,d.currency,d.amount,e.observed->'executedSchedule' AS schedule
      FROM periods p JOIN report_obligation_evidence e ON e.tenant_id=$1 AND e.origin='loan_disbursements'
        AND e.action='INSERT' AND e.observed_at>=p.opened_at
      JOIN loan_disbursements d ON (d.tenant_id,d.id)=($1,e.source_id)
      WHERE d.origin='REAL_DISBURSEMENT' AND d.status='CONFIRMED' AND d.operational_date>=$2::date
        AND d.operational_date<$3::date
    ), opening AS (
      SELECT o.installment_id,o.loan_id,o.currency,o.due_on,o.principal,
        CASE WHEN o.due_on<$2::date THEN 'OVERDUE' ELSE 'PERIOD' END AS cohort
      FROM periods p JOIN report_collection_obligations o ON o.tenant_id=$1 AND o.opens_on=$2::date
      WHERE o.due_on<$3::date
    ), originating AS (
      SELECT i.id AS installment_id,s.loan_id,s.currency,i."dueOn" AS due_on,i.principal,'ORIGINATED' AS cohort
      FROM starts s CROSS JOIN LATERAL jsonb_to_recordset(s.schedule) i(id uuid,"dueOn" date,principal numeric)
      WHERE i."dueOn"<$3::date AND i.principal>0
        AND NOT EXISTS (SELECT 1 FROM report_collection_obligations o
          WHERE o.tenant_id=$1 AND o.opens_on=$2::date AND o.loan_id=s.loan_id)
    ), obligations AS (
      SELECT * FROM opening UNION ALL SELECT * FROM originating
    ), relevant AS (
      SELECT DISTINCT loan_id FROM obligations
    ), receipts AS (
      SELECT p.id,p.loan_id,p.operational_date,p.status,p.classification,p.currency,p.voided_at
      FROM payments p JOIN relevant l ON l.loan_id=p.loan_id
      WHERE p.tenant_id=$1 AND p.operational_date<$3::date
        AND (p.operational_date>=$2::date OR p.voided_at IS NOT NULL)
    ), linked AS (
      SELECT p.*,a.principal_amount,coalesce(a.installment_id,history.installment_id) AS installment_id
      FROM receipts p JOIN payment_allocations a ON (a.tenant_id,a.payment_id)=($1,p.id)
      LEFT JOIN LATERAL (
        SELECT (coalesce(nullif(e.observed->>'installment_id',''),e.previous->>'installment_id'))::uuid AS installment_id
        FROM report_obligation_evidence e WHERE e.tenant_id=$1 AND e.origin='payment_allocations'
          AND e.source_id=a.id AND (e.observed->>'installment_id' IS NOT NULL OR e.previous->>'installment_id' IS NOT NULL)
        ORDER BY e.sequence DESC LIMIT 1
      ) history ON a.installment_id IS NULL
      WHERE a.principal_amount>0
    ), paid AS (
      SELECT o.installment_id,least(o.principal,coalesce(sum(a.principal_amount),0)) AS amount
      FROM obligations o LEFT JOIN linked a ON a.installment_id=o.installment_id AND a.loan_id=o.loan_id
        AND a.status='CONFIRMED' AND a.classification<>'PRINCIPAL_PREPAYMENT'
        AND a.operational_date>=greatest(o.due_on,$2::date)
        AND NOT EXISTS (SELECT 1 FROM report_collection_open_receipts p
          WHERE (p.tenant_id,p.opens_on,p.payment_id)=($1,$2::date,a.id))
        AND NOT EXISTS (SELECT 1 FROM loan_charge_offs c
          JOIN payments receipt ON (receipt.tenant_id,receipt.id)=($1,a.id)
          WHERE c.tenant_id=$1 AND c.loan_id=a.loan_id AND c.status='APPLIED'
            AND c.decided_at<=receipt.created_at)
      GROUP BY o.installment_id,o.principal
    ), reversed_receipts AS (
      SELECT o.source_id AS payment_id,min(j.operational_date) AS reversed_on
      FROM accounting_events o JOIN accounting_events r ON (r.tenant_id,r.reversal_of_event_id)=(o.tenant_id,o.id)
      JOIN accounting_journal_entries j ON (j.tenant_id,j.id)=(r.tenant_id,r.journal_entry_id)
      WHERE o.tenant_id=$1 AND o.source_type='payment' AND j.entry_kind='POSTING'
      GROUP BY o.source_id
    ), reversals AS (
      SELECT a.currency,sum(a.principal_amount) AS amount
      FROM linked a JOIN reversed_receipts r ON r.payment_id=a.id
      WHERE a.status='VOIDED' AND a.operational_date<$2::date
        AND r.reversed_on>=$2::date AND r.reversed_on<$3::date
      GROUP BY a.currency
    ), totals AS (
      SELECT o.currency,
        coalesce(sum(o.principal) FILTER (WHERE o.cohort='OVERDUE'),0) AS opening_overdue,
        coalesce(sum(o.principal) FILTER (WHERE o.cohort='PERIOD'),0) AS period_due,
        coalesce(sum(o.principal) FILTER (WHERE o.cohort='ORIGINATED'),0) AS originated_due,
        sum(p.amount) AS recovered
      FROM obligations o JOIN paid p USING(installment_id) GROUP BY o.currency
    )
    SELECT periods.version AS method_version, statement_timestamp() AS recorded_through,pg_current_snapshot()::text AS snapshot,
      periods.covered
        AND NOT EXISTS (SELECT 1 FROM starts s WHERE s.schedule IS NULL OR s.amount IS NULL
          OR s.amount IS DISTINCT FROM (SELECT sum(i.principal)
            FROM jsonb_to_recordset(s.schedule) i(principal numeric)))
        AND NOT EXISTS (SELECT 1 FROM loan_disbursements d WHERE d.tenant_id=$1 AND d.origin='REAL_DISBURSEMENT'
          AND d.status='CONFIRMED' AND d.operational_date>=$2::date AND d.operational_date<$3::date
          AND d.disbursed_at>=periods.opened_at AND NOT EXISTS (SELECT 1 FROM starts s WHERE s.disbursement_id=d.id))
        AND NOT EXISTS (SELECT 1 FROM linked WHERE installment_id IS NULL AND status='CONFIRMED'
          AND operational_date>=$2::date AND classification<>'PRINCIPAL_PREPAYMENT')
        AND NOT EXISTS (SELECT 1 FROM linked a WHERE a.status='VOIDED' AND a.operational_date<$2::date
          AND a.voided_at>=periods.opened_at AND a.voided_at<periods.closed_at
          AND NOT EXISTS (SELECT 1 FROM reversed_receipts r WHERE r.payment_id=a.id)) AS evidence_complete,
      (SELECT coalesce(jsonb_agg(jsonb_build_object(
        'currency',t.currency,'opening_overdue',t.opening_overdue::text,'period_due',t.period_due::text,
        'originated_due',t.originated_due::text,'recovered',t.recovered::text,
        'prior_reversals',coalesce(r.amount,0)::text)),'[]'::jsonb)
       FROM totals t LEFT JOIN reversals r USING(currency)) AS amounts
    FROM periods
  `,[tenantId,opensOn,closesOn]);
  return result.rows[0];
}

export const listCollectionRevisions: RequestHandler = async (req,res,next) => {
  try {
    const auth=institutionActor(req);
    const before=z.coerce.number().int().min(0).max(100000).default(0).parse(req.query.offset);
    const output = await reportsRepository.withTenant(auth.tenantId,async client => {
      if (!await collectionRevisionsAvailable(client)) return { available:false,items:[],nextOffset:null };
      const { rows }=await client.query(`SELECT ${revisionColumns},
        (SELECT coalesce(jsonb_agg(jsonb_build_object('currency',a.currency,'openingOverdue',a.opening_overdue::text,
          'periodDue',a.period_due::text,'originatedDue',a.originated_due::text,'recovered',a.recovered::text,
          'priorReversals',a.prior_reversals::text) ORDER BY a.currency),'[]'::jsonb)
         FROM report_collection_revision_amounts a WHERE (a.tenant_id,a.revision_id)=(r.tenant_id,r.id)) AS amounts
        FROM report_collection_revisions r WHERE r.tenant_id=$1
        ORDER BY opens_on DESC,closes_on,version DESC LIMIT 21 OFFSET $2`,[auth.tenantId,before]);
      return { available:true,items:rows.slice(0,20),nextOffset:rows.length>20 ? before+20 : null };
    },{readOnlySnapshot:true});
    res.set('Cache-Control','private, no-store').json(output);
  } catch (error) { next(error); }
};

export function mutateCollectionRevision(review: boolean): RequestHandler {
  return async (req,res,next) => {
    try {
      const auth = institutionActor(req,review ? 'accounting.period.manage' : 'collection-goals.manage');
      const result = await reportsRepository.withTenant(auth.tenantId,async client => {
        if (!await collectionRevisionsAvailable(client)) {
          throw { status:409,code:'COLLECTION_REVISION_SCHEMA_REQUIRED',message:'Las revisiones requieren el esquema 222.' };
        }
        await client.query(`SELECT pg_advisory_xact_lock(hashtextextended('report-collection:'||$1,0)),
          set_config('app.report_collection_actor',$2,true)`,[auth.tenantId,auth.userId]);
        if (!review) {
          const data=proposal.parse(req.body);
          const pending=await client.query(`SELECT 1 FROM report_collection_revisions
            WHERE tenant_id=$1 AND opens_on=$2 AND closes_on=$3 AND status='PROPOSED'`,[auth.tenantId,data.opensOn,data.closesOn]);
          if (pending.rowCount) throw {status:409,code:'COLLECTION_REVISION_PENDING',message:'Ya existe una revisión pendiente para ese corte.'};
          const calculation = await collectRevision(client,auth.tenantId,data.opensOn,data.closesOn);
          if (!calculation || !calculation.evidence_complete) {
            throw {status:409,code:'COLLECTION_REVISION_EVIDENCE_REQUIRED',message:'El corte necesita evidencia completa y una metodología aprobada.'};
          }
          const { rows:[revision] }=await client.query(`INSERT INTO report_collection_revisions
            (tenant_id,opens_on,closes_on,version,method_version,recorded_through,evidence_snapshot,reason,proposed_by,evidence_complete)
            SELECT $1,$2,$3,coalesce(max(version),0)+1,$4,$5,$6,$7,$8,$9 FROM report_collection_revisions
            WHERE tenant_id=$1 AND opens_on=$2 AND closes_on=$3 RETURNING ${revisionColumns}`,
          [auth.tenantId,data.opensOn,data.closesOn,calculation.method_version,calculation.recorded_through,
            calculation.snapshot,data.reason,auth.userId,calculation.evidence_complete]);
          await client.query(`INSERT INTO report_collection_revision_amounts
            (tenant_id,revision_id,currency,opening_overdue,period_due,originated_due,recovered,prior_reversals)
            SELECT $1,$2,a.currency,a.opening_overdue,a.period_due,a.originated_due,a.recovered,a.prior_reversals
            FROM jsonb_to_recordset($3::jsonb) a(currency text,opening_overdue numeric,period_due numeric,
              originated_due numeric,recovered numeric,prior_reversals numeric)`,
          [auth.tenantId,revision.id,JSON.stringify(calculation.amounts)]);
          await audit(client,auth.tenantId,auth.userId,'COLLECTION_REVISION_PROPOSED','report-collection-revision',revision.id,
            { version:revision.version,opensOn:data.opensOn,closesOn:data.closesOn });
          return revision;
        }
        const id=uuid.parse(req.params.revisionId);
        const data=decision.parse(req.body);
        const { rows:[current] }=await client.query('SELECT proposed_by,status FROM report_collection_revisions WHERE tenant_id=$1 AND id=$2',
          [auth.tenantId,id]);
        if (!current) throw {status:404,code:'COLLECTION_REVISION_NOT_FOUND',message:'No se encontró la revisión.'};
        if (current.proposed_by===auth.userId) throw {status:403,code:'COLLECTION_REVISION_INDEPENDENT_REVIEW',message:'Otra persona debe decidir la revisión.'};
        if (current.status!=='PROPOSED') throw {status:409,code:'COLLECTION_REVISION_ALREADY_DECIDED',message:'La revisión ya tiene una decisión.'};
        const { rows:[updated] }=await client.query(`UPDATE report_collection_revisions
          SET status=$3,decided_by=$4,decision_reason=$5 WHERE tenant_id=$1 AND id=$2 RETURNING ${revisionColumns}`,
          [auth.tenantId,id,data.status,auth.userId,data.reason]);
        await audit(client,auth.tenantId,auth.userId,'COLLECTION_REVISION_DECIDED','report-collection-revision',id,
          {version:updated.version,status:data.status,reason:data.reason});
        return updated;
      });
      res.status(review ? 200 : 201).json(result);
    } catch (error) { next(error); }
  };
}

export async function readCollectionRevisions(client: PoolClient, tenantId: string, branch: import('../../shared/types.js').BranchContext,
  filters: import('./reports.schemas.js').DetailedReportFilters, page: number, limit: number) {
  if (!branch.canViewAll || branch.mode!=='ALL' || filters.assignedOnly || filters.branchId) {
    throw {status:403,code:'COLLECTION_REVISION_INSTITUTION_ONLY',message:'Selecciona Todas las sucursales con acceso institucional.'};
  }
  if (!await collectionRevisionsAvailable(client)) return {rows:[],total:0,summary:[]};
  const args=[tenantId,filters.from,filters.to];
  const source=`FROM report_collection_revisions r
    JOIN report_collection_revision_amounts a ON (a.tenant_id,a.revision_id)=(r.tenant_id,r.id)
    WHERE r.tenant_id=$1 AND r.status='APPROVED' AND r.opens_on>=$2::date AND r.closes_on-1<=$3::date`;
  const {rows}=await client.query(`SELECT r.id AS reference,r.version,r.method_version AS "methodVersion",
    r.opens_on::text AS "opensOn",(r.closes_on-1)::text AS "endsOn",
    to_char(r.recorded_through AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS')||' UTC' AS "recordedThrough",
    a.currency,a.opening_overdue AS "openingOverdue",a.period_due AS "periodDue",
    a.originated_due AS "originatedDue",a.recovered,a.prior_reversals AS "priorReversals",
    round(a.recovered*100/nullif(a.opening_overdue+a.period_due+a.originated_due,0),2) AS effectiveness,
    count(*) OVER()::int AS "__total"
    ${source} ORDER BY r.opens_on DESC,r.closes_on DESC,r.version DESC,a.currency LIMIT $4 OFFSET $5`,
  [...args,limit,(page-1)*limit]);
  const total=rows[0]?.__total ?? (page>1
    ? (await client.query(`SELECT count(*)::int AS total ${source}`,args)).rows[0]?.total ?? 0 : 0);
  return {rows:rows.map(({__total:_total,...row})=>row),total,summary:[]};
}
