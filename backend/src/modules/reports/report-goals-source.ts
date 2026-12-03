import { goalScopePredicate } from '../collection-goals/collection-goals.repository.js';
import { reportRiskAvailable } from './report-risk-evidence.js';
import { receiptRecovery, recoveryActive } from './report-risk-recovery.js';
import type { PoolClient } from 'pg';
import { collectionGoalPercentage } from '../collection-goals/collection-goals.service.js';
import type { DetailedReportFilters } from './reports.schemas.js';

const scopeLabels: Record<string, string> = {
  ORGANIZATION: 'Institucional', BRANCH: 'Sucursal', TEAM: 'Equipo', COLLECTOR: 'Gestor',
  USER: 'Usuario', SEGMENT: 'Segmento', PRODUCT: 'Producto', GEOGRAPHY: 'Geografía'
};

const metricLabels: Record<string, string> = {
  TOTAL_COLLECTED: 'Total cobrado', PRINCIPAL_RECOVERED: 'Capital recuperado', INTEREST_COLLECTED: 'Intereses cobrados',
  LATE_FEE_RECOVERED: 'Mora recuperada', PAYMENT_COUNT: 'Cantidad de pagos', LOANS_REGULARIZED: 'Préstamos regularizados',
  CLIENTS_CONTACTED: 'Clientes contactados', PROMISES_KEPT: 'Promesas cumplidas',
  OVERDUE_PORTFOLIO_RECOVERED: 'Cartera vencida recuperada', AGING_BALANCE_REDUCTION: 'Reducción del saldo vencido'
};

