import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import express, { type Request, type ErrorRequestHandler } from 'express';
import pg from 'pg';
import type { PoolClient } from 'pg';
import { pool, withTenant } from '../../src/core/database/database.js';
import { errorHandler } from '../../src/core/http/error.middleware.js';
import { paymentsRouter } from '../../src/modules/payments/payments.routes.js';
import { cashRouter } from '../../src/modules/cash/cash.routes.js';
import { loansRouter } from '../../src/modules/loans/loans.routes.js';
import { closePeriod } from '../../src/modules/accounting/accounting.service.js';
import { loanBalanceSql } from '../../src/modules/loans/loan-balance.sql.js';
import * as cash from '../../src/modules/cash/cash.service.js';
import { expectedInventoryBySession } from '../../src/modules/cash/cash-denomination.repository.js';
import { fakeRequest, note, seedCashTenant, withBranch } from './cash-fixture.js';

async function assertPaymentJournal(client: PoolClient, tenantId: string, paymentId: string, amount: number) {
  const totals=(await client.query(`SELECT sum(l.debit)::text debit,sum(l.credit)::text credit
    FROM accounting_events e JOIN accounting_journal_entries j
      ON j.id=e.journal_entry_id AND j.tenant_id=e.tenant_id
    JOIN accounting_journal_lines l ON l.entry_id=j.id AND l.tenant_id=j.tenant_id
    WHERE e.tenant_id=$1 AND e.source_type='payment' AND e.source_id=$2
      AND e.status='POSTED' AND j.entry_kind='POSTING'`,[tenantId,paymentId])).rows[0];
  assert.equal(Number(totals.debit),amount);assert.equal(Number(totals.credit),amount);
}

