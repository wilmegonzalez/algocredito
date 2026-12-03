import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { seedCashTenant } from './helpers/cash-fixture.js';

test('220 preserves approvals, cohorts, allocation reconciliation and tenant scope', {
  skip: process.env.RUN_POSTGRES_TESTS !== '1' || process.env.REPORT_COLLECTION_220_TEST !== '1'
}, async t => {
  assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE,'1');
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const { recordCollectionBoundary, readCollectionCohorts } = await import('../src/modules/reports/report-collection-cohorts.js');
  const { seedAccountsUiLoan } = await import('./fixtures/accounts-e2e-seed.js');
  const { seedCollectionCohort } = await import('./fixtures/report-collection-e2e-seed.js');
  const seed = await pool.connect();
  let first, second;
  try {
    first = await seedCashTenant(seed,{label:'CohortA'});
    second = await seedCashTenant(seed,{label:'CohortB'});
  } finally { seed.release(); }
  t.after(() => pool.end());
  const customer = randomUUID();
  await withTenant(first.tenantId, async client => {
    await client.query(`INSERT INTO clients(id,tenant_id,first_name,last_name,phone,created_by,status,
      approval_status,reviewed_by,reviewed_at,policy_version_id,policy_snapshot,servicing_branch_id)
      VALUES($1,$2,'Cliente','Sintético','8095550108',$3,'ACTIVE','APPROVED',$3,now(),$4,'{}',$5)`,
    [customer,first.tenantId,first.ownerId,first.policyVersionId,first.branchId]);
    await client.query(`UPDATE roles SET permissions=permissions||ARRAY['payments.view','collections.view','branches.view-all',
      'reports.view','accounting.period.manage'] WHERE tenant_id=$1 AND code='CASH_OFFICER'`,[first.tenantId]);
  });
  const { loanId } = await seedAccountsUiLoan(first.tenantId,first.ownerId,customer);
  const dates = await seedCollectionCohort(first.tenantId,first.ownerId,first.officerId,loanId);
  const filter = { from: dates.start, to: dates.finish, operationalDate: dates.finish, branchId: first.branchId,
    productId:'',userId:'',clientId:'',search:'',status:'MONTHLY',assignedOnly:false,currentUserId:first.ownerId };
  const output = await withTenant(first.tenantId, client => readCollectionCohorts(client,first.tenantId,filter,1,10));
  assert.equal(output.total,1);
  const row = output.rows[0]!;
  assert.deepEqual(['openingOverdue','newDue','overdueRecovered','dueRecovered','advance','reversed','recoveryRate','effectiveness']
    .map(key => Number(row[key])),[500,500,200,60,100,80,40,26]);
  assert.equal(row.incomplete,0);
  assert.equal(await withTenant(first.tenantId, client => recordCollectionBoundary(client,first.tenantId,dates.finish,dates.finish+'T12:00:00Z')),false);
  assert.equal((await withTenant(second.tenantId,client => readCollectionCohorts(client,second.tenantId,filter,1,10))).total,0);
  assert.equal((await withTenant(first.tenantId,client => readCollectionCohorts(client,first.tenantId,{...filter,assignedOnly:true},1,10))).total,0);
  const year = Number(dates.start.slice(0,4));
  for (const [status, closing] of [['QUARTERLY',year+'-04-01'],['ANNUAL',String(year+1)+'-01-01']]) {
    const attempts = await Promise.all([1,2].map(() => withTenant(first.tenantId,
      client => recordCollectionBoundary(client,first.tenantId,closing,closing+'T04:15:00Z'))));
    assert.deepEqual(attempts.sort(),[false,true]);
    const periodic = await withTenant(first.tenantId,
      client => readCollectionCohorts(client,first.tenantId,{...filter,to:closing,status},1,10));
    assert.equal(periodic.total,1);
    assert.equal(Number(periodic.rows[0]?.effectiveness),26);
    assert.equal(Number(periodic.rows[0]?.openingOverdue),500);
  }
  await assert.rejects(withTenant(first.tenantId,client => client.query('UPDATE report_collection_results SET recovered=0 WHERE tenant_id=$1',[first.tenantId])),/COLLECTION_COHORT_IMMUTABLE/);
  await assert.rejects(withTenant(first.tenantId,async client => {
    await client.query("SELECT set_config('app.report_collection_actor',$1,true)",[first.ownerId]);
    await client.query(`INSERT INTO report_collection_methods(tenant_id,version,effective_on,basis,prepared_by)
      VALUES($1,2,$2,'Proposición futura sintética',$3)`,[first.tenantId,dates.finish,first.ownerId]);
    await client.query(`UPDATE report_collection_methods SET status='APPROVED',decided_by=$2,
      decision_reason='Aprobación propia prohibida' WHERE tenant_id=$1 AND version=2`,[first.tenantId,first.ownerId]);
  }),/check constraint/);
  const { readCollectionReconciliation } = await import('../src/modules/reports/report-collection-reconciliation.js');
  const { recordAllocatedAccountingEvent, reverseAccountingEvent } =
    await import('../src/modules/accounting/accounting-ledger.service.js');
  const source = await withTenant(first.tenantId, async client => {
    const { rows: [payment] } = await client.query(`SELECT id,operational_date::text AS date,amount::text
      FROM payments WHERE tenant_id=$1 AND loan_id=$2 AND amount=200`, [first.tenantId,loanId]);
    const posted = await recordAllocatedAccountingEvent(client,{
      tenantId:first.tenantId,operationType:'LOAN_PAYMENT_BANK',sourceType:'payment',sourceId:payment.id,
      branchId:first.branchId,currency:'DOP',amount:payment.amount,operationalDate:payment.date,
      actorId:first.ownerId,description:'Contabilización sintética verificable',controlRole:'PAYMENT_BANK_CONTROL',
      components:[{component:'PRINCIPAL',amount:payment.amount,loanId,branchId:first.branchId}]
    });
    assert.equal(posted.posted,true);
    const reversed = await reverseAccountingEvent(client,{
      tenantId:first.tenantId,operationType:'LOAN_PAYMENT_BANK',sourceType:'payment',sourceId:payment.id,
      operationalDate:dates.finish,reason:'Reverso sintético verificable',actorId:first.ownerId
    });
    assert.equal(reversed.reversed,true);
    return payment;
  });
  const end = new Date(Date.parse(dates.finish)-86_400_000).toISOString().slice(0,10);
  const read = (from: string,to: string) => withTenant(first.tenantId,
    client => readCollectionReconciliation(client,first.tenantId,{...filter,from,to},1,20));
  const originalPeriod = await read(dates.start,end);
  assert.equal(originalPeriod.total,2);
  assert.ok(originalPeriod.rows.every(item => Number(item.amount)===200 && item.currency==='DOP' && item.methodVersion===1));
  const reversed = originalPeriod.rows.find(item => item.kind==='Reverso de pago');
  assert.equal(reversed?.originalOn,source.date);
  assert.equal(reversed?.relation,'Reverso en período posterior');
  assert.equal(reversed?.direction,'DEBIT');
  assert.equal((await read(dates.finish,dates.finish)).rows[0]?.relation,'Recibo de período anterior');
  const preserved = await withTenant(first.tenantId, client => readCollectionCohorts(client,first.tenantId,filter,1,10));
  assert.equal(Number(preserved.rows[0]?.effectiveness),26);

});
