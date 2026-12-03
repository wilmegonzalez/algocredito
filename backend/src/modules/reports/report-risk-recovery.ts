import type { PoolClient } from 'pg';
import type { DetailedReportFilters } from './reports.schemas.js';
import { reportRiskAvailable } from './report-risk-evidence.js';

export function recoveryActive(evidence: string, asOf: string, knownAt?: string) {
  return `${evidence}.kind='RECOVERY' AND ${evidence}.status='APPROVED' AND ${evidence}.effective_on<=${asOf}
    ${knownAt ? `AND ${evidence}.decided_at<=${knownAt}` : ''}
    AND NOT EXISTS (SELECT 1 FROM report_risk_evidence_229 x
      WHERE (x.tenant_id,x.reverses_id)=(${evidence}.tenant_id,${evidence}.id)
        AND x.kind='REVERSAL' AND x.status='APPROVED' AND x.effective_on<=${asOf}
        ${knownAt ? `AND x.decided_at<=${knownAt}` : ''})`;
}

// Aggregate per receipt first. Joining raw allocation links would duplicate the original payment.
export function receiptRecovery(verified: boolean) {
  return verified ? `LEFT JOIN LATERAL (
    SELECT sum(e.amount) AS amount FROM report_risk_evidence_229 e
    JOIN installments origin_due ON (origin_due.tenant_id,origin_due.id)=(e.tenant_id,e.origin_installment_id)
    JOIN loans origin ON (origin.tenant_id,origin.id)=(origin_due.tenant_id,origin_due.loan_id)
    JOIN organizations org ON org.id=e.tenant_id
    JOIN clients c ON (c.tenant_id,c.id)=(origin.tenant_id,origin.client_id)
    WHERE NOT c.is_anonymized AND NOT c.is_archived AND (e.tenant_id,e.payment_id)=(p.tenant_id,p.id) AND ${recoveryActive('e','(clock_timestamp() AT TIME ZONE org.timezone)::date')}
      AND ($4::uuid IS NULL OR origin.servicing_branch_id=$4)
      AND (NOT $7::boolean OR origin.assigned_to=$8)
  ) cross_loan ON p.status='CONFIRMED'` : '';
}

export async function readCrossLoanRecovery(
  db: PoolClient, tenantId: string, filter: DetailedReportFilters, page: number, limit: number
) {
  if (!await reportRiskAvailable(db)) return { rows: [], total: 0, summary: [
    { label:'Fuente',type:'text' as const,value:'Imputaciones documentadas disponibles desde el esquema 229.' }
  ] };
  const source = `WITH report_rows AS (
    SELECT e.id,e.currency,p.operational_date::text AS "receiptDate",p.receipt_number AS receipt,
      d.loan_number AS "payingLoan",o.loan_number AS "originLoan",i.installment_number AS installment,
      CASE e.details->>'relation' WHEN 'WORKOUT' THEN 'Refinanciación o reestructuración aplicada'
        WHEN 'CHARGE_OFF' THEN 'Castigo aplicado' ELSE 'Sustitución documentada' END AS relation,
      e.effective_on::text AS "effectiveOn",e.amount,
      CASE WHEN p.status='CONFIRMED' AND x.id IS NULL THEN e.amount ELSE 0 END AS attributed,
      CASE WHEN x.id IS NOT NULL THEN 'Imputación revertida' WHEN p.status<>'CONFIRMED' THEN 'Recibo anulado'
        ELSE 'Imputación vigente' END AS status,
      x.effective_on::text AS "reversedOn"
    FROM report_risk_evidence_229 e
    JOIN payments p ON (p.tenant_id,p.id)=(e.tenant_id,e.payment_id)
    JOIN loans d ON (d.tenant_id,d.id)=(p.tenant_id,p.loan_id)
    JOIN installments i ON (i.tenant_id,i.id)=(e.tenant_id,e.origin_installment_id)
    JOIN loans o ON (o.tenant_id,o.id)=(i.tenant_id,i.loan_id)
    JOIN clients c ON (c.tenant_id,c.id)=(o.tenant_id,o.client_id)
    LEFT JOIN report_risk_evidence_229 x ON (x.tenant_id,x.reverses_id)=(e.tenant_id,e.id)
      AND x.kind='REVERSAL' AND x.status='APPROVED'
    WHERE e.tenant_id=$1 AND e.kind='RECOVERY' AND e.status='APPROVED'
      AND (p.operational_date BETWEEN $2::date AND $3::date OR x.effective_on BETWEEN $2::date AND $3::date)
      AND ($4::uuid IS NULL OR $4=p.collection_branch_id AND $4=d.servicing_branch_id AND $4=o.servicing_branch_id)
      AND ($5::uuid IS NULL OR o.product_id=$5) AND ($6::uuid IS NULL OR p.responsible_user_id=$6)
      AND (NOT $7::boolean OR (d.assigned_to=$8 AND o.assigned_to=$8))
      AND NOT c.is_anonymized AND ($9::boolean OR NOT c.is_archived)
      AND ($10='' OR o.loan_number ILIKE '%'||$10||'%' OR d.loan_number ILIKE '%'||$10||'%' OR p.receipt_number ILIKE '%'||$10||'%')
  )`;
  const args = [tenantId,filter.from,filter.to,filter.branchId || null,filter.productId || null,filter.userId || null,
    filter.assignedOnly,filter.currentUserId,filter.readArchivedClients ?? false,filter.search];
  const { rows } = await db.query(`${source} SELECT * FROM report_rows ORDER BY "receiptDate" DESC,id LIMIT $11 OFFSET $12`,
    [...args,limit,(page-1)*limit]);
  const { rows: totals } = await db.query(`${source} SELECT currency,count(*)::int AS count,sum(amount)::text AS approved,
    sum(attributed)::text AS attributed FROM report_rows GROUP BY currency ORDER BY currency`,args);
  return { rows,total:totals.reduce((sum,row)=>sum+row.count,0),summary:totals.flatMap(row=>[
    { label:'Capital asignado documentado',type:'money' as const,value:row.approved,currency:row.currency },
    { label:'Capital vigente imputado entre préstamos',type:'money' as const,value:row.attributed,currency:row.currency }
  ]) };
}
