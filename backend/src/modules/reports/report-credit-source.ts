import type { PoolClient } from 'pg';
import type { DetailedReportFilters } from './reports.schemas.js';

export async function readPaymentAgreementsReport(
  client: PoolClient, tenantId: string, filter: DetailedReportFilters, page: number, limit: number
) {
  const source = `FROM payment_agreements a
    JOIN organizations o ON o.id=a.tenant_id
    JOIN loans l ON l.tenant_id=a.tenant_id AND l.id=a.loan_id
    JOIN clients c ON c.tenant_id=a.tenant_id AND c.id=a.client_id AND c.id=l.client_id
    WHERE a.tenant_id=$1 AND a.created_at >= $2::date::timestamp AT TIME ZONE o.timezone
      AND a.created_at < ($3::date+1)::timestamp AT TIME ZONE o.timezone
      AND ($4::uuid IS NULL OR l.servicing_branch_id=$4)
      AND ($5::uuid IS NULL OR l.product_id=$5)
      AND ($6::uuid IS NULL OR l.assigned_to=$6)
      AND (NOT $7 OR l.assigned_to=$8)
      AND ($9 OR (NOT c.is_archived AND NOT c.is_anonymized))
      AND ($10='' OR a.status=$10)
      AND ($11='' OR l.loan_number ILIKE '%'||$11||'%')`;
  const args = [tenantId, filter.from, filter.to, filter.branchId || null, filter.productId || null,
    filter.userId || null, filter.assignedOnly, filter.currentUserId, filter.readArchivedClients ?? false,
    filter.status, filter.search];
  const result = await client.query(`SELECT a.id, l.id AS "loanId", l.loan_number AS "loanNumber", a.status,
      (a.created_at AT TIME ZONE o.timezone)::date::text AS "createdDate",
      (a.ended_at AT TIME ZONE o.timezone)::date::text AS "endedDate", count(*) OVER()::int AS "__total"
    ${source} ORDER BY a.created_at DESC, a.id LIMIT $12 OFFSET $13`, [...args, limit, (page - 1)*limit]);
  const total = result.rows[0]?.__total ?? (page > 1
    ? (await client.query(`SELECT count(*)::int AS total ${source}`, args)).rows[0]?.total ?? 0 : 0);
  return { rows: result.rows.map(({ __total: _total, ...row }) => row), total,
    summary: [{ label: 'Registros', type: 'integer' as const, value: total }] };
}

export async function readCreditApplicationsReport(
  client: PoolClient, tenantId: string, filter: DetailedReportFilters, page: number, limit: number
) {
  await client.query(`SELECT set_config('app.credit_assessment_actor',$1,true),
    set_config('app.credit_assessment_portfolio',$2,true)`,
  [filter.currentUserId, filter.assignedOnly ? 'assigned' : 'all']);
  const source = `FROM loans l JOIN organizations o ON o.id=l.tenant_id
    JOIN clients c ON c.tenant_id=l.tenant_id AND c.id=l.client_id
    LEFT JOIN loan_credit_assessments a ON a.tenant_id=l.tenant_id AND a.loan_id=l.id
    WHERE l.tenant_id=$1 AND l.created_at >= $2::date::timestamp AT TIME ZONE o.timezone
      AND l.created_at < ($3::date+1)::timestamp AT TIME ZONE o.timezone
      AND ($4::uuid IS NULL OR l.servicing_branch_id=$4)
      AND ($5::uuid IS NULL OR l.product_id=$5)
      AND ($6::uuid IS NULL OR l.assigned_to=$6)
      AND (NOT $7 OR l.assigned_to=$8)
      AND ($9 OR (NOT c.is_archived AND NOT c.is_anonymized))
      AND ($10='' OR l.loan_number ILIKE '%'||$10||'%')`;
  const args = [tenantId, filter.from, filter.to, filter.branchId || null, filter.productId || null,
    filter.userId || null, filter.assignedOnly, filter.currentUserId, filter.readArchivedClients ?? false, filter.search];
  const result = await client.query(`SELECT l.id AS "loanId", l.loan_number AS "loanNumber", l.status,
    l.currency,l.principal,(l.created_at AT TIME ZONE o.timezone)::date::text AS "registeredDate",
    a.version,(a.recorded_at AT TIME ZONE o.timezone)::date::text AS "recordedDate",
    (a.snapshot->'loan'->>'termsRevision')::int AS "termsRevision",count(*) OVER()::int AS "__total"
    ${source} ORDER BY l.created_at DESC,l.id,a.version DESC LIMIT $11 OFFSET $12`, [...args, limit, (page - 1)*limit]);
  const total = result.rows[0]?.__total ?? (page > 1
    ? (await client.query(`SELECT count(*)::int AS total ${source}`, args)).rows[0]?.total ?? 0 : 0);
  return { rows: result.rows.map(({ __total: _total, ...row }) => row), total,
    summary: [{ label: 'Registros', type: 'integer' as const, value: total }] };
}

