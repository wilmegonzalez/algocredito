import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { runWithBranchContext } from '../src/core/database/branch-request-context.js';
import { seedAccountsUiLoan } from './fixtures/accounts-e2e-seed.js';
import { seedCashTenant, withBranch } from './helpers/cash-fixture.js';
import { withRestrictedRuntime } from './helpers/restricted-runtime.js';

test('219: approval, shared coverage, lien priority, denomination, expiry and RLS', {
  skip: process.env.COLLATERAL_COVERAGE_TEST !== '1' || process.env.RUN_POSTGRES_TESTS !== '1'
}, async t => {
  assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE,'1');
  const {pool,withTenant}=await import('../src/core/database/database.js');
  const {readCollateralCoverage}=await import('../src/modules/guarantees/collateral-coverage.repository.js');
  t.after(()=>pool.end());
  const seed=await pool.connect();
  let local, foreign;
  try { local=await seedCashTenant(seed,{label:'ValuationsA'}); foreign=await seedCashTenant(seed,{label:'ValuationsB'}); }
  finally { seed.release(); }
  const asset=randomUUID(), evidence=randomUUID(), missing=randomUUID();
  const customers=[randomUUID(),randomUUID(),randomUUID()];
  const withLocal=<T>(fn:(db:import('pg').PoolClient)=>Promise<T>)=>withBranch(local,()=>withTenant(local.tenantId,fn));
  const {today,expires}=await withLocal(async db=>{
    await db.query(`UPDATE roles SET permissions=permissions||ARRAY['guarantees.view','guarantees.validate','loans.view','clients.view','branches.view-all']
      WHERE tenant_id=$1 AND code='CASH_OFFICER'`,[local.tenantId]);
    await db.query(`INSERT INTO clients(id,tenant_id,first_name,last_name,phone,created_by,status,approval_status,reviewed_by,reviewed_at,
        policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
      SELECT id,$2,'Persona','Sintética','8095550111',$3,'ACTIVE','APPROVED',$4,now(),$5,'{}',$6,$6 FROM unnest($1::uuid[]) clients(id)`,
    [customers,local.tenantId,local.ownerId,local.officerId,local.policyVersionId,local.branchId]);
    await db.query(`INSERT INTO collateral_assets(id,tenant_id,client_id,asset_type,description,estimated_value,owner_name,validation_status,created_by)
      VALUES($1,$2,$3,'Vehículo','Bien de prueba',999999,'Titular sintético','VALIDATED',$4),
        ($5,$2,$3,'Equipo','Sin valoración',9000,'Titular sintético','VALIDATED',$4)`,[asset,local.tenantId,customers[0],local.ownerId,missing]);
    const {rows:[file]}=await db.query(`INSERT INTO stored_files(tenant_id,storage_key,original_name,mime_type,extension,byte_size,sha256,malware_scan_status,created_by)
      VALUES($1,$2,'sintetica.pdf','application/pdf','pdf',15,repeat('a',64),'SKIPPED_DEVELOPMENT',$3) RETURNING id`,
      [local.tenantId,`synthetic/${randomUUID()}.pdf`,local.ownerId]);
    await db.query(`INSERT INTO guarantee_documents(id,tenant_id,collateral_id,file_id,document_type,title,version,created_by)
      VALUES($1,$2,$3,$4,'APPRAISAL','Tasación sintética',1,$5)`,[evidence,local.tenantId,asset,file.id,local.ownerId]);
    return (await db.query(`SELECT (now() AT TIME ZONE timezone)::date::text AS today,
      ((now() AT TIME ZONE timezone)::date+30)::text AS expires FROM organizations WHERE id=$1`,[local.tenantId])).rows[0];
  });
  const funded=await Promise.all(customers.slice(0,2).map(customer=>seedAccountsUiLoan(local.tenantId,local.ownerId,customer)));
  const usd=randomUUID(), thirdLink=randomUUID();
  const links=[randomUUID(),randomUUID()];
  await withLocal(async db=>{
    await db.query(`INSERT INTO loans(id,tenant_id,client_id,loan_number,principal,currency,annual_interest_rate,installment_count,
      frequency,planned_first_payment_date,total_interest,total_payable,status,created_by,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
      VALUES($1,$2,$3,'PRE-COB-USD',500,'USD',0,1,'MONTHLY',$4::date+20,0,500,'ACTIVE',$5,$6,'{}',$7,$7)`,
      [usd,local.tenantId,customers[2],today,local.ownerId,local.policyVersionId,local.branchId]);
    await db.query(`INSERT INTO loan_disbursements(tenant_id,loan_id,idempotency_key,request_hash,operational_date,disbursed_by,status)
      VALUES($1,$2,$3,repeat('b',64),$4,$5,'CONFIRMED')`,[local.tenantId,usd,randomUUID(),today,local.ownerId]);
    await db.query(`INSERT INTO installments(tenant_id,loan_id,installment_number,due_date,principal_amount,
      interest_amount,total_amount,paid_amount,balance_after,status) VALUES($1,$2,1,$3::date+20,500,0,500,0,0,'PENDING')`,
      [local.tenantId,usd,today]);
    for(const [link,loan,assetId] of [
      [links[0],funded[0]!.loanId,asset],[links[1],funded[1]!.loanId,asset],[thirdLink,usd,asset],
      [randomUUID(),funded[0]!.loanId,missing]
    ]){
      await db.query(`INSERT INTO loan_collateral(id,tenant_id,loan_id,collateral_id,linked_by) VALUES($1,$2,$3,$4,$5)`,
      [link,local.tenantId,loan,assetId,local.ownerId]);
    }
  });
  const setActor=(db:import('pg').PoolClient,user:string)=>db.query("SELECT set_config('app.collateral_actor',$1,true)",[user]);
  const policy=await withLocal(async db=>{
    await setActor(db,local.ownerId);
    return (await db.query(`INSERT INTO collateral_valuation_methods(tenant_id,version,name,commercial_pct,realization_pct,basis,prepared_by)
      VALUES($1,1,'Metodología sintética',80,90,'Porcentajes de la prueba',$2) RETURNING id`,[local.tenantId,local.ownerId])).rows[0].id;
  });
  const approve=(table:'collateral_valuations'|'collateral_valuation_methods',id:string,reviewer:string,status='APPROVED')=>withLocal(async db=>{
    await setActor(db,reviewer);
    await db.query(`UPDATE ${table} SET status=$3,decided_by=$2,decision_reason='Decisión independiente sintética' WHERE id=$1`,[id,reviewer,status]);
  });
  await assert.rejects(approve('collateral_valuation_methods',policy,local.ownerId),/FORBIDDEN/);
  await approve('collateral_valuation_methods',policy,local.officerId);

  const propose=(allocations:Array<{linkId:string|undefined;percent:string}>,currency='DOP',
    change?:{version:number;kind:string;commercial:string;realization:string;restriction?:string})=>withLocal(async db=>{
    await setActor(db,local.ownerId);
    return (await db.query(`INSERT INTO collateral_valuations(tenant_id,collateral_id,version,method_id,evidence_id,evidence_sha256,
      kind,currency,commercial,realization,ownership_pct,appraised_on,remind_on,valid_until,appraiser,basis,liens,allocations,prepared_by,restriction)
      VALUES($1,$2,$10,$3,$4,repeat('a',64),$11,'DOP',$12,$13,75,$5,$5,$6,'Tasador sintético','Valores exclusivamente de prueba',
        $7,$8,$9,$14) RETURNING id`,[local.tenantId,asset,policy,evidence,today,expires,
      JSON.stringify([{reference:'Gravamen anterior',priority:1,amount:'280.00',currency}]),JSON.stringify(allocations),local.ownerId,
      change?.version??1,change?.kind??'INITIAL',change?.commercial??'2000',change?.realization??'1600',change?.restriction??null])).rows[0].id;
  });
  await assert.rejects(propose([{linkId:links[0],percent:'70'},{linkId:links[1],percent:'35'}]),/ALLOCATION/);
  await assert.rejects(propose([{linkId:links[0],percent:'30'},{linkId:links[0],percent:'30'}]),/ALLOCATION/);
  await assert.rejects(propose([{linkId:thirdLink,percent:'20'}]),/ALLOCATION/);
  await assert.rejects(propose([], 'USD'),/LIEN/);
  const snapshot=await propose([{linkId:links[0],percent:'60'},{linkId:links[1],percent:'40'}]);
  const scope={tenantId:local.tenantId,date:today,userId:local.ownerId};
  const report=(params:Partial<typeof scope & { loanId:string }>= {},page=1,limit=25)=>
    withLocal(db=>readCollateralCoverage(db,{...scope,...params},page,limit));
  assert.equal((await report()).rows.every(row=>Number(row.covered)===0),true);
  await assert.rejects(approve('collateral_valuations',snapshot,local.cashierId),/FORBIDDEN/);
  await approve('collateral_valuations',snapshot,local.officerId);
  await assert.rejects(approve('collateral_valuations',snapshot,local.officerId),/IMMUTABLE/);
  const current=await report();
  // min(2,000 x .80, 1,600 x .90) x .75 - 280 = 800; shares = 480 and 320.
  const matches=new Map(current.rows.map(row=>[row.loanId,row]));
  assert.equal(Number(matches.get(funded[0]!.loanId)?.covered),480);
  assert.equal(Number(matches.get(funded[1]!.loanId)?.covered),320);
  assert.equal(Number(matches.get(funded[0]!.loanId)?.pending),1);
  assert.equal(Number(matches.get(usd)?.covered),0);
  assert.equal(Number(matches.get(usd)?.restricted),1);
  assert.deepEqual(current.totals.map(row=>[row.currency,Number(row.principal),Number(row.covered)]),[['DOP',2000,800],['USD',500,0]]);
  assert.deepEqual((await report({},2,1)).totals,current.totals);
  assert.equal((await report({loanId:funded[0]!.loanId})).total,1);
  assert.equal((await report({date:expires})).rows.every(row=>Number(row.covered)===0 && Number(row.expired)===1),true);
  const renewal=await propose([{linkId:links[0],percent:'100'}],'DOP',
    {version:2,kind:'PERIODIC',commercial:'4500',realization:'4000'});
  assert.equal(Number((await report({loanId:funded[0]!.loanId})).rows[0]?.covered),480);
  await approve('collateral_valuations',renewal,local.officerId,'REJECTED');
  assert.equal(Number((await report({loanId:funded[0]!.loanId})).rows[0]?.covered),480);
  const extraordinary=await propose([{linkId:links[0],percent:'100'}],'DOP',
    {version:3,kind:'EXTRAORDINARY',commercial:'4500',realization:'4000'});
  await approve('collateral_valuations',extraordinary,local.officerId);
  const capped=(await report({loanId:funded[0]!.loanId})).rows[0];
  assert.equal(Number(capped?.assigned),2420);
  assert.equal(Number(capped?.covered),1000);
  assert.equal(Number((await report({loanId:funded[1]!.loanId})).rows[0]?.covered),0);
  const blocked=await propose([{linkId:links[0],percent:'100'}],'DOP',
    {version:4,kind:'EXTRAORDINARY',commercial:'4500',realization:'4000',restriction:'Indisponibilidad documentada'});
  await approve('collateral_valuations',blocked,local.officerId);
  assert.equal(Number((await report({loanId:funded[0]!.loanId})).rows[0]?.restricted),1);
  assert.equal(Number((await report({loanId:funded[0]!.loanId})).rows[0]?.covered),0);
  const read=(db:import('pg').PoolClient)=>db.query('SELECT id FROM collateral_valuations WHERE id=$1',[snapshot]);
  assert.equal((await withBranch(foreign,()=>withTenant(foreign.tenantId,read))).rowCount,0);
  assert.equal((await runWithBranchContext({...local.branchContext,mode:'BRANCH',branchId:local.branchId},()=>withTenant(local.tenantId,read))).rowCount,0);
  await assert.rejects(withBranch(local,()=>withRestrictedRuntime(local.tenantId,
    db=>db.query('DELETE FROM collateral_valuations WHERE id=$1',[snapshot]))),/permission denied/);
});
