import type { PoolClient } from 'pg';
import type { DetailedReportFilters } from './reports.schemas.js';
import { collectionCohortsAvailable } from './report-collection-cohorts.js';

/** Evidence for a selected period. Monetary components retain their own basis and direction. */
export async function readCollectionReconciliation(client: PoolClient, tenantId: string, filter: DetailedReportFilters,
  page: number, limit: number) {
  if (!await collectionCohortsAvailable(client)) return {
    rows: [], total: 0, summary: [{ label: 'Fuente de cortes', value: 'Requiere el esquema 220', type: 'text' as const }]
  };
  const args = [tenantId,filter.from,filter.to,filter.branchId || null,filter.productId || null,filter.assignedOnly,filter.currentUserId];
  const source = `WITH boundaries AS (
    SELECT opening.observed_at AS opened_at, closing.observed_at AS closed_at, method.version
    FROM report_collection_boundaries opening
    JOIN report_collection_boundaries closing ON closing.tenant_id=opening.tenant_id AND closing.boundary_date=$3::date+1
    JOIN LATERAL (
      SELECT version FROM report_collection_methods WHERE tenant_id=$1 AND status='APPROVED'
        AND effective_on<=opening.boundary_date AND decided_at<=opening.observed_at ORDER BY effective_on DESC LIMIT 1
    ) method ON true
    WHERE opening.tenant_id=$1 AND opening.boundary_date=$2::date
      AND (($3::date+1)=($2::date+interval '1 month')::date
        OR ($2::date=date_trunc('quarter',$2::date::timestamp)::date AND ($3::date+1)=($2::date+interval '3 months')::date)
        OR ($2::date=date_trunc('year',$2::date::timestamp)::date AND ($3::date+1)=($2::date+interval '1 year')::date))
  ), movements AS (
    SELECT d.id AS fact_id,d.id AS component_id,d.loan_id,d.branch_id,d.operational_date AS effective_on,
      d.operational_date AS original_on,d.disbursed_at AS recorded_at,d.currency,d.amount,
      'Desembolso externo' AS kind,'Importe desembolsado' AS component,
      'Original' AS direction,d.status::text AS source_status
    FROM loan_disbursements d WHERE d.tenant_id=$1 AND d.origin='REAL_DISBURSEMENT'
      AND d.operational_date BETWEEN $2::date AND $3::date
    UNION ALL
    SELECT e.id,c.id,c.loan_id,c.branch_id,j.operational_date,original.operational_date,j.posted_at,j.currency,c.amount,
      CASE WHEN origin.source_type='payment' AND e.id<>origin.id THEN 'Reverso de pago'
           WHEN origin.source_type='payment' AND c.component='RECOVERY' THEN 'Recuperación de castigo'
           WHEN origin.source_type='payment' THEN 'Capital contabilizado'
           WHEN w.workout_type='REFINANCING' THEN 'Refinanciamiento'
           WHEN w.workout_type='RESTRUCTURING' THEN 'Reestructuración'
           ELSE 'Castigo' END,
      c.component,
      CASE WHEN e.id=origin.id THEN c.direction WHEN c.direction='DEBIT' THEN 'CREDIT' ELSE 'DEBIT' END,
      j.status::text
    FROM accounting_events e
    JOIN accounting_journal_entries j ON (j.tenant_id,j.id)=(e.tenant_id,e.journal_entry_id)
    JOIN accounting_events origin ON (origin.tenant_id,origin.id)=(e.tenant_id,coalesce(e.reversal_of_event_id,e.id))
    JOIN accounting_journal_entries original ON (original.tenant_id,original.id)=(origin.tenant_id,origin.journal_entry_id)
    JOIN accounting_event_components c ON (c.tenant_id,c.event_id)=(origin.tenant_id,origin.id)
    LEFT JOIN loan_workouts w ON origin.source_type='loan_workout' AND (w.tenant_id,w.id)=(origin.tenant_id,origin.source_id)
    WHERE e.tenant_id=$1 AND j.entry_kind='POSTING'
      AND j.status IN ('POSTED','REVERSED')
      AND (j.operational_date BETWEEN $2::date AND $3::date
        OR (e.id<>origin.id AND original.operational_date BETWEEN $2::date AND $3::date))
      AND ((origin.source_type='payment' AND c.component IN ('PRINCIPAL','RECOVERY'))
        OR (w.status='APPLIED' AND c.component IN ('PRINCIPAL_INCREASE','PRINCIPAL_DECREASE','WRITEDOWN','CAPITALIZATION',
          'WORKOUT_INTEREST_CAPITALIZED','WORKOUT_FEE_CAPITALIZED','CAPITALIZATION_TRANSFERRED'))
        OR (origin.source_type='loan_charge_off' AND c.component='CHARGE_OFF_PRINCIPAL'))
  ), report_rows AS (
    SELECT m.fact_id,m.component_id,l.id AS "loanId",l.loan_number AS "loanNumber",
      m.effective_on::text AS "effectiveOn",m.original_on::text AS "originalOn",m.kind,
      to_char(m.recorded_at AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS')||' UTC' AS "recordedAt",
      CASE WHEN b.version IS NULL THEN 'Sin corte comprobado'
           WHEN m.recorded_at>b.closed_at THEN 'Después del cierre'
           WHEN m.recorded_at<b.opened_at THEN 'Antes de la apertura'
           ELSE 'Durante la observación' END AS timing,
      CASE WHEN m.kind='Reverso de pago' AND m.original_on<$2::date THEN 'Recibo de período anterior'
           WHEN m.kind='Reverso de pago' AND m.effective_on>$3::date THEN 'Reverso en período posterior'
           ELSE NULL END AS relation,
      b.version AS "methodVersion",m.component,m.direction,m.source_status AS "sourceStatus",m.currency,m.amount
    FROM movements m JOIN loans l ON (l.tenant_id,l.id)=($1,m.loan_id)
    LEFT JOIN boundaries b ON true
    WHERE ($4::uuid IS NULL OR (m.branch_id=$4 AND l.servicing_branch_id=$4))
      AND ($5::uuid IS NULL OR l.product_id=$5)
      AND (NOT $6 OR l.assigned_to=$7)
      AND (current_setting('app.branch_scope_enabled',true) IS DISTINCT FROM 'true'
        OR current_setting('app.branch_all',true)='true'
        OR m.branch_id=ANY(((SELECT string_to_array(nullif(current_setting('app.branch_ids',true),''),',')::uuid[]))::uuid[]))
  )`;
  const { rows } = await client.query(`${source} SELECT *,count(*) OVER()::int AS "__total"
    FROM report_rows ORDER BY "effectiveOn" DESC,fact_id,component_id LIMIT $8 OFFSET $9`,[...args,limit,(page-1)*limit]);
  const total = rows[0]?.__total ?? (page>1
    ? (await client.query(`${source} SELECT count(*)::int AS total FROM report_rows`,args)).rows[0]?.total ?? 0 : 0);
  return { rows: rows.map(({ __total: _total, fact_id, component_id: _component, ...row }) => ({ reference: fact_id, ...row })),
    total, summary: [] };
}
