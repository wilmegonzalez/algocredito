import { randomUUID } from 'node:crypto';
import { withTenant } from '../../src/core/database/database.js';
import { recordCollectionBoundary } from '../../src/modules/reports/report-collection-cohorts.js';

/** Synthetic obligations with one late receipt, one advance and one void. */
export async function seedCollectionCohort(tenantId: string, ownerId: string, reviewerId: string, loanId: string) {
  const dates = await withTenant(tenantId, async client => {
    const { rows: [range] } = await client.query(`SELECT
      (date_trunc('year',current_date)+interval '1 year')::date::text AS start,
      (date_trunc('year',current_date)+interval '1 year 1 month')::date::text AS finish`);
    await client.query("SELECT set_config('app.report_collection_actor',$1,true)", [ownerId]);
    await client.query(`INSERT INTO report_collection_methods(tenant_id,version,effective_on,basis,prepared_by)
      VALUES($1,1,$2,'Metodología institucional exclusivamente sintética',$3)`,[tenantId,range.start,ownerId]);
    await client.query("SELECT set_config('app.report_collection_actor',$1,true)", [reviewerId]);
    await client.query(`UPDATE report_collection_methods SET status='APPROVED',decided_by=$2,
      decision_reason='Decisión sintética independiente' WHERE tenant_id=$1 AND version=1`,[tenantId,reviewerId]);
    await client.query(`UPDATE installments SET due_date=CASE installment_number
      WHEN 1 THEN $3::date-1 ELSE $3::date+10 END WHERE tenant_id=$1 AND loan_id=$2`,[tenantId,loanId,range.start]);
    return range as { start: string; finish: string };
  });
  await withTenant(tenantId, sql => recordCollectionBoundary(sql,tenantId,dates.start,dates.start+'T04:15:00Z'));
  await withTenant(tenantId, async client => {
    for (const receipt of [{ n: 1, amount: 200, offset: 2, voided: false }, { n: 2, amount: 100, offset: 4, voided: false },
      { n: 2, amount: 80, offset: 15, voided: true }, { n: 2, amount: 60, offset: 18, voided: false }]) {
      const id = randomUUID();
      await client.query(`INSERT INTO payments(id,tenant_id,loan_id,receipt_number,currency,amount,payment_date,method,
        payment_type,received_by,status,operational_date,balance_before,balance_after,recorded_by,
        collection_branch_id,collection_branch_source,payment_channel,cash_link_status,synchronized_at,
        voided_at,voided_by,void_reason)
       SELECT $1,$2,$3,$4,'DOP',$5,($6::date+$7::int)::timestamptz,'TRANSFER','INSTALLMENT',$8,
         CASE WHEN $9::boolean THEN 'VOIDED'::payment_status ELSE 'CONFIRMED'::payment_status END,$6::date+$7::int,
         1000,1000-$5::numeric,$8,l.servicing_branch_id,'LOAN_SERVICING_BRANCH','IN_PERSON','LEGACY_UNLINKED',now(),
         CASE WHEN $9 THEN ($6::date+$7::int+1)::timestamptz END,
         CASE WHEN $9 THEN $8::uuid END,CASE WHEN $9 THEN 'Reverso sintético' END
       FROM loans l WHERE (l.tenant_id,l.id)=($2,$3)`,
      [id,tenantId,loanId,'R24C-'+id.slice(0,8),receipt.amount,dates.start,receipt.offset,ownerId,receipt.voided]);
      await client.query(`INSERT INTO payment_allocations(tenant_id,payment_id,installment_id,installment_number_snapshot,amount,
        principal_amount,interest_amount,late_fee_amount,charges_amount,other_amount)
        SELECT $1,$2,id,installment_number,$5,$5,0,0,0,0 FROM installments WHERE tenant_id=$1 AND loan_id=$3 AND installment_number=$4`,
      [tenantId,id,loanId,receipt.n,receipt.amount]);
    }
  });
  const closed = await withTenant(tenantId, sql => recordCollectionBoundary(sql,tenantId,dates.finish,dates.finish+'T04:15:00Z'));
  if (!closed) throw new Error('No se registró el cierre sintético');
  return dates;
}