export async function readCollectionGoalReport(
  client: PoolClient, tenantId: string, filter: DetailedReportFilters, page: number, limit: number, canReadRecovery = false
) {
  const verified = canReadRecovery && await reportRiskAvailable(client);
  const source = `FROM collection_goal_progress_snapshots s
    JOIN collection_goals g ON g.tenant_id=s.tenant_id AND g.id=s.goal_id
    WHERE s.tenant_id=$1 AND s.snapshot_date BETWEEN $2::date AND $3::date
      AND ($4::uuid IS NULL OR g.product_id=$4)
      AND ($5::uuid IS NULL OR g.scope_user_id=$5)
      AND ($6='' OR g.name ILIKE '%'||$6||'%')`;
  const args = [tenantId, filter.from, filter.to, filter.productId || null, filter.userId || null, filter.search];
  const result = await client.query(`SELECT g.name,s.snapshot_date::text AS date,g.metric_type AS metric,
      g.currency,s.target_value AS target,s.actual_value AS actual,s.is_final AS final,
      g.scope_type AS "scopeType",
      (SELECT u.name FROM users u WHERE u.id=g.scope_user_id) AS "scopeUser",
      (SELECT string_agg(b.name, ', ' ORDER BY b.name,b.id)
       FROM collection_goal_branch_scopes scope
       JOIN branches b ON (b.tenant_id,b.id)=(scope.tenant_id,scope.branch_id)
       WHERE (scope.tenant_id,scope.goal_id)=(g.tenant_id,g.id)) AS "scopeBranches",
      to_char(s.calculated_at AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS') || ' UTC' AS "measuredAt",
      (SELECT sum(b.baseline_overdue_amount) FROM collection_goal_portfolio_snapshots b
       WHERE b.tenant_id=g.tenant_id AND b.goal_id=g.id AND b.currency=g.currency) AS "baselineOverdue",
      ${verified ? `CASE WHEN g.metric_type IN ('TOTAL_COLLECTED','PRINCIPAL_RECOVERED','OVERDUE_PORTFOLIO_RECOVERED') THEN (
        SELECT coalesce(sum(e.amount),0) FROM report_risk_evidence_229 e
        JOIN payments p ON (p.tenant_id,p.id)=(e.tenant_id,e.payment_id)
        JOIN loans d ON (d.tenant_id,d.id)=(p.tenant_id,p.loan_id)
        JOIN installments i ON (i.tenant_id,i.id)=(e.tenant_id,e.origin_installment_id)
        JOIN loans o ON (o.tenant_id,o.id)=(i.tenant_id,i.loan_id)
        JOIN clients c ON (c.tenant_id,c.id)=(o.tenant_id,o.client_id)
        LEFT JOIN LATERAL (
          SELECT a.responsible_user_id,a.target_id FROM loan_portfolio_assignments a
          WHERE (a.tenant_id,a.loan_id)=(p.tenant_id,p.loan_id) AND a.status<>'CANCELED'
            AND a.starts_on<=p.operational_date AND (a.ends_on IS NULL OR a.ends_on>=p.operational_date)
          ORDER BY a.assigned_at DESC,a.id DESC LIMIT 1
        ) ownership ON true
        CROSS JOIN LATERAL (
          SELECT p.operational_date,p.collection_branch_id,o.id AS loan_id,o.product_id,
            coalesce(p.responsible_user_id,ownership.responsible_user_id,
              CASE WHEN p.collector_is_recorder THEN p.recorded_by END) AS attributed_user_id,
            ownership.target_id AS historical_target_id,c.province,c.municipality,c.sector
        ) analytical
        WHERE e.tenant_id=g.tenant_id AND e.currency=g.currency AND NOT c.is_anonymized AND NOT c.is_archived
          AND ${recoveryActive('e','s.snapshot_date','s.calculated_at')}
          AND p.created_at<=s.calculated_at AND (p.status='CONFIRMED' OR p.voided_at>s.calculated_at)
          AND p.operational_date BETWEEN g.starts_on AND least(g.ends_on,s.snapshot_date)
          AND (g.product_id IS NULL OR o.product_id=g.product_id)
          AND (${goalScopePredicate('analytical','g')})
          AND (g.metric_type<>'OVERDUE_PORTFOLIO_RECOVERED' OR EXISTS (
            SELECT 1 FROM collection_goal_portfolio_snapshots b WHERE (b.tenant_id,b.goal_id,b.loan_id)=(g.tenant_id,g.id,o.id)
              AND b.currency=g.currency AND b.baseline_overdue_amount>0 AND i.due_date<g.starts_on))
          AND (NOT EXISTS (SELECT 1 FROM collection_goal_branch_scopes b WHERE (b.tenant_id,b.goal_id)=(g.tenant_id,g.id))
            OR EXISTS (SELECT 1 FROM collection_goal_branch_scopes b WHERE (b.tenant_id,b.goal_id)=(g.tenant_id,g.id)
              AND b.branch_id=p.collection_branch_id AND b.branch_id=d.servicing_branch_id AND b.branch_id=o.servicing_branch_id))
      ) END` : 'NULL::numeric'} AS "crossLoanRecovery",
      count(*) OVER()::int AS "__total" 
    ${source} ORDER BY s.snapshot_date DESC,g.id,s.id LIMIT $7 OFFSET $8`, [...args, limit, (page - 1)*limit]);
  const total = result.rows[0]?.__total ?? (page > 1
    ? (await client.query(`SELECT count(*)::int AS total ${source}`, args)).rows[0]?.total ?? 0 : 0);
  const rows = result.rows.map(({ __total: _total, metric, final, scopeType, ...row }) => ({
    ...row, scopeType: scopeLabels[scopeType] ?? scopeType, metric: metricLabels[metric] ?? metric, status: final ? 'Cierre de meta' : 'Avance guardado',
    percentage: Number(row.target) > 0 ? collectionGoalPercentage(Number(row.actual), Number(row.target)) : null
  }));
  return { rows, total, summary: [] };
}