// Setup administration is separate. Every HTTP request and financial assertion
// below uses the real application pool, logged in as algocredito (not SET ROLE).
test('runtime payment privileges: RED ownership collision → separated roles → restore', async t => {
  assert.equal(process.env.PAYMENT_TEST_DISPOSABLE, '1');
  const target = new URL(process.env.DATABASE_URL!);
  assert.equal(target.hostname, '127.0.0.1');
  const restoredFixture = process.env.PAYMENT_TEST_RESTORED_FIXTURE;
  assert.equal(target.pathname, restoredFixture ? '/payment_restore_test' : '/algocredito_test');
  if (restoredFixture) {
    const { fixture, loanId } = JSON.parse(restoredFixture) as {
      fixture: Awaited<ReturnType<typeof seedCashTenant>>; loanId: string
    };
    const app=express(); app.use(express.json());
    app.use((req,_res,next)=>{
      const actor=fakeRequest(fixture,fixture.ownerId,{role:'OWNER',permissions:['*']}) as
        Request & { auth: unknown; branchContext: unknown };
      Object.assign(req,{auth:actor.auth,branchContext:actor.branchContext});
      withBranch(fixture,async()=>next());
    });
    app.use('/api',paymentsRouter);app.use(errorHandler);
    const server=app.listen(0,'127.0.0.1');
    await new Promise<void>(r=>server.once('listening',r));
    t.after(async()=>{await new Promise<void>(r=>server.close(()=>r()));await pool.end();});
    const address=server.address();assert.ok(address && typeof address!=='string');
    const body={loanId,amount:25,method:'TRANSFER',reference:'ISOLATED-RESTORED-PAYMENT',
      paymentType:'INSTALLMENT',collectorIsRecorder:true,idempotencyKey:randomUUID()};
    const request=()=>fetch(`http://127.0.0.1:${address.port}/api/payments`,{
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
    const response=await request();assert.equal(response.status,201,await response.clone().text());
    const created=await response.json() as {id:string};
    assert.equal((await request()).status,200);
    await withBranch(fixture,()=>withTenant(fixture.tenantId,async c=>{
      const facts=(await c.query(`SELECT
        (SELECT count(*)::int FROM payments WHERE tenant_id=$1) payments,
        (SELECT sum(amount)::text FROM payments WHERE tenant_id=$1) amount,
        (SELECT sum(amount)::text FROM payment_allocations WHERE tenant_id=$1) allocated,
        (SELECT sum((snapshot->>'amount')::numeric)::text FROM payment_receipts WHERE tenant_id=$1) receipts,
        (SELECT (${loanBalanceSql('l')})::text FROM loans l WHERE l.tenant_id=$1 AND l.id=$2) balance`,
        [fixture.tenantId,loanId])).rows[0];
      assert.equal(facts.payments,3);
      for(const field of ['amount','allocated','receipts']) assert.equal(Number(facts[field]),175);
      assert.equal(Number(facts.balance),25);
      const posted=await c.query(`SELECT count(*)::int n FROM accounting_events e JOIN payments p
        ON p.id=e.source_id AND p.tenant_id=e.tenant_id WHERE p.tenant_id=$1 AND p.reference=$2 AND e.status='POSTED'`,
        [fixture.tenantId,body.reference]);
      assert.ok(posted.rows[0].n>0);
      await assertPaymentJournal(c,fixture.tenantId,created.id,25);
    }));
    return;
  }
  const admin = new pg.Client({ connectionString: process.env.PAYMENT_TEST_ADMIN_URL });
  await admin.connect();
  t.after(async () => { await pool.end(); await admin.end(); });
  const root = resolve(process.cwd(), '..');
  const privileges = resolve(root, 'deployment/scripts/lib/runtime-privileges.sql');
  const sqlFile = (url: string, file: string) => execFileSync('psql', [url, '-Xq', '-v', 'ON_ERROR_STOP=1', '-v', 'app_role=algocredito', '-f', file], { stdio: 'pipe' });
  const ownershipConflict = (error: unknown) => String((error as { stderr?: unknown }).stderr ?? '')
    .includes('RUNTIME_OWNERSHIP_CONFLICT');
  const setup = await pool.connect();
  const f = await seedCashTenant(setup, { label: 'Payment permission isolated' });
  const other = await seedCashTenant(setup, { label: 'Payment permission other' });
  await setup.query("SELECT set_config('app.tenant_id',$1,false)", [f.tenantId]);
  await setup.query(`INSERT INTO subscriptions(tenant_id,plan_id,status,trial_ends_at)
    SELECT $1,id,'TRIALING',now()+interval '14 days' FROM plans WHERE code='ESSENTIAL'`, [f.tenantId]);
  await setup.query(`UPDATE organizations SET cash_module_enabled=false,
    require_identity_document_for_disbursement=false,require_signed_contract_for_disbursement=false,
    require_signed_contract_copy_for_disbursement=false WHERE id=$1`, [f.tenantId]);
  const clientId = randomUUID(), loanId = randomUUID();
  await setup.query(`INSERT INTO clients(id,tenant_id,first_name,last_name,phone,created_by,
    reviewed_by,reviewed_at,approval_status,status,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
    VALUES($1,$2,'Runtime','Fixture','8095550100',$3,$3,now(),'APPROVED','ACTIVE',$4,'{}',$5,$5)`,
    [clientId,f.tenantId,f.ownerId,f.policyVersionId,f.branchId]);
  await setup.query(`INSERT INTO loans(id,tenant_id,client_id,loan_number,principal,currency,annual_interest_rate,
    installment_count,frequency,planned_first_payment_date,total_interest,total_payable,status,created_by,
    approved_by,approved_at,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
    VALUES($1,$2,$3,$4,200,'DOP',0,2,'MONTHLY',
    ((now() AT TIME ZONE 'America/Santo_Domingo')::date+interval '1 month')::date,
    0,200,'READY_FOR_DISBURSEMENT',$5,$5,now(),$6,'{}',$7,$7)`,
    [loanId,f.tenantId,clientId,`PERM-${loanId.slice(0,8)}`,f.ownerId,f.policyVersionId,f.branchId]);
  setup.release();
  const q = (sql: string, values: unknown[] = []) => withBranch(f, () => withTenant(f.tenantId,c=>c.query(sql,values)));
  let activeFixture = f, permissions = ['*'], role = 'OWNER', captured: { code?: string; message?: string; where?: string } | undefined;
  const app=express(); app.use(express.json());
  app.use((req,_res,next) => {
    const actor = fakeRequest(activeFixture,activeFixture.ownerId,{role:role as 'OWNER'|'CUSTOM',permissions}) as
      Request & { auth: unknown; branchContext: unknown };
    Object.assign(req, { auth: actor.auth, branchContext: actor.branchContext });
    withBranch(activeFixture,async()=>next());
  });
  app.use('/api',paymentsRouter,cashRouter,loansRouter);
  app.use(((error,req,res,next)=>{captured=error;errorHandler(error,req,res,next);}) as ErrorRequestHandler);
  const server=app.listen(0,'127.0.0.1');
  await new Promise<void>(r=>server.once('listening',r));
  t.after(()=>new Promise<void>(r=>server.close(()=>r())));
  const address=server.address(); assert.ok(address && typeof address!=='string');
  const http=async(path:string,body?:unknown,headers:Record<string,string>={})=>{
    captured=undefined;
    const response=await fetch(`http://127.0.0.1:${address.port}/api${path}`,{
      method:body?'POST':'GET',headers:{'content-type':'application/json',...headers},...(body?{body:JSON.stringify(body)}:{})});
    return {status:response.status,body:await response.json() as Record<string,unknown>};
  };
  const payment={loanId,amount:100,method:'TRANSFER',reference:'ISOLATED-PERMISSION',
    paymentType:'INSTALLMENT',collectorIsRecorder:true,idempotencyKey:randomUUID()};
  const disbursement=await http(`/loans/${loanId}/disburse`,{
    expectedLoanId:loanId,method:'TRANSFER',reason:'Isolated permission fixture'
  },{'Idempotency-Key':randomUUID()});
  assert.ok([200,201].includes(disbursement.status),JSON.stringify(disbursement.body));
  const snapshot=async()=> (await q(`SELECT
    (SELECT count(*)::int FROM payments WHERE tenant_id=$1) payments,
    (SELECT count(*)::int FROM payment_allocations WHERE tenant_id=$1) allocations,
    (SELECT count(*)::int FROM payment_receipts WHERE tenant_id=$1) receipts,
    (SELECT count(*)::int FROM cash_movements WHERE tenant_id=$1) movements,
    (SELECT count(*)::int FROM accounting_events WHERE tenant_id=$1) events,
    (SELECT count(*)::int FROM accounting_journal_entries WHERE tenant_id=$1) journals,
    (SELECT count(*)::int FROM audit_logs WHERE tenant_id=$1) audit,
    (SELECT coalesce(sum(paid_amount),0)::text FROM installments WHERE tenant_id=$1) paid,
    (SELECT (${loanBalanceSql('l')})::text FROM loans l WHERE l.id=$2 AND l.tenant_id=$1) balance`,[f.tenantId,loanId])).rows[0];
  await t.test('RED: same-owner runtime, shared period lock requires UPDATE; entire payment rolls back',async()=>{
    // Reproduce the observed ACL without granting anything to the runtime.
    await admin.query('REVOKE UPDATE,DELETE ON accounting_periods FROM algocredito');
    const before=await snapshot();
    const response=await http('/payments',payment);
    assert.equal(response.status,500,JSON.stringify(response.body));
    assert.equal(captured?.code,'42501');
    assert.equal(captured?.message,'permission denied for table accounting_periods');
    assert.match(captured?.where??'',/accounting_period_for_date_124/);
    assert.deepEqual(await snapshot(),before);
    assert.ok(!JSON.stringify(response.body).includes('accounting_periods'));
  });
  await t.test('canonical reconciliation rejects runtime ownership before changing any ACL',async()=>{
    const before=(await admin.query("SELECT relacl::text FROM pg_class WHERE oid='accounting_periods'::regclass")).rows[0];
    assert.throws(()=>sqlFile(process.env.DATABASE_URL!,privileges), ownershipConflict);
    assert.deepEqual((await admin.query("SELECT relacl::text FROM pg_class WHERE oid='accounting_periods'::regclass")).rows[0],before);
  });
  await t.test('GREEN: explicit ownership repair, canonical permissions; HTTP payment and replay persist once',async()=>{
    // Disposable fixture administration, never an automatic production repair.
    await admin.query('REASSIGN OWNED BY algocredito TO algocredito_migrator');
    sqlFile(process.env.PAYMENT_TEST_MIGRATOR_URL!,privileges);
    sqlFile(process.env.PAYMENT_TEST_MIGRATOR_URL!,privileges);
    const identity=(await q(`SELECT session_user,current_user,current_role,
      has_table_privilege(current_user,'accounting_periods','SELECT') s,
      has_table_privilege(current_user,'accounting_periods','UPDATE') u,
      has_table_privilege(current_user,'accounting_periods','DELETE') d,
      has_table_privilege(current_user,'accounting_periods','TRUNCATE') t,
      has_table_privilege(current_user,'accounting_periods','REFERENCES') r,
      has_table_privilege(current_user,'accounting_periods','TRIGGER') g,
      (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname=current_user) privileged`)).rows[0];
    assert.deepEqual(identity,{session_user:'algocredito',current_user:'algocredito',current_role:'algocredito',s:true,u:false,d:false,t:false,r:false,g:false,privileged:false});
    const response=await http('/payments',payment); assert.equal(response.status,201,JSON.stringify(response.body));
    const repeat=await http('/payments',payment); assert.equal(repeat.status,200,JSON.stringify(repeat.body));
    assert.equal(response.body.id,repeat.body.id);
    const facts=(await q(`SELECT p.amount::text amount,
      (SELECT sum(principal_amount+interest_amount+charges_amount+late_fee_amount+other_amount)::text
        FROM payment_allocations WHERE tenant_id=p.tenant_id AND payment_id=p.id) allocated,
      (SELECT snapshot->>'amount' FROM payment_receipts WHERE tenant_id=p.tenant_id AND payment_id=p.id) receipt,
      (SELECT count(*)::int FROM accounting_events WHERE tenant_id=p.tenant_id AND source_id=p.id AND status='POSTED') posted,
      (SELECT count(*)::int FROM audit_logs WHERE tenant_id=p.tenant_id AND entity_id=p.id) audited
      FROM payments p WHERE p.tenant_id=$1`,[f.tenantId])).rows;
    assert.equal(facts.length,1); assert.equal(Number(facts[0].amount),100); assert.equal(Number(facts[0].allocated),100);
    assert.equal(Number(facts[0].receipt),100); assert.ok(facts[0].posted>0); assert.ok(facts[0].audited>0);
    assert.equal(Number((await snapshot()).paid),100);
    assert.equal(Number((await snapshot()).balance),100);
    assert.equal((await snapshot()).movements,0,'TRANSFER directo no crea movimiento físico');
    await withBranch(f,()=>withTenant(f.tenantId,c=>assertPaymentJournal(c,f.tenantId,String(response.body.id),100)));
  });
  await t.test('runtime cannot inherit the dedicated owner; canonical reconciliation rejects that configuration',async()=>{
    await admin.query('GRANT algocredito_migrator TO algocredito');
    try { assert.throws(()=>sqlFile(process.env.PAYMENT_TEST_MIGRATOR_URL!,privileges), ownershipConflict); }
    finally { await admin.query('REVOKE algocredito_migrator FROM algocredito'); }
    // NOINHERIT does not prevent SET ROLE. Membership must also be rejected.
    await admin.query('ALTER ROLE algocredito NOINHERIT');
    await admin.query('GRANT algocredito_migrator TO algocredito');
    try {
      const access=(await admin.query(`SELECT
        pg_has_role('algocredito','algocredito_migrator','USAGE') inherited,
        pg_has_role('algocredito','algocredito_migrator','SET') can_set_role`)).rows[0];
      assert.deepEqual(access,{inherited:false,can_set_role:true});
      assert.throws(()=>sqlFile(process.env.PAYMENT_TEST_MIGRATOR_URL!,privileges),ownershipConflict);
    } finally {
      await admin.query('REVOKE algocredito_migrator FROM algocredito');
      await admin.query('ALTER ROLE algocredito INHERIT');
    }
  });
  await t.test('runtime period and audit writes remain denied; RLS and HTTP authorization remain enforced',async()=>{
    for(const statement of ['UPDATE accounting_periods SET period_start=period_start','DELETE FROM accounting_periods',
      'UPDATE audit_logs SET action=action','DELETE FROM audit_logs','TRUNCATE audit_logs','SET ROLE algocredito_migrator']) {
      await assert.rejects(q(statement),(error:unknown)=>(error as {code?:string}).code==='42501');
    }
    const invisible=await withBranch(other,()=>withTenant(other.tenantId,c=>c.query('SELECT id FROM loans WHERE id=$1',[loanId])));
    assert.equal(invisible.rowCount,0);
    activeFixture=other;
    assert.equal((await http('/payments',{...payment,idempotencyKey:randomUUID()})).status,404);
    activeFixture=f; permissions=[];role='CUSTOM';
    assert.equal((await http('/payments',{...payment,idempotencyKey:randomUUID()})).status,403);
    permissions=['payments.create','portfolio.assigned'];
    assert.equal((await http('/payments',{...payment,idempotencyKey:randomUUID()})).status,404);
    permissions=['*'];role='OWNER';
    await assert.rejects(q(`SELECT accounting_period_transition_124($1,
      (SELECT id FROM accounting_periods WHERE tenant_id=$1 LIMIT 1),'CLOSED',$2,'Unauthorized transition','{}')`,
      [f.tenantId,f.ownerId]),(error:unknown)=>(error as {code?:string}).code==='42501');
  });
  await t.test('denominations 409 is CASH_MODULE_DISABLED; direct payment context remains available',async()=>{
    const result=await http('/cash/denominations?currency=DOP');
    assert.equal(result.status,409); assert.equal(result.body.code,'CASH_MODULE_DISABLED');
    const context=await http('/cash/sessions/eligible?currency=DOP&method=CASH');
    assert.equal(context.status,200); assert.equal(context.body.sessionRequired,false);assert.equal(context.body.canOperateDirect,true);
    await q('UPDATE organizations SET cash_module_enabled=true WHERE id=$1',[f.tenantId]);
    const enabled=await http('/cash/denominations?currency=DOP');
    assert.equal(enabled.status,200);assert.ok(Array.isArray(enabled.body));assert.ok(enabled.body.length>0);
    await q('UPDATE organizations SET cash_module_enabled=false WHERE id=$1',[f.tenantId]);
  });
  await t.test('physical CASH with valid session and actual tender reconciles payment, inventory, receipt and accounting',async()=>{
    await q('UPDATE organizations SET cash_module_enabled=true WHERE id=$1',[f.tenantId]);
    const request=(body:unknown,params:Record<string,string>={})=>fakeRequest(f,f.ownerId,{role:'OWNER',permissions:['*'],body,params});
    const session=await withBranch(f,()=>cash.openSession(request({cashRegisterId:f.registerId,idempotencyKey:randomUUID()})));
    const body={...payment,amount:50,method:'CASH',reference:undefined,cashSessionId:session.id,
      receivedDenominationLines:[note(f,'50.00',1)],idempotencyKey:randomUUID()};
    const response=await http('/payments',body);assert.equal(response.status,201,JSON.stringify(response.body));
    assert.equal((await http('/payments',body)).status,200);
    const inventory=await withBranch(f,()=>withTenant(f.tenantId,c=>expectedInventoryBySession(c,f.tenantId,session.id)));
    assert.equal(inventory.reduce((n,line)=>n+Number(line.faceValue)*line.expectedQuantity,0),50);
    const detail=await withBranch(f,()=>cash.detail(request({}, {sessionId:session.id})));
    assert.equal(Number(detail.summary.find(line=>line.code==='CASH')?.expectedAmount),50);
    const facts=(await q(`SELECT p.cash_session_id,p.cash_link_status,
      (SELECT snapshot->>'amount' FROM payment_receipts WHERE tenant_id=p.tenant_id AND payment_id=p.id) receipt,
      (SELECT count(*)::int FROM accounting_events WHERE tenant_id=p.tenant_id AND source_id=p.id AND status='POSTED') posted
      FROM payments p WHERE p.id=$1`,[response.body.id])).rows[0];
    assert.equal(facts.cash_session_id,session.id);assert.equal(Number(facts.receipt),50);assert.ok(facts.posted>0);
    await withBranch(f,()=>withTenant(f.tenantId,c=>assertPaymentJournal(c,f.tenantId,String(response.body.id),50)));
    assert.equal(Number((await snapshot()).balance),50);
    await withBranch(f,()=>cash.submit(request({declarations:[{method:'CASH',declaredAmount:50,
      denominationLines:[note(f,'50.00',1)]}],idempotencyKey:randomUUID()},{sessionId:session.id})));
  });
  await t.test('dump --no-owner/--no-privileges; reapply canonical grants; restored runtime locks periods safely',async()=>{
    const work=process.env.PAYMENT_TEST_WORK!;
    const dump=resolve(work,'runtime.backup');
    execFileSync('pg_dump',[process.env.PAYMENT_TEST_ADMIN_URL!,'-Fc','-f',dump],{stdio:'pipe'});
    const restored=process.env.PAYMENT_TEST_MIGRATOR_URL!.replace('/algocredito_test','/payment_restore_test');
    execFileSync('pg_restore',['--exit-on-error','--no-owner','--no-privileges',`--dbname=${restored}`,dump],{stdio:'pipe'});
    sqlFile(restored,privileges);
    const runtime=new pg.Client({connectionString:process.env.DATABASE_URL!.replace('/algocredito_test','/payment_restore_test')});
    await runtime.connect();
    try {
      await runtime.query("SELECT set_config('app.tenant_id',$1,false)",[f.tenantId]);
      assert.equal((await runtime.query('SELECT count(*)::int n FROM payments')).rows[0].n,2);
      assert.equal((await runtime.query('SELECT count(*)::int n FROM accounting_period_for_date_124($1,current_date)',[f.tenantId])).rows[0].n,1);
      for(const statement of ['UPDATE accounting_periods SET period_start=period_start','DELETE FROM accounting_periods',
        'UPDATE audit_logs SET action=action','DELETE FROM audit_logs','TRUNCATE audit_logs'])
        await assert.rejects(runtime.query(statement),(error:unknown)=>(error as {code?:string}).code==='42501');
    } finally {await runtime.end();}
    // A separate process uses the actual application pool against the restored
    // database, so this proves HTTP persistence after restore, not just a grant.
    execFileSync(process.execPath,['--import','tsx','--test','test/helpers/payment-runtime-permissions.ts'],{
      cwd:process.cwd(),stdio:'pipe',env:{...process.env,
        DATABASE_URL:process.env.DATABASE_URL!.replace('/algocredito_test','/payment_restore_test'),
        PAYMENT_TEST_RESTORED_FIXTURE:JSON.stringify({fixture:f,loanId})}
    });
  });
  await t.test('canonical period close still works; a payment in CLOSED is rejected and rolls back',async()=>{
    const period=(await q('SELECT id FROM accounting_periods WHERE tenant_id=$1 ORDER BY period_start DESC LIMIT 1',[f.tenantId])).rows[0];
    const closed=await withBranch(f,()=>closePeriod(fakeRequest(f,f.ownerId,{role:'OWNER',permissions:['*'],
      params:{periodId:period.id},body:{reason:'Isolated permission regression close'}}))) as {status:string};
    assert.equal(closed.status,'CLOSED');
    const before=await snapshot();
    const result=await http('/payments',{...payment,amount:25,idempotencyKey:randomUUID()});
    assert.equal(result.status,409,JSON.stringify(result.body));assert.equal(result.body.code,'ACCOUNTING_PERIOD_CLOSED');
    assert.deepEqual(await snapshot(),before);
  });
});
