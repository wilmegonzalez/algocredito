import type { PoolClient } from 'pg';
import { currentPortfolioCte } from '../portfolio-aging/portfolio-aging.repository.js';
import type { DetailedReportFilters } from './reports.schemas.js';

export async function readEconomicGroupExposure(
  client: PoolClient, tenantId: string, filters: DetailedReportFilters, page: number, limit: number
) {
  // The approved versions and the portfolio are read in the report's same snapshot.
  // Group membership adds at most one classification per borrower. Relationships
  // and guarantors never participate in the join that produces principal.
  const sql = `${currentPortfolioCte},
    latest_group_version AS (
      SELECT DISTINCT ON (group_id) group_id,name,valid_until,members
        FROM economic_group_versions
        WHERE tenant_id=$1 AND status='APPROVED' AND valid_from<=$2::date
        ORDER BY group_id,valid_from DESC
    ), membership AS (
      SELECT g.group_id,g.name,m."clientId" AS client_id,nullif(btrim(m.sector),'') AS sector
        FROM latest_group_version g
        CROSS JOIN LATERAL jsonb_to_recordset(g.members) m("clientId" uuid,sector text)
        WHERE g.valid_until IS NULL OR g.valid_until>$2::date
    ), capital AS (
      SELECT p.id,p.client_id,p.currency,p.principal_balance,p.client_name,
             p.product_id,p.product_name,p.servicing_branch_id,b.name AS branch_name,m.group_id,m.name AS group_name,m.sector
        FROM calculated p
        JOIN clients c ON (c.tenant_id,c.id)=($1,p.client_id)
        LEFT JOIN membership m ON m.client_id=p.client_id
        LEFT JOIN branches b ON (b.tenant_id,b.id)=($1,p.servicing_branch_id)
        WHERE p.principal_balance>0
          AND ($5::uuid IS NULL OR p.servicing_branch_id=$5)
          AND ($6::uuid IS NULL OR p.product_id=$6)
          AND ($7::uuid IS NULL OR p.assigned_to=$7)
          AND NOT EXISTS (SELECT 1 FROM loan_charge_offs h WHERE h.tenant_id=$1 AND h.loan_id=p.id AND h.status='APPLIED')
          AND c.anonymized_at IS NULL AND (NOT c.is_archived OR $9)
    ), labeled AS (
      SELECT *, CASE $8
        WHEN 'GROUP' THEN coalesce(group_id::text,'')
        WHEN 'BORROWER' THEN client_id::text
        WHEN 'SECTOR' THEN lower(sector)
        WHEN 'PRODUCT' THEN product_id::text
        WHEN 'BRANCH' THEN servicing_branch_id::text
        ELSE currency END AS key,
      CASE $8
        WHEN 'GROUP' THEN coalesce(group_name,'Sin grupo confirmado')
        WHEN 'BORROWER' THEN client_name
        WHEN 'SECTOR' THEN coalesce(initcap(lower(sector)),'Sin sector declarado')
        WHEN 'PRODUCT' THEN coalesce(product_name,'Sin producto registrado')
        WHEN 'BRANCH' THEN coalesce(branch_name,'Sin sucursal registrada')
        ELSE currency END AS label
      FROM capital
    ), aggregated AS (
      SELECT currency,key,max(label) AS label,
             CASE WHEN $8='BORROWER' THEN max(group_name) END AS "groupName",
             CASE WHEN $8='BORROWER' THEN min(client_id::text) END AS "clientId",
             count(*) AS "loanCount",sum(principal_balance) AS "exposedCapital",
             sum(sum(principal_balance)) OVER (PARTITION BY currency) AS "portfolioCapital"
        FROM labeled GROUP BY currency,key
    ), report_rows AS (
      SELECT *,round(100*"exposedCapital"/nullif("portfolioCapital",0),2) AS share
      FROM aggregated
      WHERE ($10='' OR strpos(lower(label),lower($10))>0 OR strpos(lower(coalesce("groupName",'')),lower($10))>0)
    )`;
  const args = [tenantId, filters.operationalDate, filters.assignedOnly, filters.currentUserId,
    filters.branchId || null, filters.productId || null, filters.userId || null, filters.status || 'GROUP',
    filters.readArchivedClients ?? false, filters.search];
  const result = await client.query(
    `${sql} SELECT *,count(*) OVER()::int AS "__total" FROM report_rows
      ORDER BY currency,"exposedCapital" DESC,key NULLS LAST LIMIT $11 OFFSET $12`,
    [...args, limit, (page - 1) * limit]);
  const total = result.rows[0]?.__total ?? (page > 1
    ? (await client.query(`${sql} SELECT count(*)::int AS count FROM report_rows`, args)).rows[0]?.count ?? 0 : 0);
  return { total, rows: result.rows.map(({ __total: _total, key: _key, ...row }) => row), summary: [] };
}