export async function readRecordedCollectionAttribution(
  client: PoolClient, tenantId: string, filter: DetailedReportFilters, page: number, limit: number, canReadRecovery = false
) {
  const verified = canReadRecovery && await reportRiskAvailable(client);
  const source = `WITH report_rows AS (
    SELECT p.responsible_user_id,p.currency,
      coalesce(u.name,'Sin atribución registrada') AS collector,
      count(*) FILTER (WHERE p.status='CONFIRMED')::int AS payments,
      coalesce(sum(p.amount) FILTER (WHERE p.status='CONFIRMED' AND p.classification='INSTALLMENT_REGULAR'),0) AS regular,
      coalesce(sum(p.amount) FILTER (WHERE p.status='CONFIRMED' AND p.classification IN ('PRINCIPAL_PREPAYMENT','PAYOFF')),0) AS advance,
      coalesce(sum(p.amount) FILTER (WHERE p.status='CONFIRMED'
        AND p.classification NOT IN ('INSTALLMENT_REGULAR','PRINCIPAL_PREPAYMENT','PAYOFF')),0) AS other,
      coalesce(sum(p.amount) FILTER (WHERE p.status='VOIDED'),0) AS voided,
      coalesce(sum(p.amount) FILTER (WHERE p.status='CONFIRMED'),0) AS "currentConfirmed",
      ${verified ? 'coalesce(sum(cross_loan.amount),0)' : 'NULL::numeric'} AS "crossLoanRecovery"
    FROM payments p JOIN loans l ON l.tenant_id=p.tenant_id AND l.id=p.loan_id
    LEFT JOIN users u ON u.id=p.responsible_user_id
    ${receiptRecovery(verified)}
    WHERE p.tenant_id=$1 AND p.status IN ('CONFIRMED','VOIDED') AND p.operational_date BETWEEN $2::date AND $3::date
      AND ($4::uuid IS NULL OR (p.collection_branch_id=$4 AND l.servicing_branch_id=$4))
      AND ($5::uuid IS NULL OR l.product_id=$5)
      AND ($6::uuid IS NULL OR p.responsible_user_id=$6)
      AND (NOT $7 OR l.assigned_to=$8)
    GROUP BY p.responsible_user_id,p.currency,u.name
  )`;
  const args = [tenantId, filter.from, filter.to, filter.branchId || null, filter.productId || null,
    filter.userId || null, filter.assignedOnly, filter.currentUserId];
  const result = await client.query(`${source} SELECT collector,currency,payments,regular,advance,other,voided,"currentConfirmed","crossLoanRecovery",
    count(*) OVER()::int AS "__total" FROM report_rows ORDER BY currency,collector,responsible_user_id LIMIT $9 OFFSET $10`,
  [...args, limit, (page-1)*limit]);
  const total = result.rows[0]?.__total ?? (page>1
    ? (await client.query(`${source} SELECT count(*)::int AS total FROM report_rows`, args)).rows[0]?.total ?? 0 : 0);
  return { rows: result.rows.map(({ __total: _total, ...row }) => row), total, summary: [] };
}

/** The actor recorded on an action is independent of the user on a receipt. */
export async function readCollectionActionActivity(
  client: PoolClient, tenantId: string, filter: DetailedReportFilters, page: number, limit: number
) {
  const source = `WITH activity AS (
    SELECT date_trunc('month',a.operational_date::timestamp)::date AS period,
      a.recorded_by,a.servicing_branch_id,a.action_type,coalesce(u.name,'Usuario registrado') AS collector,
      b.name AS branch,count(*)::int AS actions,count(DISTINCT a.loan_id)::int AS loans
    FROM collection_actions a
    JOIN loans l ON (l.tenant_id,l.id,l.client_id)=(a.tenant_id,a.loan_id,a.client_id)
    JOIN clients c ON (c.tenant_id,c.id)=(a.tenant_id,a.client_id)
    LEFT JOIN branches b ON (b.tenant_id,b.id)=(a.tenant_id,a.servicing_branch_id)
    LEFT JOIN users u ON u.id=a.recorded_by
    WHERE a.tenant_id=$1 AND a.operational_date BETWEEN $2::date AND $3::date
      AND ($4::uuid IS NULL OR (a.servicing_branch_id=$4 AND l.servicing_branch_id=$4))
      AND ($5::uuid IS NULL OR l.product_id=$5)
      AND ($6::uuid IS NULL OR a.recorded_by=$6)
      AND (NOT $7::boolean OR l.assigned_to=$8)
      AND NOT c.is_anonymized AND ($9::boolean OR NOT c.is_archived)
    GROUP BY period,a.recorded_by,a.servicing_branch_id,a.action_type,u.name,b.name
  )`;
  const args = [tenantId, filter.from, filter.to, filter.branchId || null, filter.productId || null,
    filter.userId || null, filter.assignedOnly, filter.currentUserId, filter.readArchivedClients ?? false];
  const result = await client.query(`${source}
    SELECT period::text,collector,branch,action_type AS "actionType",actions,loans,count(*) OVER()::int AS "__total"
    FROM activity ORDER BY activity.period DESC,collector,branch,action_type,recorded_by,servicing_branch_id LIMIT $10 OFFSET $11`,
  [...args, limit, (page - 1) * limit]);
  const total = result.rows[0]?.__total ?? (page > 1
    ? (await client.query(`${source} SELECT count(*)::int AS total FROM activity`, args)).rows[0]?.total ?? 0 : 0);
  const labels: Record<string, string> = { CALL: 'Llamada', VISIT: 'Visita', COMMENT: 'Comentario', MESSAGE: 'Mensaje', OTHER: 'Otra' };
  const rows = result.rows.map(({ __total: _total, actionType, ...row }) => ({
    ...row, actionType: labels[actionType] ?? actionType
  }));
  return { rows, total, summary: [] };
}

