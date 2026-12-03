import type { PoolClient } from 'pg';
import { grantsPermission } from '../../core/security/permissions.js';
import type { BranchContext } from '../../shared/types.js';
import type { DetailedReportFilters } from './reports.schemas.js';
import type { ReportActor } from './reports.service.js';
import { reportGovernanceAvailable } from './report-governance.js';

const metrics = {
  PLACEMENT:['Colocación de préstamos','loans.view'],RECOVERY:['Recuperación de cartera','payments.view'],
  SAVINGS:['Captación de ahorros','accounts.view'],PORTFOLIO_GROWTH:['Crecimiento de cartera','loans.view'],
  CLIENTS:['Incorporación de clientes','clients.view'],PROFITABILITY:['Rentabilidad','accounting.view'],
  DELINQUENCY:['Morosidad','loans.view'],EFFICIENCY:['Eficiencia operativa','accounting.view']
} as const;

const formulas:Record<string,string> = {
  EXTERNAL_NET:'Desembolsos externos netos',PRINCIPAL:'Capital recuperado neto',TOTAL:'Importe recuperado neto',
  NET_LEDGER:'Entradas menos salidas contables',CHANGE:'Variación de capital',GROWTH_RATE:'Variación / capital inicial (%)',
  REGISTRATIONS:'Altas registro en sucursal de origen',NET_RESULT:'Ingresos menos gastos',
  NET_MARGIN:'Resultado / ingresos (%)',PAR30:'Capital con mora > 30 / capital total (%)',
  PAR60:'Capital con mora > 60 / capital total (%)',PAR90:'Capital con mora > 90 / capital total (%)',
  EXPENSE_RATIO:'Gasto operativo / ingreso bruto según metodología (%)'
};

