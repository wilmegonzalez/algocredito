import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { unzipSync, strFromU8 } from 'fflate';
import test from 'node:test';
import type { Request, RequestHandler, Response } from 'express';
import { fakeRequest, seedCashTenant, withBranch } from './helpers/cash-fixture.js';

test('222 captures executed obligations and seals independently approved revisions', {
  skip: process.env.RUN_POSTGRES_TESTS!=='1' || process.env.REPORT_OBLIGATION_222_TEST!=='1'
},async t => {
  assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE,'1');
  const {pool,withTenant}=await import('../src/core/database/database.js');
  const { seedAccountsUiLoan }=await import('./fixtures/accounts-e2e-seed.js');
  const { recordCollectionBoundary }=await import('../src/modules/reports/report-collection-cohorts.js');
  const { mutateCollectionRevision,readCollectionRevisions }=await import('../src/modules/reports/report-collection-revisions.js');
  const setup=await pool.connect();
  let fixture, other;
  try {
    fixture=await seedCashTenant(setup,{label:'CuotasA'});
    other=await seedCashTenant(setup,{label:'CuotasB'});
  } finally {setup.release();}
  t.after(()=>pool.end());
  const customer=randomUUID();
  const tx=<T>(work: (client: import('pg').PoolClient)=>Promise<T>)=>withTenant(fixture.tenantId,work);
  const dates=await tx(async client=>{
    await client.query(`INSERT INTO clients(id,tenant_id,first_name,last_name,phone,created_by,status,
      approval_status,reviewed_by,reviewed_at,policy_version_id,policy_snapshot,servicing_branch_id)
      VALUES($1,$2,'Cliente','Sintético','8095550108',$3,'ACTIVE','APPROVED',$3,now(),$4,'{}',$5)`,
    [customer,fixture.tenantId,fixture.ownerId,fixture.policyVersionId,fixture.branchId]);
    await client.query(`UPDATE roles SET permissions=permissions||ARRAY['payments.view','collections.view','branches.view-all',
      'reports.view','accounting.period.manage'] WHERE tenant_id=$1 AND code='CASH_OFFICER'`,[fixture.tenantId]);
    const {rows:[dates]}=await client.query(`SELECT
      (date_trunc('year',now())+interval '1 year')::date::text AS start,
      (date_trunc('year',now())+interval '1 year 1 month')::date::text AS finish`);
    await client.query("SELECT set_config('app.report_collection_actor',$1,true)",[fixture.ownerId]);
    await client.query(`INSERT INTO report_collection_methods(tenant_id,version,effective_on,basis,prepared_by)
      VALUES($1,1,$2,'Metodología institucional sintética de evidencia',$3)`,[fixture.tenantId,dates.start,fixture.ownerId]);
    await client.query("SELECT set_config('app.report_collection_actor',$1,true)",[fixture.officerId]);
    await client.query(`UPDATE report_collection_methods SET status='APPROVED',decided_by=$2,
      decision_reason='Revisión sintética independiente' WHERE tenant_id=$1`,[fixture.tenantId,fixture.officerId]);
    return dates as {start:string;finish:string};
  });
  const original=await seedAccountsUiLoan(fixture.tenantId,fixture.ownerId,customer);
  const { rows:[actual] }=await tx(client => client.query(`SELECT observed->'executedSchedule' AS schedule FROM report_obligation_evidence
    WHERE tenant_id=$1 AND loan_id=$2 AND origin='loan_disbursements' AND action='INSERT'`,[fixture.tenantId,original.loanId]));
  assert.equal(actual.schedule.length,2);
  assert.equal(actual.schedule.reduce((n: number,row: {principal:number})=>n+row.principal,0),1000);
  await tx(async client => {
    await client.query('UPDATE installments SET due_date=$2::date-1 WHERE loan_id=$1',[original.loanId,dates.start]);
    await recordCollectionBoundary(client,fixture.tenantId,dates.start,(await client.query('SELECT clock_timestamp()::text AS t')).rows[0].t);
  });

  const issued=await seedAccountsUiLoan(fixture.tenantId,fixture.ownerId,customer,'NEXT_MONTH',{disburse:false});
  const obligation=randomUUID();
  const receipt=randomUUID();
  const allocation=randomUUID();
  await tx(async client => {
    // Explicit synthetic business dates while the real PostgreSQL timestamps
    // preserve causal order through this test.
    await client.query(`INSERT INTO installments(id,tenant_id,loan_id,installment_number,due_date,principal_amount,
      interest_amount,total_amount,balance_after) VALUES($1,$2,$3,1,$4::date+6,300,0,300,0)`,
    [obligation,fixture.tenantId,issued.loanId,dates.start]);
    await client.query(`INSERT INTO loan_disbursements(tenant_id,loan_id,idempotency_key,request_hash,operational_date,
      disbursed_by,method,amount,currency,branch_id)
      VALUES($1,$2,gen_random_uuid(),repeat('a',64),$3::date+2,$4,'TRANSFER',300,'DOP',$5)`,
    [fixture.tenantId,issued.loanId,dates.start,fixture.ownerId,fixture.branchId]);
    await recordCollectionBoundary(client,fixture.tenantId,dates.finish,(await client.query('SELECT clock_timestamp()::text AS t')).rows[0].t);
    await client.query(`INSERT INTO payments(id,tenant_id,loan_id,receipt_number,currency,amount,payment_date,method,
      payment_type,received_by,status,operational_date,balance_before,balance_after,recorded_by,
      collection_branch_id,collection_branch_source,payment_channel,cash_link_status,synchronized_at)
      VALUES($1,$2,$3,$4,'DOP',100,now(),'TRANSFER','INSTALLMENT',$5,'CONFIRMED',$6::date+8,300,200,
        $5,$7,'LOAN_SERVICING_BRANCH','IN_PERSON','LEGACY_UNLINKED',now())`,
    [receipt,fixture.tenantId,issued.loanId,'EVI-'+receipt.slice(0,8),fixture.ownerId,dates.start,fixture.branchId]);
    await client.query(`INSERT INTO payment_allocations(id,tenant_id,payment_id,installment_id,installment_number_snapshot,
      amount,principal_amount) VALUES($1,$2,$3,$4,1,100,100)`,[allocation,fixture.tenantId,receipt,obligation]);
    await client.query('DELETE FROM installments WHERE id=$1',[obligation]);
  });
  const historical=await tx(client => client.query(`SELECT previous,observed FROM report_obligation_evidence
    WHERE tenant_id=$1 AND source_id=$2 AND action='UPDATE'`,[fixture.tenantId,allocation]));
  assert.equal(historical.rows[0]?.previous.installment_id,obligation);
  assert.equal(historical.rows[0]?.observed.installment_id,null);
  await assert.rejects(tx(client => client.query("DELETE FROM report_obligation_evidence WHERE tenant_id=$1",[fixture.tenantId])),
    /REPORT_OBLIGATION_EVIDENCE_APPEND_ONLY/);
  assert.equal(await withTenant(other.tenantId,async client =>
    (await client.query('SELECT count(*)::int AS n FROM report_obligation_evidence')).rows[0].n),0);

  const invoke=(handler: RequestHandler,user: string,body: unknown,params: Record<string,string>={}) => withBranch(fixture,() =>
    new Promise<any>((resolve,reject) => {
      const options = user===fixture.ownerId ? { role:'OWNER' as const,permissions:['*'] }
        : { role:'CUSTOM' as const,permissions:['reports.view','collections.view','payments.view','accounting.period.manage','branches.view-all'] };
      const req=fakeRequest(fixture,user,{...options,body,params}) as Request;
      const res={ status(){return this;}, json(value:unknown){resolve(value);} } as unknown as Response;
      void Promise.resolve(handler(req,res,reject)).catch(reject);
    }));
  const proposed=await invoke(mutateCollectionRevision(false),fixture.ownerId,
    {opensOn:dates.start,closesOn:dates.finish,reason:'Se registró un recibo después del cierre'});
  assert.equal(proposed.status,'PROPOSED');
  await assert.rejects(invoke(mutateCollectionRevision(true),fixture.ownerId,
    {status:'APPROVED',reason:'Revisión propia no autorizada'},{revisionId:proposed.id}),{status:403});
  const approved=await invoke(mutateCollectionRevision(true),fixture.officerId,
    {status:'APPROVED',reason:'Revisión sintética por otra persona'},{revisionId:proposed.id});
  assert.equal(approved.status,'APPROVED');
  const report=await withBranch(fixture,()=>tx(client=>readCollectionRevisions(client,fixture.tenantId,fixture.branchContext,{
    from:dates.start,to:dates.finish,operationalDate:dates.finish,branchId:'',productId:'',userId:'',clientId:'',
    search:'',status:'',assignedOnly:false,currentUserId:fixture.ownerId
  },1,20)));
  assert.equal(report.total,1);
  assert.equal(Number(report.rows[0]?.originatedDue),300);
  assert.equal(Number(report.rows[0]?.openingOverdue),1000);
  assert.equal(Number(report.rows[0]?.recovered),100);
  assert.equal(Number(report.rows[0]?.effectiveness),7.69);
  const { renderDetailedReport }=await import('../src/modules/reports/report-export.service.js');
  const { REPORT_BY_CODE }=await import('../src/modules/reports/report-catalog.js');
  const exported={
    definition: REPORT_BY_CODE.get('COLLECTION_APPROVED_REVISIONS')!,
    organization:{name:'Empresa sintética',currency:'DOP',timezone:'America/Santo_Domingo'},
    period:{from:dates.start,to:dates.finish,operationalDate:dates.finish},
    filters:{},summary:[],rows:report.rows
  };
  const csv=(await renderDetailedReport(exported,'csv')).buffer.toString('utf8');
  const cells=csv.split('\r\n')[1]!.split(';').map(cell=>cell.replaceAll('"',''));
  assert.equal(Number(cells[8]),300);
  assert.equal(Number(cells[9]),100);
  assert.equal(Number(cells[11]),7.69);
  const xlsx=unzipSync((await renderDetailedReport(exported,'xlsx')).buffer);
  const sheet=strFromU8(xlsx['xl/worksheets/sheet1.xml']!);
  assert.match(sheet,/<v>300<\/v>/);
  const percentage=Number(sheet.match(/<c r="L10" s="7"><v>([^<]+)<\/v>/)?.[1]);
  assert.ok(Math.abs(percentage-0.0769)<1e-12);
  const pdf=(await renderDetailedReport(exported,'pdf')).buffer.toString('latin1');
  assert.match(pdf,/\(300\.00\) Tj/);
  assert.match(pdf,/\(7.69%\) Tj/);
  assert.equal((await tx(client => client.query(`SELECT sum(recovered)::text AS recovery FROM report_collection_results
    WHERE tenant_id=$1 AND opens_on=$2 AND grain='MONTHLY'`,[fixture.tenantId,dates.start]))).rows[0].recovery,'0');
});