export async function readCollectionActionRecovery(
  client: PoolClient, tenantId: string, filter: DetailedReportFilters, page: number, limit: number, canReadRecovery = false
) {
  const { rows: [contract] } = await client.query<{ available: boolean }>(
    "SELECT to_regclass('public.report_collection_action_receipts') IS NOT NULL AS available");
  if (!contract?.available) return { rows: [], total: 0, summary: [
    { label: 'Fuente de vínculos', type: 'text' as const, value: 'Disponible desde el esquema 228' }
  ] };
  const verified = canReadRecovery && await reportRiskAvailable(client);
  const source = `WITH attributed AS (
    SELECT date_trunc('month',p.operational_date::timestamp)::date AS period,
      b.name AS branch,a.recorded_by,coalesce(u.name,'Usuario registrado') AS collector,p.currency,
      count(DISTINCT a.id)::int AS actions,
      count(*) FILTER (WHERE p.status='CONFIRMED')::int AS receipts,
      coalesce(sum(p.amount) FILTER (WHERE p.status='CONFIRMED'),0) AS confirmed,
      coalesce(sum(p.amount) FILTER (WHERE p.status='VOIDED'),0) AS voided,
      ${verified ? 'coalesce(sum(cross_loan.amount),0)' : 'NULL::numeric'} AS "crossLoanRecovery"
    FROM report_collection_action_receipts r
    JOIN payments p ON (p.tenant_id,p.id)=(r.tenant_id,r.payment_id)
    JOIN collection_actions a ON (a.tenant_id,a.id)=(r.tenant_id,r.action_id)
    JOIN loans l ON (l.tenant_id,l.id)=(p.tenant_id,p.loan_id)
    JOIN branches b ON (b.tenant_id,b.id)=(r.tenant_id,r.branch_id)
    LEFT JOIN users u ON u.id=a.recorded_by
    ${receiptRecovery(verified)}
    WHERE r.tenant_id=$1 AND p.operational_date BETWEEN $2::date AND $3::date
      AND ($4::uuid IS NULL OR (r.branch_id=$4 AND l.servicing_branch_id=$4))
      AND ($5::uuid IS NULL OR l.product_id=$5)
      AND ($6::uuid IS NULL OR a.recorded_by=$6)
      AND (NOT $7::boolean OR l.assigned_to=$8)
    GROUP BY period,r.branch_id,b.name,a.recorded_by,u.name,p.currency
  )`;
  const args = [tenantId, filter.from, filter.to, filter.branchId || null, filter.productId || null,
    filter.userId || null, filter.assignedOnly, filter.currentUserId];
  const { rows } = await client.query(`${source} SELECT period::text,branch,collector,currency,actions,receipts,confirmed,voided,"crossLoanRecovery",
    count(*) OVER()::int AS "__total" FROM attributed ORDER BY attributed.period DESC,branch,recorded_by,currency
    LIMIT $9 OFFSET $10`, [...args, limit, (page - 1)*limit]);
  const total = rows[0]?.__total ?? (page > 1
    ? (await client.query(`${source} SELECT count(*)::int AS total FROM attributed`, args)).rows[0]?.total ?? 0 : 0);
  return { rows: rows.map(({ __total: _total, ...row }) => row), total, summary: [
    { label: 'Base de atribución', type: 'text' as const, value: 'Vínculos explícitos al registrar el recibo. Los anulados siguen visibles por mes original.' }
  ] };
}