const source = `WITH versions AS (
  SELECT DISTINCT ON (g.branch_id,g.payload->>'metric',g.payload->>'currency',g.payload->>'from',g.payload->>'to')
    g.id,g.tenant_id,g.branch_id,g.payload->>'metric' AS metric,g.payload->>'currency' AS currency,
    g.payload->>'formula' AS formula,g.payload->>'direction' AS direction,(g.payload->>'target')::numeric AS target,
    (g.payload->>'weight')::numeric AS weight,(g.payload->>'responsible')::uuid AS responsible,
    (g.payload->>'from')::date AS starts,(g.payload->>'to')::date AS ends,g.effective_on
  FROM report_governance_230 g
  WHERE g.tenant_id=$1 AND g.kind='GOAL' AND g.status='APPROVED'
    AND g.effective_on<=least((g.payload->>'to')::date,$4::date)
    AND ($5::uuid[] IS NULL OR g.branch_id=ANY($5)) AND g.payload->>'metric'=ANY($6::text[])
  ORDER BY g.branch_id,g.payload->>'metric',g.payload->>'currency',g.payload->>'from',g.payload->>'to',g.effective_on DESC
), current_goals AS (
  SELECT v.*,least(v.ends,$4::date) AS cutoff
  FROM versions v WHERE v.starts<=$3::date AND v.ends>=$2::date AND v.starts<=$4::date
), matches AS (
  SELECT g.*,prev.id AS prior,prev.ends AS "previousEnd"
  FROM current_goals g LEFT JOIN LATERAL (
    SELECT h.id,h.ends FROM versions h
    WHERE (h.branch_id,h.metric,h.currency,h.formula)=(g.branch_id,g.metric,g.currency,g.formula) AND h.ends<g.starts
    ORDER BY h.ends DESC,h.id LIMIT 1
  ) prev ON true
), needed AS (
  SELECT id FROM matches UNION SELECT prior FROM matches WHERE prior IS NOT NULL
), actuals AS MATERIALIZED (
  SELECT v.id, CASE v.metric
    WHEN 'PLACEMENT' THEN (
      SELECT coalesce(sum(d.amount * (CASE WHEN d.operational_date BETWEEN v.starts AND cut.ends THEN 1 ELSE 0 END
        -CASE WHEN (d.reversed_at AT TIME ZONE o.timezone)::date BETWEEN v.starts AND cut.ends THEN 1 ELSE 0 END)),0)
      FROM loan_disbursements d JOIN loans l ON (l.tenant_id,l.id)=(d.tenant_id,d.loan_id)
      WHERE d.tenant_id=v.tenant_id AND d.branch_id=v.branch_id AND l.currency=v.currency AND d.origin='REAL_DISBURSEMENT'
        AND d.status IN ('CONFIRMED','REVERSED') AND d.operational_date<=cut.ends)
    WHEN 'RECOVERY' THEN (
      SELECT coalesce(sum(CASE WHEN v.formula='TOTAL' THEN p.amount ELSE principal.amount END
        * (CASE WHEN p.operational_date BETWEEN v.starts AND cut.ends THEN 1 ELSE 0 END
        -CASE WHEN (p.voided_at AT TIME ZONE o.timezone)::date BETWEEN v.starts AND cut.ends THEN 1 ELSE 0 END)),0)
      FROM payments p
      LEFT JOIN LATERAL (SELECT coalesce(sum(a.principal_amount),0) AS amount FROM payment_allocations a
        WHERE (a.tenant_id,a.payment_id)=(p.tenant_id,p.id) AND v.formula='PRINCIPAL') principal ON true
      WHERE p.tenant_id=v.tenant_id AND p.collection_branch_id=v.branch_id AND p.currency=v.currency
        AND p.status IN ('CONFIRMED','VOIDED') AND p.operational_date<=cut.ends)
    WHEN 'SAVINGS' THEN (
      SELECT coalesce(sum(CASE m.direction WHEN 'CREDIT' THEN m.amount ELSE -m.amount END),0)
      FROM customer_account_movements m JOIN customer_accounts a ON (a.tenant_id,a.id)=(m.tenant_id,m.account_id)
      JOIN account_product_types p ON p.code=a.product_type
      WHERE m.tenant_id=v.tenant_id AND a.branch_id=v.branch_id AND m.currency=v.currency
        AND p.regulatory_class='DEPOSIT_TAKING' AND m.operational_date BETWEEN v.starts AND cut.ends)
    WHEN 'CLIENTS' THEN (
      SELECT count(*)::numeric FROM clients c WHERE c.tenant_id=v.tenant_id AND c.origin_branch_id=v.branch_id
        AND NOT c.is_anonymized AND ($7::boolean OR NOT c.is_archived)
        AND (c.created_at AT TIME ZONE o.timezone)::date BETWEEN v.starts AND cut.ends)
    WHEN 'PORTFOLIO_GROWTH' THEN CASE WHEN snapshots.open_known AND snapshots.end_known
      THEN CASE WHEN v.formula='CHANGE' THEN snapshots.closing-snapshots.opening
        ELSE 100*(snapshots.closing-snapshots.opening)/nullif(snapshots.opening,0) END END
    WHEN 'DELINQUENCY' THEN CASE WHEN snapshots.end_known THEN 100*snapshots.delinquent/nullif(snapshots.closing,0) END
    ELSE CASE WHEN accounting.covered THEN CASE v.formula
      WHEN 'NET_RESULT' THEN accounting.income-accounting.expense
      WHEN 'NET_MARGIN' THEN CASE WHEN accounting.income>0 THEN 100*(accounting.income-accounting.expense)/accounting.income END
      ELSE CASE WHEN accounting.classified AND accounting.gross>0 THEN 100*accounting.operating/accounting.gross END END END END AS actual
  FROM versions v JOIN needed n ON n.id=v.id JOIN financial_organizations_177 o ON o.id=v.tenant_id
  CROSS JOIN LATERAL (SELECT least(v.ends,$4::date) AS ends) cut
  LEFT JOIN LATERAL (
    SELECT EXISTS (SELECT 1 FROM report_portfolio_captures c WHERE (c.tenant_id,c.observed_on)=(v.tenant_id,v.starts-1)) AS open_known,
      EXISTS (SELECT 1 FROM report_portfolio_captures c WHERE (c.tenant_id,c.observed_on)=(v.tenant_id,cut.ends)) AS end_known,
      coalesce(sum(l.principal) FILTER (WHERE l.observed_on=v.starts-1),0) AS opening,
      coalesce(sum(l.principal) FILTER (WHERE l.observed_on=cut.ends),0) AS closing,
      coalesce(sum(l.principal) FILTER (WHERE l.observed_on=cut.ends
        AND l.delinquency_days>CASE v.formula WHEN 'PAR90' THEN 90 WHEN 'PAR60' THEN 60 ELSE 30 END),0) AS delinquent
    FROM report_portfolio_capture_loans l WHERE l.tenant_id=v.tenant_id AND l.branch_id=v.branch_id
      AND l.currency=v.currency AND l.observed_on IN (v.starts-1,cut.ends) AND v.metric IN ('PORTFOLIO_GROWTH','DELINQUENCY')
  ) snapshots ON v.metric IN ('PORTFOLIO_GROWTH','DELINQUENCY')
  LEFT JOIN LATERAL (
    SELECT EXISTS (SELECT 1 FROM accounting_adoptions a WHERE a.tenant_id=v.tenant_id AND a.currency=v.currency AND a.status='COMPLETED'
      AND coalesce(a.cutover_date,(SELECT min(j.operational_date) FROM accounting_journal_entries j
        WHERE j.tenant_id=v.tenant_id AND j.currency=v.currency AND j.entry_kind='POSTING' AND j.status IN ('POSTED','REVERSED')))<=v.starts
      ) AS covered,
      coalesce(sum(CASE WHEN l.direction='CREDIT' THEN l.amount ELSE -l.amount END) FILTER (WHERE a.account_type='INCOME'),0) AS income,
      coalesce(sum(CASE WHEN l.direction='DEBIT' THEN l.amount ELSE -l.amount END) FILTER (WHERE a.account_type='EXPENSE'),0) AS expense,
      NOT coalesce(bool_or(c.category IS NULL OR c.category NOT IN ('INTEREST_INCOME','OTHER_GROSS_INCOME',
        'INTEREST_EXPENSE','OPERATING_EXPENSE','EXCLUDED') OR (c.category<>'EXCLUDED' AND
        (a.account_type='INCOME')<>(c.category IN ('INTEREST_INCOME','OTHER_GROSS_INCOME'))))
        FILTER (WHERE a.account_type IN ('INCOME','EXPENSE')),false) AS classified,
      coalesce(sum(CASE WHEN l.direction='CREDIT' THEN l.amount ELSE -l.amount END)
        FILTER (WHERE c.category IN ('INTEREST_INCOME','OTHER_GROSS_INCOME','INTEREST_EXPENSE')),0) AS gross,
      coalesce(sum(CASE WHEN l.direction='DEBIT' THEN l.amount ELSE -l.amount END)
        FILTER (WHERE c.category='OPERATING_EXPENSE'),0) AS operating
    FROM accounting_journal_entries e JOIN accounting_journal_lines l ON (l.tenant_id,l.entry_id)=(e.tenant_id,e.id)
    JOIN accounting_chart_of_accounts a ON (a.tenant_id,a.id)=(l.tenant_id,l.account_id)
    LEFT JOIN LATERAL (
      SELECT m.classifications->>a.id::text AS category FROM report_profitability_methodologies m
      WHERE v.metric='EFFICIENCY' AND m.tenant_id=v.tenant_id AND m.status='APPROVED' AND m.effective_on<=e.operational_date
      ORDER BY m.effective_on DESC LIMIT 1
    ) c ON true
    WHERE e.tenant_id=v.tenant_id AND l.branch_id=v.branch_id AND e.currency=v.currency AND e.entry_kind='POSTING'
      AND e.status IN ('POSTED','REVERSED') AND e.operation_type<>'FISCAL_YEAR_CLOSE'
      AND e.operational_date BETWEEN v.starts AND cut.ends AND v.metric IN ('PROFITABILITY','EFFICIENCY')
  ) accounting ON v.metric IN ('PROFITABILITY','EFFICIENCY')
), results AS (
  SELECT m.id,b.name AS branch,u.name AS owner,m.metric,m.formula,m.direction,m.currency,m.target,m.weight,
    m.starts::text AS starts,m.ends::text AS ends,m.cutoff::text AS cutoff,m.effective_on::text AS "effectiveOn",
    m."previousEnd"::text, round(a.actual,4) AS actual,round(p.actual,4) AS previous,
    round(a.actual-p.actual,4) AS comparison,
    round(CASE m.direction WHEN 'UP' THEN a.actual-m.target ELSE m.target-a.actual END,4) AS deviation,
    CASE WHEN a.actual IS NULL THEN NULL
      WHEN m.target=0 THEN CASE WHEN (m.direction='UP' AND a.actual>=0) OR (m.direction='DOWN' AND a.actual<=0) THEN 100 ELSE 0 END
      WHEN m.direction='UP' THEN round(100*a.actual/m.target,2)
      WHEN a.actual<=0 THEN 100 ELSE round(100*m.target/a.actual,2) END AS compliance
  FROM matches m JOIN branches b ON (b.tenant_id,b.id)=(m.tenant_id,m.branch_id)
  JOIN users u ON u.id=m.responsible
  JOIN actuals a ON a.id=m.id LEFT JOIN actuals p ON p.id=m.prior
)`;

