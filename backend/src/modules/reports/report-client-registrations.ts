import type { PoolClient } from 'pg';
import type { BranchContext } from '../../shared/types.js';
import type { DetailedReportFilters } from './reports.schemas.js';

export async function readClientRegistrations(client: PoolClient, tenantId: string, branch: BranchContext,
  filter: DetailedReportFilters, page: number, limit: number) {
  if (filter.to > filter.operationalDate) {
    throw { status: 422, code: 'REPORT_RANGE_INVALID', message: 'El corte final no puede ser posterior al día operativo.' };
  }
  const source = `WITH visible AS (
    SELECT c.id,c.tenant_id,c.origin_branch_id,c.servicing_branch_id,
      (c.created_at AT TIME ZONE o.timezone)::date AS registration_date
    FROM clients c JOIN financial_organizations_177 o ON o.id=c.tenant_id
    WHERE c.tenant_id=$1 AND c.created_at<(($3::date+1)::timestamp AT TIME ZONE o.timezone)
      AND NOT c.is_anonymized AND ($7::boolean OR NOT c.is_archived)
      AND ($8::uuid[] IS NULL OR c.servicing_branch_id=ANY($8))
      AND (NOT $5::boolean OR c.assigned_to=$6::uuid OR EXISTS (
        SELECT 1 FROM loans l WHERE l.tenant_id=c.tenant_id AND l.client_id=c.id AND l.assigned_to=$6::uuid))
  ), positions AS (
    SELECT c.*,
      coalesce(first_move.previous_branch_id,CASE WHEN c.origin_branch_id=c.servicing_branch_id THEN c.origin_branch_id END) AS registered_at_branch,
      coalesce(opening.new_branch_id,first_move.previous_branch_id,CASE WHEN c.origin_branch_id=c.servicing_branch_id THEN c.origin_branch_id END) AS opening_branch,
      coalesce(closing.new_branch_id,first_move.previous_branch_id,CASE WHEN c.origin_branch_id=c.servicing_branch_id THEN c.origin_branch_id END) AS closing_branch
    FROM visible c
    LEFT JOIN LATERAL (
      SELECT t.previous_branch_id FROM client_branch_transfers t
      WHERE (t.tenant_id,t.client_id)=(c.tenant_id,c.id)
      ORDER BY t.effective_date,t.created_at,t.id LIMIT 1
    ) first_move ON true
    LEFT JOIN LATERAL (
      SELECT t.new_branch_id FROM client_branch_transfers t
      WHERE (t.tenant_id,t.client_id)=(c.tenant_id,c.id) AND t.effective_date<$2::date
      ORDER BY t.effective_date DESC,t.created_at DESC,t.id DESC LIMIT 1
    ) opening ON true
    LEFT JOIN LATERAL (
      SELECT t.new_branch_id FROM client_branch_transfers t
      WHERE (t.tenant_id,t.client_id)=(c.tenant_id,c.id) AND t.effective_date<=$3::date
      ORDER BY t.effective_date DESC,t.created_at DESC,t.id DESC LIMIT 1
    ) closing ON true
  ), counts AS (
    SELECT f.branch_id,count(*) FILTER (WHERE f.kind='OPENING')::int AS opening,
      count(*) FILTER (WHERE f.kind='REGISTRATION')::int AS added,
      count(*) FILTER (WHERE f.kind='CLOSING')::int AS closing
    FROM positions c CROSS JOIN LATERAL (VALUES
      (CASE WHEN c.registration_date<$2::date THEN c.opening_branch END,'OPENING'),
      (CASE WHEN c.registration_date>=$2::date THEN c.registered_at_branch END,'REGISTRATION'),
      (c.closing_branch,'CLOSING')
    ) f(branch_id,kind)
    WHERE f.branch_id IS NOT NULL GROUP BY f.branch_id
  ), registrations AS (
    SELECT b.id,b.name AS branch,coalesce(c.opening,0) AS opening,coalesce(c.added,0) AS added,coalesce(c.closing,0) AS closing
    FROM branches b LEFT JOIN counts c ON c.branch_id=b.id
    WHERE b.tenant_id=$1 AND ($4::uuid IS NULL OR b.id=$4) AND ($8::uuid[] IS NULL OR b.id=ANY($8))
  ), gaps AS (
    SELECT count(*)::int AS amount FROM positions c
    WHERE c.closing_branch IS NULL AND ($4::uuid IS NULL OR c.servicing_branch_id=$4)
  )`;
  const args = [tenantId, filter.from, filter.to, filter.branchId || null, filter.assignedOnly,
    filter.currentUserId, filter.readArchivedClients ?? false, branch.canViewAll ? null : branch.allowedBranchIds];
  const { rows } = await client.query(`${source} SELECT branch,opening,added AS registrations,closing,
    CASE WHEN opening>0 THEN round((closing-opening)::numeric*100/opening,2) END AS growth,count(*) OVER()::int AS "__total",
    sum(opening) OVER()::int AS "__opening",sum(added) OVER()::int AS "__added",sum(closing) OVER()::int AS "__closing",
    (SELECT amount FROM gaps) AS "__uncovered"
    FROM registrations ORDER BY branch,id LIMIT $9 OFFSET $10`, [...args, limit, (page - 1)*limit]);
  const totals = rows[0] ?? (page > 1 ? (await client.query(`${source} SELECT count(*)::int AS "__total",
    sum(opening)::int AS "__opening",sum(added)::int AS "__added",sum(closing)::int AS "__closing",
    (SELECT amount FROM gaps) AS "__uncovered"
    FROM registrations`, args)).rows[0] : undefined);
  return {
    rows: rows.map(({ __total: _total, __opening: _opening, __added: _added, __closing: _closing, __uncovered: _uncovered, ...row }) => row),
    total: totals?.__total ?? 0,
    summary: [
      { label: 'Ámbito histórico', type: 'text' as const, value: 'Sucursal reconstruida con origen y traslados registrados. Solo incluye clientes visibles hoy.' },
      { label: 'Registrados antes del período', type: 'integer' as const, value: totals?.__opening ?? 0 },
      { label: 'Altas en el período', type: 'integer' as const, value: totals?.__added ?? 0 },
      { label: 'Registrados al cierre', type: 'integer' as const, value: totals?.__closing ?? 0 },
      { label: 'Visible hoy sin sucursal histórica acreditada', type: 'integer' as const, value: totals?.__uncovered ?? 0 }
    ]
  };
}