export async function readCreditGuaranteesReport(
  client: PoolClient, tenantId: string, filter: DetailedReportFilters, page: number, limit: number
) {
  const source = `WITH scoped_loans AS (
    SELECT l.id,l.tenant_id,l.loan_number,o.timezone
    FROM loans l JOIN organizations o ON o.id=l.tenant_id
    JOIN clients c ON c.tenant_id=l.tenant_id AND c.id=l.client_id
    WHERE l.tenant_id=$1 AND ($4::uuid IS NULL OR l.servicing_branch_id=$4)
      AND ($5::uuid IS NULL OR l.product_id=$5)
      AND ($6::uuid IS NULL OR l.assigned_to=$6)
      AND (NOT $7 OR l.assigned_to=$8)
      AND ($9 OR (NOT c.is_archived AND NOT c.is_anonymized))
      AND ($10='' OR l.loan_number ILIKE '%'||$10||'%')
  ), guarantees AS (
    SELECT g.id,l.id AS loan_id,l.loan_number,g.linked_at,l.timezone,
      'Garantes' AS kind,NULL::text AS asset_type,g.validation_status,g.is_active,g.required_by_product
    FROM scoped_loans l JOIN loan_guarantors g ON g.tenant_id=l.tenant_id AND g.loan_id=l.id
    UNION ALL
    SELECT g.id,l.id,l.loan_number,g.linked_at,l.timezone,'Garantías reales',a.asset_type,a.validation_status,
      g.is_active,g.required_by_product
    FROM scoped_loans l JOIN loan_collateral g ON g.tenant_id=l.tenant_id AND g.loan_id=l.id
    JOIN collateral_assets a ON a.tenant_id=g.tenant_id AND a.id=g.collateral_id
  ), report_rows AS (
    SELECT * FROM guarantees WHERE linked_at >= $2::date::timestamp AT TIME ZONE timezone
      AND linked_at < ($3::date+1)::timestamp AT TIME ZONE timezone
  )`;
  const args = [tenantId, filter.from, filter.to, filter.branchId || null, filter.productId || null,
    filter.userId || null, filter.assignedOnly, filter.currentUserId, filter.readArchivedClients ?? false, filter.search];
  const results = await client.query(`${source} SELECT id,loan_id AS "loanId",loan_number AS "loanNumber",kind,
    (linked_at AT TIME ZONE timezone)::date::text AS date,asset_type AS "assetType",validation_status AS validation,
    CASE WHEN is_active THEN 'Vigente' ELSE 'Archivada' END AS status,
    CASE WHEN required_by_product THEN 'Sí' ELSE 'No' END AS required,count(*) OVER()::int AS "__total"
    FROM report_rows ORDER BY linked_at DESC,kind,id LIMIT $11 OFFSET $12`, [...args, limit, (page - 1)*limit]);
  const total = results.rows[0]?.__total ?? (page > 1
    ? (await client.query(`${source} SELECT count(*)::int AS total FROM report_rows`, args)).rows[0]?.total ?? 0 : 0);
  return { rows: results.rows.map(({ __total: _total, ...row }) => row), total,
    summary: [{ label: 'Registros', type: 'integer' as const, value: total }] };
}
