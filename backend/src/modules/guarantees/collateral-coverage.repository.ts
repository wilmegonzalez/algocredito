import type { PoolClient } from 'pg';
import { currentPortfolioCte } from '../portfolio-aging/portfolio-aging.repository.js';

export interface CoverageScope {
  tenantId: string; date: string; userId: string;
  branchId?: string; productId?: string; ownerId?: string; loanId?: string; clientId?: string;
  search?: string; readArchivedClients?: boolean;
}

// Return one row per asset, even if there are several active loan links. A
// declined or pending replacement keeps the last approved appraisal effective.
export const collateralValues = `
  SELECT a.id,a.tenant_id,a.asset_type,a.validation_status,v.id AS valuation_id,v.currency,v.version,
         v.commercial,v.realization,v.valid_until,v.remind_on,v.allocations,v.prepared_by,
         trunc(coalesce(eligible.value,0),2) AS eligible,
         CASE WHEN v.id IS NULL THEN 'PENDIENTE'
              WHEN v.valid_until<=$2::date THEN 'VENCIDA'
              WHEN v.restriction IS NOT NULL OR a.validation_status<>'VALIDATED' OR eligible.value IS NULL THEN 'RESTRINGIDA'
              WHEN v.remind_on<=$2::date THEN 'REVALORAR'
              ELSE 'VIGENTE' END AS appraisal_status
    FROM collateral_assets a
    JOIN clients holder ON (holder.tenant_id,holder.id)=(a.tenant_id,a.client_id)
    LEFT JOIN LATERAL (
      SELECT snapshot.* FROM collateral_valuations snapshot
      WHERE (snapshot.tenant_id,snapshot.collateral_id)=(a.tenant_id,a.id) AND snapshot.status='APPROVED'
      ORDER BY snapshot.version DESC LIMIT 1
    ) v ON true
    LEFT JOIN collateral_valuation_methods m ON (m.tenant_id,m.id)=(v.tenant_id,v.method_id)
    LEFT JOIN LATERAL (
      SELECT greatest(0, least(v.commercial*m.commercial_pct/100,v.realization*m.realization_pct/100)
        *v.ownership_pct/100-coalesce((SELECT sum(l.amount)
          FROM jsonb_to_recordset(v.liens) AS l(amount numeric)),0)) AS value
      WHERE v.valid_until>$2::date AND v.restriction IS NULL AND a.validation_status='VALIDATED'
        AND EXISTS (SELECT 1 FROM guarantee_documents e WHERE (e.tenant_id,e.id,e.collateral_id)=(v.tenant_id,v.evidence_id,v.collateral_id)
          AND e.is_active)
    ) eligible ON true
    WHERE a.tenant_id=$1 AND a.is_active AND NOT holder.is_archived AND NOT holder.is_anonymized`;

export async function readCollateralCoverage(db: PoolClient, scope: CoverageScope, page: number, limit: number) {
  const source = `${currentPortfolioCte},
    asset_value AS (${collateralValues}),
    per_loan AS (
      SELECT g.loan_id,count(*)::int AS assets,
        count(*) FILTER (WHERE a.appraisal_status='PENDIENTE')::int AS pending,
        count(*) FILTER (WHERE a.appraisal_status='VENCIDA')::int AS expired,
        count(*) FILTER (WHERE a.appraisal_status='REVALORAR')::int AS renewal,
        count(*) FILTER (WHERE a.appraisal_status='RESTRINGIDA' OR (a.currency IS NOT NULL AND a.currency<>p.currency))::int AS restricted,
        coalesce(sum(trunc(a.eligible*x.percent/100,2)) FILTER (WHERE a.currency=p.currency),0) AS assigned
      FROM calculated p JOIN loan_collateral g ON g.tenant_id=$1 AND g.loan_id=p.id AND g.is_active
      JOIN asset_value a ON (a.tenant_id,a.id)=(g.tenant_id,g.collateral_id)
      LEFT JOIN LATERAL (
        SELECT x.percent FROM jsonb_to_recordset(a.allocations) AS x("linkId" uuid,percent numeric) WHERE x."linkId"=g.id
      ) x ON true
      GROUP BY g.loan_id
    ), rows AS (
      SELECT p.id AS "loanId",p.loan_number AS "loanNumber",p.currency,p.principal_balance AS principal,
        x.assigned,least(x.assigned,p.principal_balance) AS covered, greatest(0,p.principal_balance-x.assigned) AS uncovered,
        round(100*least(x.assigned,p.principal_balance)/p.principal_balance,2) AS share,
        CASE WHEN x.assigned>=p.principal_balance THEN 'Completa' WHEN x.assigned>0 THEN 'Insuficiente' ELSE 'Sin cobertura' END AS coverage_status,
        x.assets,x.pending,x.expired,x.renewal,x.restricted
      FROM calculated p JOIN per_loan x ON x.loan_id=p.id
      JOIN clients c ON (c.tenant_id,c.id)=($1,p.client_id)
      WHERE p.principal_balance>0 AND ($5::uuid IS NULL OR p.servicing_branch_id=$5)
        AND ($6::uuid IS NULL OR p.product_id=$6) AND ($7::uuid IS NULL OR p.assigned_to=$7)
        AND ($8::uuid IS NULL OR p.id=$8) AND ($9::uuid IS NULL OR p.client_id=$9)
        AND ($10::text='' OR strpos(lower(p.loan_number),lower($10))>0)
        AND ($11::boolean OR (NOT c.is_archived AND NOT c.is_anonymized)) AND NOT c.is_anonymized
        AND NOT EXISTS (SELECT 1 FROM loan_charge_offs f WHERE f.tenant_id=$1 AND f.loan_id=p.id AND f.status='APPLIED')
    )`;
  const args = [scope.tenantId, scope.date, false, scope.userId, scope.branchId || null, scope.productId || null,
    scope.ownerId || null, scope.loanId || null, scope.clientId || null, scope.search || '', scope.readArchivedClients ?? false];
  const result = await db.query(`${source} SELECT
    (SELECT count(*)::int FROM rows) AS total,
    coalesce((SELECT jsonb_agg(to_jsonb(metric) ORDER BY currency) FROM (
      SELECT currency,sum(principal)::text AS principal,sum(covered)::text AS covered,sum(uncovered)::text AS uncovered,
        round(100*sum(covered)/sum(principal),2)::text AS share FROM rows GROUP BY currency
    ) metric),'[]'::jsonb) AS totals,
    coalesce((SELECT jsonb_agg(to_jsonb(item) ORDER BY currency,"loanNumber","loanId") FROM (
      SELECT "loanId","loanNumber",currency,principal::text,assigned::text,covered::text,uncovered::text,share::text,
        coverage_status AS "coverageStatus",assets,pending,expired,renewal,restricted
      FROM rows ORDER BY currency,"loanNumber","loanId" LIMIT $12 OFFSET $13
    ) item),'[]'::jsonb) AS rows`, [...args, limit, (page-1)*limit]);
  const data = result.rows[0] as {
    total: number; rows: Record<string, unknown>[];
    totals: { currency: string; principal: string; covered: string; uncovered: string; share: string }[];
  };
  return { ...data, summary: data.totals.flatMap(item => [
    { label: 'Principal de créditos con garantía', value: item.principal, type: 'money' as const, currency: item.currency },
    { label: 'Cobertura efectiva', value: item.covered, type: 'money' as const, currency: item.currency },
    { label: 'Principal sin cubrir', value: item.uncovered, type: 'money' as const, currency: item.currency },
    { label: `Cobertura ${item.currency}`, value: `${item.share} %`, type: 'text' as const }
  ]) };
}