export async function readBranchGoals(db:PoolClient,auth:ReportActor,branch:BranchContext,
  filter:DetailedReportFilters,page:number,limit:number) {
  if (!await reportGovernanceAvailable(db)) return {rows:[],total:0,
    summary:[{type:'text' as const,label:'Fuente',value:'Requiere el esquema 230.'}]};
  const allowed=Object.entries(metrics).filter(([,value])=>grantsPermission(auth.permissions,value[1])).map(([key])=>key);
  const branches=filter.branchId ? [filter.branchId] : branch.canViewAll ? null : branch.allowedBranchIds;
  const args=[auth.tenantId,filter.from,filter.to,[filter.to,filter.operationalDate].sort()[0],branches,allowed,filter.readArchivedClients ?? false];
  const {rows}=await db.query(`${source}
    SELECT *,round(compliance*weight/100,2) AS weighted,count(*) OVER()::int AS "__total"
    FROM results ORDER BY starts DESC,branch,metric,currency,id LIMIT $8 OFFSET $9`,[...args,limit,(page-1)*limit]);
  const total=rows[0]?.__total ?? (page>1 ? (await db.query(`${source} SELECT count(*)::int AS total FROM results`,args)).rows[0]?.total ?? 0 : 0);
  return {total,rows:rows.map(({__total:_,metric,formula,direction,...row})=>({...row,metric:metrics[metric as keyof typeof metrics]?.[0],
    formula:formulas[formula],direction:direction==='UP'?'Aumentar':'Disminuir'})),summary:[
      {type:'text' as const,label:'Cobertura',value:'Sin corte, cobertura, clasificación aprobada o denominador válido, el resultado queda vacío.'},
      {type:'text' as const,label:'Comparativo',value:'Última meta anterior con la misma sucursal, moneda, indicador y fórmula.'}
    ]};
}
