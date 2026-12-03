import type { PoolClient } from 'pg';
import { clientNameSql } from '../../shared/client-display-name.js';
import { CLIENT_IN_PORTFOLIO_SQL } from '../customers/client-scope.js';
import { ACCOUNT_IN_PORTFOLIO_SQL } from '../accounts/account-portfolio-scope.js';
import type { DetailedReportFilters } from './reports.schemas.js';
import { reportRiskAvailable } from './report-risk-evidence.js';

type Mode = 'individual' | 'group' | 'coverage';

export async function readRiskDepositReport(
  db: PoolClient, tenantId: string, filter: DetailedReportFilters, page: number, limit: number, mode: Mode
) {
  if (!await reportRiskAvailable(db)) return null;
  const cutoff = filter.to || filter.operationalDate;
  if (cutoff>filter.operationalDate) throw { status: 422, code: 'REPORT_RANGE_INVALID',
    message: 'El corte no puede ser posterior al día operativo.' };
  const groups = mode==='group' ? `, latest_group AS (
    SELECT DISTINCT ON (group_id) group_id,name,valid_until,members FROM economic_group_versions
    WHERE tenant_id=$1 AND status='APPROVED' AND valid_from<=$6::date ORDER BY group_id,valid_from DESC
  ), membership AS (
    SELECT g.group_id,g.name,m."clientId" AS client_id FROM latest_group g
    CROSS JOIN LATERAL jsonb_to_recordset(g.members) m("clientId" uuid)
    WHERE g.valid_until IS NULL OR g.valid_until>$6::date
  )` : '';
  const policy = mode==='coverage' ? `, policies AS (
    SELECT DISTINCT ON (currency) id,currency,amount,details,expires_on FROM report_risk_evidence_229
    WHERE tenant_id=$1 AND kind='COVERAGE' AND status='APPROVED' AND effective_on<=$6::date
    ORDER BY currency,effective_on DESC
  ), assessed AS (
    SELECT v.client_id::text AS id,max(v.holder) AS holder,v.currency,count(DISTINCT v.account_id)::int AS accounts,
      sum(v.cents)/100 AS balance,
      CASE WHEN p.id IS NOT NULL AND (p.expires_on IS NULL OR p.expires_on>$6::date)
        THEN least(p.amount*100,floor(coalesce(sum(v.cents) FILTER (WHERE NOT (p.details->'excludedProducts' ? v.product_type)),0)
          *(p.details->>'bps')::numeric/10000))/100 END AS insured
    FROM visible v LEFT JOIN policies p ON p.currency=v.currency
    GROUP BY v.client_id,v.currency,p.id,p.amount,p.details,p.expires_on
  ), report_rows AS (
    SELECT *,balance-insured AS uninsured,CASE WHEN insured IS NULL THEN 'Sin política vigente'
      WHEN insured=0 THEN 'No asegurado' WHEN insured=balance THEN 'Asegurado' ELSE 'Parcialmente asegurado' END AS coverage
    FROM assessed
  )` : `, aggregated AS (
    SELECT ${mode==='group' ? "coalesce('G:'||g.group_id::text,'C:'||v.client_id::text)" : 'v.client_id::text'} AS id,
      ${mode==='group' ? 'max(coalesce(g.name,v.holder))' : 'max(v.holder)'} AS holder,
      v.currency,count(DISTINCT v.account_id)::int AS accounts,sum(v.cents)/100 AS balance
    FROM visible v ${mode==='group' ? 'LEFT JOIN membership g ON g.client_id=v.client_id' : ''}
    GROUP BY 1,v.currency
  ), report_rows AS (
    SELECT *,round(balance*100/nullif(sum(balance) OVER (PARTITION BY currency),0),2) AS share FROM aggregated
  )`;

  // Divide each account once. Assign residual cents before hiding inaccessible participants.
  const source = `WITH accounts AS MATERIALIZED (
    SELECT a.id,a.tenant_id,a.currency,a.product_type,o.timezone,
      customer_account_ledger_balance_162(a.tenant_id,a.id,$6::date)*100 AS cents
    FROM customer_accounts a JOIN organizations o ON o.id=a.tenant_id
    JOIN account_product_types t ON t.code=a.product_type
    WHERE a.tenant_id=$1 AND t.regulatory_class='DEPOSIT_TAKING'
      AND ($2::uuid IS NULL OR a.branch_id=$2) AND (NOT $3::boolean OR ${ACCOUNT_IN_PORTFOLIO_SQL('a','$4')})
  ), slices AS (
    SELECT a.id AS account_id,a.tenant_id,a.currency,a.product_type,a.cents,s."clientId" AS client_id,
      floor(a.cents*s.bps/10000) AS base,mod(a.cents*s.bps,10000) AS remainder
    FROM accounts a
    LEFT JOIN LATERAL (
      SELECT e.details,e.expires_on FROM report_risk_evidence_229 e
      WHERE (e.tenant_id,e.account_id)=(a.tenant_id,a.id) AND e.kind='OWNERSHIP' AND e.status='APPROVED'
        AND e.effective_on<=$6::date ORDER BY e.effective_on DESC LIMIT 1
    ) v ON true
    LEFT JOIN LATERAL (
      SELECT h.client_id FROM customer_account_parties h
      WHERE (h.tenant_id,h.account_id)=(a.tenant_id,a.id) AND h.role='PRIMARY_HOLDER'
        AND h.valid_from<($6::date+1)::timestamp AT TIME ZONE a.timezone
        AND (h.valid_until IS NULL OR h.valid_until>=($6::date+1)::timestamp AT TIME ZONE a.timezone)
      ORDER BY h.valid_from DESC,h.id DESC LIMIT 1
    ) h ON true
    CROSS JOIN LATERAL jsonb_to_recordset(CASE WHEN v.details IS NOT NULL AND (v.expires_on IS NULL OR v.expires_on>$6::date)
      THEN v.details->'participants' WHEN h.client_id IS NOT NULL
      THEN jsonb_build_array(jsonb_build_object('clientId',h.client_id,'bps',10000)) ELSE '[]'::jsonb END)
      AS s("clientId" uuid,bps integer)
    WHERE a.cents>0
  ), split AS (
    SELECT tenant_id,account_id,currency,product_type,client_id,
      base+CASE WHEN row_number() OVER (PARTITION BY account_id ORDER BY remainder DESC,client_id)
        <=cents-sum(base) OVER (PARTITION BY account_id) THEN 1 ELSE 0 END AS cents
    FROM slices
  ), visible AS (
    SELECT s.*,${clientNameSql('c')} AS holder
    FROM split s JOIN clients c ON (c.tenant_id,c.id)=(s.tenant_id,s.client_id)
    WHERE s.cents>0 AND NOT c.is_anonymized AND ($5::boolean OR NOT c.is_archived)
      AND (NOT $3 OR ${CLIENT_IN_PORTFOLIO_SQL('c','$4')})
  )${groups}${policy}`;
  const args = [tenantId,filter.branchId || null,filter.assignedOnly,filter.currentUserId,filter.readArchivedClients ?? false,cutoff];
  const { rows } = await db.query(`${source} SELECT ${mode==='individual' ? 'id AS "clientId",' : ''}
    holder,currency,accounts,balance,${mode==='coverage' ? 'insured,uninsured,coverage' : 'share'},count(*) OVER()::int AS "__total"
    FROM report_rows ORDER BY currency,balance DESC,id LIMIT $7 OFFSET $8`,[...args,limit,(page-1)*limit]);
  const { rows: totals } = await db.query(`${source}, ordered AS (
    SELECT *,row_number() OVER(PARTITION BY currency ORDER BY balance DESC,id) AS position FROM report_rows
  ) SELECT currency,sum(balance)::text AS balance,count(*)::int AS count,
    ${mode==='coverage' ? 'sum(insured)::text AS insured,sum(uninsured)::text AS uninsured'
      : `round(max(balance)*100/nullif(sum(balance),0),2)::text AS "topOne",
         round(sum(balance) FILTER (WHERE position<=5)*100/nullif(sum(balance),0),2)::text AS "topFive"`}
    FROM ordered GROUP BY currency ORDER BY currency`,args);
  return { rows: rows.map(({ __total: _total,...row }) => row),
    total: totals.reduce((sum,row) => sum+row.count,0),
    summary: [
      { label: 'Corte',type:'text' as const,value:cutoff },
      ...totals.flatMap(row => [
        { label:'Saldo positivo atribuido visible',type:'money' as const,value:row.balance,currency:row.currency },
        ...(mode==='coverage'
          ? row.insured===null ? [{ label:`Cobertura · ${row.currency}`,type:'text' as const,value:'Sin política vigente' }] : [
            { label:'Importe asegurado',type:'money' as const,value:row.insured,currency:row.currency },
            { label:'Importe no asegurado',type:'money' as const,value:row.uninsured,currency:row.currency }]
          : [{ label:`Mayor participación · ${row.currency}`,type:'text' as const,value:`${row.topOne}%` },
            { label:`Cinco mayores participaciones · ${row.currency}`,type:'text' as const,value:`${row.topFive}%` }])
      ])
    ] };
}
