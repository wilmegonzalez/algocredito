import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import type { Request, Response } from 'express';
import express from 'express';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { seedCashTenant, fakeRequest, withBranch, type CashFixture } from './helpers/cash-fixture.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import { makeBusinessOfficer } from './helpers/business-officer.js';

/** Actual read handlers, persisted facts, and FORCE RLS. The separate runtime
 * runner seeds as administrator and executes these same reads as non-owner. */
test('PostgreSQL: dashboard accuracy, privacy and scope', {
  skip: process.env.RUN_POSTGRES_TESTS !== '1'
}, async t => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const { getDashboard } = await import('../src/modules/dashboard/dashboard.service.js');
  const home = await import('../src/modules/dashboard/home.service.js');
  const functions = await import('../src/modules/users/operational-functions.repository.js');
  const reports = await import('../src/modules/reports/reports.repository.js');
  const adminPool = process.env.DASHBOARD_TEST_ADMIN_URL
    ? new pg.Pool({ connectionString: process.env.DASHBOARD_TEST_ADMIN_URL }) : pool;
  const setup = await adminPool.connect();
  const a = await seedCashTenant(setup, { label: 'DashboardA' });
  const b = await seedCashTenant(setup, { label: 'DashboardB' });
  t.after(async () => {
    const cleanup = await adminPool.connect();
    try {
      // The separated runtime runner destroys its entire disposable cluster.
      // Do not weaken protected ownership/maintenance guards for cleanup.
      if (adminPool === pool) for (const f of [a,b]) await purgeTenant(cleanup,f.tenantId);
      if (adminPool === pool) await cleanup.query('DELETE FROM users WHERE id=ANY($1::uuid[])',[[a,b].flatMap(f=>[f.ownerId,f.officerId,f.cashierId])]);
    } finally { cleanup.release(); await pool.end(); if(adminPool!==pool) await adminPool.end(); }
  });
  const today = (await setup.query(`SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo')::date::text AS day`)).rows[0].day as string;
  const monthStart = `${today.slice(0, 7)}-01`;
  const sharedClient = randomUUID();
  const loans: Record<string, string> = {};
  const otherBranch = randomUUID();
  try {
    await setup.query(`SELECT set_config('app.tenant_id',$1,false)`, [a.tenantId]);
    await makeBusinessOfficer(setup, { tenantId: a.tenantId, userId: a.officerId, assignedBy: a.ownerId });
    await makeBusinessOfficer(setup, { tenantId: a.tenantId, userId: a.cashierId, assignedBy: a.ownerId });
    await setup.query(`INSERT INTO branches(id,tenant_id,code,name,timezone) VALUES ($1,$2,'SECOND','Second branch','America/Santo_Domingo')`, [otherBranch, a.tenantId]);
    await setup.query(`INSERT INTO user_branch_assignments(tenant_id,user_id,branch_id) VALUES ($1,$2,$3)`,[a.tenantId,a.officerId,otherBranch]);
    await setup.query(`INSERT INTO clients(id,tenant_id,first_name,last_name,phone,created_by,reviewed_by,reviewed_at,
      approval_status,status,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id,assigned_to)
      VALUES ($1,$2,'Synthetic','Shared','8095550199',$3,$3,CURRENT_TIMESTAMP,'APPROVED','ACTIVE',$4,'{}',$5,$5,$6)`,
    [sharedClient, a.tenantId, a.ownerId, a.policyVersionId, a.branchId, a.cashierId]);
    for (const [key, currency, status, branch, assignee] of [
      ['dop','DOP','ACTIVE',a.branchId,a.officerId], ['usd','USD','ACTIVE',a.branchId,a.officerId],
      ['other','DOP','ACTIVE',a.branchId,a.cashierId], ['branch','DOP','ACTIVE',otherBranch,a.officerId],
      ['default','DOP','DEFAULTED',a.branchId,a.officerId], ['paid','DOP','PAID',a.branchId,a.officerId],
      ['approved','DOP','READY_FOR_DISBURSEMENT',a.branchId,a.officerId], ['canceled','DOP','CANCELED',a.branchId,a.officerId]
    ]) {
      const id = loans[key] = randomUUID();
      await setup.query(`INSERT INTO loans(id,tenant_id,client_id,loan_number,currency,principal,annual_interest_rate,
        installment_count,frequency,planned_first_payment_date,total_interest,total_payable,status,created_by,
        policy_version_id,policy_snapshot,product_snapshot,origin_branch_id,servicing_branch_id,assigned_to)
        VALUES ($1,$2,$3,$4,$5,1000,12,2,'MONTHLY',$6::date,100,1100,$7,$8,$9,'{}','{}',$10,$10,$11)`,
      [id,a.tenantId,sharedClient,`DASH-${key}-${id.slice(0,8)}`,currency,today,status,a.ownerId,a.policyVersionId,branch,assignee]);
      await setup.query(`INSERT INTO installments(tenant_id,loan_id,installment_number,due_date,principal_amount,
        interest_amount,total_amount,paid_amount,balance_after,status,is_active)
        VALUES ($1,$2,1,$3::date-1,500,50,550,$4,500,$5,true),
               ($1,$2,2,$3::date+30,500,50,550,0,0,'PENDING',true)`,
      [a.tenantId,id,today,key === 'dop' ? 100 : key === 'paid' ? 550 : 0,key === 'dop' ? 'PARTIAL' : key === 'paid' ? 'PAID' : 'PENDING']);
      if (['ACTIVE','DEFAULTED','PAID'].includes(status)) {
        await setup.query(`INSERT INTO loan_disbursements(tenant_id,loan_id,idempotency_key,request_hash,operational_date,
          disbursed_by,method,origin,amount,currency,status) VALUES ($1,$2,$3,repeat('a',64),$4::date-30,$5,
          'TRANSFER','REAL_DISBURSEMENT',1000,$6,'CONFIRMED')`, [a.tenantId,id,randomUUID(),today,a.ownerId,currency]);
      }
    }
    const payment = randomUUID();
    await setup.query(`INSERT INTO payments(id,tenant_id,loan_id,receipt_number,currency,amount,payment_date,method,
      payment_type,received_by,status,operational_date,balance_before,balance_after,recorded_by,payment_channel,cash_link_status,synchronized_at)
      VALUES ($1,$2,$3,$4,'DOP',110,$5::date::timestamp AT TIME ZONE 'America/Santo_Domingo','TRANSFER',
      'INSTALLMENT',$6,'CONFIRMED',$5::date,1100,1000,$6,'IN_PERSON','LEGACY_UNLINKED',CURRENT_TIMESTAMP)`,[payment,a.tenantId,loans.dop,`DASH-${payment.slice(0,20)}`,today,a.ownerId]);
    const installment = (await setup.query(`SELECT id FROM installments WHERE tenant_id=$1 AND loan_id=$2 AND installment_number=1`,[a.tenantId,loans.dop])).rows[0].id;
    // Two allocations deliberately test fanout; late fees are outside schedule.
    await setup.query(`INSERT INTO payment_allocations(tenant_id,payment_id,installment_id,principal_amount,interest_amount,late_fee_amount,amount)
      VALUES ($1,$2,$3,40,5,5,50),($1,$2,$3,50,5,5,60)`,[a.tenantId,payment,installment]);
    for (const [currency, loan, amount, status, instant] of [
      ['USD',loans.usd,20,'CONFIRMED',`${today}T12:00:00Z`],
      ['DOP',loans.dop,999,'VOIDED',`${today}T12:00:00Z`],
      ['DOP',loans.other,30,'CONFIRMED',`${today}T12:00:00Z`],
      ['DOP',loans.dop,7,'CONFIRMED',`${monthStart}T03:59:59Z`]
    ]) {
      const id = randomUUID();
      await setup.query(`INSERT INTO payments(id,tenant_id,loan_id,receipt_number,currency,amount,payment_date,method,
        payment_type,received_by,status,operational_date,balance_before,balance_after,recorded_by,voided_at,voided_by,void_reason,payment_channel,cash_link_status,synchronized_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7::timestamptz,'TRANSFER','INSTALLMENT',$8,$9,
        ($7::timestamptz AT TIME ZONE 'America/Santo_Domingo')::date,1100,1000,$8,$10::timestamptz,$11::uuid,$12,'IN_PERSON','LEGACY_UNLINKED',CURRENT_TIMESTAMP)`,
      [id,a.tenantId,loan,`DASH-${id.slice(0,20)}`,currency,amount,instant,a.ownerId,status,status==='VOIDED'?instant:null,status==='VOIDED'?a.ownerId:null,status==='VOIDED'?'Synthetic reversal':null]);
    }
    await functions.assign(setup, { tenantId:a.tenantId,userId:a.officerId,functionCode:'BUSINESS_OFFICER',
      effectiveFrom:monthStart,reason:'Dashboard fixture',actorId:a.ownerId });
    await setup.query(`INSERT INTO payment_promises(tenant_id,loan_id,client_id,promised_amount,promised_date,status,recorded_by,servicing_branch_id)
      VALUES ($1,$2,$3,100,$4::date,'OPEN',$5,$6)`,[a.tenantId,loans.dop,sharedClient,today,a.ownerId,a.branchId]);
  } finally { setup.release(); }
  type Data = { operationalDate:string; metrics:Record<string,number|Array<{currency:string;amount:number}>>;
    dueToday:Array<{loanId:string;clientName:string}>; recentLoans:Array<{id:string;clientName:string}>;
    monthlyCollections:Array<{amount:number}> };
  async function dashboard(f:CashFixture=a, permissions=['*'], userId=f.ownerId) {
    const req = Object.assign(fakeRequest(f,userId,{permissions}), {query:{}}) as Request;
    let result:Data | undefined; let failure:unknown;
    await withBranch(f,async()=>{ await getDashboard(req,{json:(data:Data)=>{result=data;}} as Response,error=>{failure=error;}); });
    if(failure) throw failure;
    assert.ok(result); return result;
  }
  const basePermissions = ['dashboard.view','loans.view','collections.view','payments.view'];
  const scoped = [...basePermissions,'clients.view','portfolio.assigned'];
  const amount=(d:Data, key:string,currency:string)=> (d.metrics[key] as Array<{currency:string;amount:number}>).find(r=>r.currency===currency)?.amount??0;
  const own = () => dashboard(a,scoped,a.officerId);
  await t.test('HTTP dashboard route independently denies missing/revoked dashboard permission',async()=>{
    const { dashboardRouter }=await import('../src/modules/dashboard/dashboard.routes.js');
    const app=express();app.use((req,_res,next)=>{Object.assign(req,fakeRequest(a,a.ownerId,{permissions:[]}));next();});
    app.use('/api',dashboardRouter);const server=app.listen(0,'127.0.0.1');await once(server,'listening');
    try { const response=await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/dashboard`);
      assert.equal(response.status,403);assert.equal((await response.json()).code,'PERMISSION_DENIED');
    } finally {server.close();await once(server,'close');}
  });
  await t.test('D14-01: dashboard.view does not grant identifiable loan/customer detail',async()=>{
    const d=await dashboard(a,['dashboard.view']); assert.deepEqual(d.dueToday,[]); assert.deepEqual(d.recentLoans,[]);
  });
  await t.test('D14-01: domain permission without clients.view does not reveal PII',async()=>{
    const d=await dashboard(a,basePermissions); assert.deepEqual(d.dueToday,[]); assert.deepEqual(d.recentLoans,[]);
  });
  await t.test('D14-01: clients.view alone does not grant loan detail',async()=>{
    const d=await dashboard(a,['dashboard.view','clients.view']); assert.deepEqual(d.dueToday,[]); assert.deepEqual(d.recentLoans,[]);
  });
  await t.test('D14-01: authorized detail remains available',async()=>{
    const d=await own(); assert.ok(d.dueToday.length>0); assert.ok(d.recentLoans.length>0);
  });
  await t.test('tenant isolation including aggregates and rankings',async()=>{
    const d=await dashboard(b); assert.equal(d.metrics.activeLoans,0); assert.deepEqual(d.recentLoans,[]); assert.deepEqual(d.dueToday,[]);
  });
  await t.test('restricted branch applies to aggregates and detail',async()=>{
    const restricted={...a,branchContext:{...a.branchContext,mode:'BRANCH' as const,branchId:a.branchId,canViewAll:false,allowedBranchIds:[a.branchId]}};
    const d=await dashboard(restricted,scoped,a.officerId); assert.equal(d.metrics.activeLoans,2);
    assert.ok(d.recentLoans.every(r=>r.id!==loans.branch));
  });
  await t.test('shared customer never broadens assigned loan scope',async()=>{
    const d=await own(); assert.equal(d.metrics.activeLoans,3); assert.ok(d.recentLoans.every(r=>r.id!==loans.other));
    assert.equal(amount(d,'collectedThisMonthByCurrency','DOP'),110);
  });
  await t.test('D14-05: pending-work aggregate consumes assigned portfolio, like its drilldown',async()=>{
    const operations=await import('../src/modules/operations/operations.service.js');
    const req=Object.assign(fakeRequest(a,a.officerId,{permissions:scoped}),{query:{}}) as Request;
    const d=await withBranch(a,()=>operations.pendingWork(req));
    assert.equal(d.items.find(row=>row.code==='OVERDUE_INSTALLMENTS')?.count,4);
  });
  await t.test('confirmed cash received is counted once despite allocation fanout; void excluded',async()=>{
    const d=await dashboard(); assert.equal(amount(d,'collectedThisMonthByCurrency','DOP'),140);
  });
  await t.test('currency separation and legacy scalar is tenant currency only',async()=>{
    const d=await own(); assert.equal(amount(d,'collectedThisMonthByCurrency','USD'),20); assert.equal(d.metrics.collectedThisMonth,110);
  });
  await t.test('schedule balance reuses canonical paid amount and excludes collected late fees',async()=>{
    const d=await own(); assert.equal(amount(d,'portfolioByCurrency','DOP'),2093); assert.equal(amount(d,'portfolioByCurrency','USD'),1080);
  });
  await t.test('overdue partial, DEFAULTED live, canceled source and PAID excluded',async()=>{
    const d=await own(); assert.equal(amount(d,'overdueByCurrency','DOP'),1550); assert.equal(amount(d,'overdueByCurrency','USD'),550);
    assert.equal(d.metrics.activeLoans,3,'READY, PAID, CANCELED and DEFAULTED are not active-count population');
  });
  await t.test('organization midnight/month boundary and six-month base-currency chart',async()=>{
    const d=await own(); assert.equal(d.monthlyCollections.length,6); assert.equal(d.monthlyCollections.at(-1)?.amount,110);
    assert.equal(d.monthlyCollections.at(-2)?.amount,7);
  });
  await t.test('deterministic limited rankings',async()=>{
    const one=await own(),two=await own(); assert.deepEqual(one.recentLoans,two.recentLoans); assert.ok(one.recentLoans.length<=5); assert.ok(one.dueToday.length<=6);
  });
  await t.test('D14-02: business function alone does not grant identifiable promises',async()=>{
    const d=await withBranch(a,()=>home.getHome(fakeRequest(a,a.officerId,{permissions:['dashboard.view']}) as Request));
    assert.equal(JSON.stringify(d).includes('Synthetic Shared'),false);
  });
  await t.test('D14-02: domain without clients.view does not grant promise identity',async()=>{
    const d=await withBranch(a,()=>home.getHome(fakeRequest(a,a.officerId,{permissions:basePermissions}) as Request));
    assert.equal(JSON.stringify(d).includes('Synthetic Shared'),false);
  });
  await t.test('D14-02: assigned tasks cannot reveal another portfolio through a loan-only link',async()=>{
    const id=randomUUID();const c=await adminPool.connect();
    try {await c.query(`SELECT set_config('app.tenant_id',$1,false)`,[a.tenantId]);
      await c.query(`INSERT INTO agenda_tasks(id,tenant_id,title,loan_id,scheduled_for,assigned_to_user_id,branch_id,created_by)
        VALUES($1,$2,'Synthetic private task',$3,CURRENT_TIMESTAMP,$4,$5,$6)`,[id,a.tenantId,loans.other,a.officerId,a.branchId,a.ownerId]);
      const d=await withBranch(a,()=>home.getHome(fakeRequest(a,a.officerId,{permissions:[...scoped,'agenda.view']}) as Request));
      assert.equal(JSON.stringify(d).includes('Synthetic private task'),false);
    } finally {await c.query(`DELETE FROM agenda_tasks WHERE tenant_id=$1 AND id=$2`,[a.tenantId,id]);c.release();}
  });
  await t.test('D14-02: a loan-only task still requires customer detail permission',async()=>{
    const id=randomUUID();const c=await adminPool.connect();
    try {await c.query(`SELECT set_config('app.tenant_id',$1,false)`,[a.tenantId]);
      await c.query(`INSERT INTO agenda_tasks(id,tenant_id,title,loan_id,scheduled_for,assigned_to_user_id,branch_id,created_by)
        VALUES($1,$2,'Synthetic identity task',$3,CURRENT_TIMESTAMP,$4,$5,$6)`,[id,a.tenantId,loans.dop,a.officerId,a.branchId,a.ownerId]);
      const d=await withBranch(a,()=>home.getHome(fakeRequest(a,a.officerId,{permissions:[...basePermissions,'agenda.view']}) as Request));
      assert.equal(JSON.stringify(d).includes('Synthetic identity task'),false);
    } finally {await c.query(`DELETE FROM agenda_tasks WHERE tenant_id=$1 AND id=$2`,[a.tenantId,id]);c.release();}
  });
  await t.test('D14-02: operational cash function without cash.view grants no cash workspace',async()=>{
    const c=await adminPool.connect();try{await c.query(`SELECT set_config('app.tenant_id',$1,false)`,[a.tenantId]);
      await functions.assign(c,{tenantId:a.tenantId,userId:a.cashierId,functionCode:'CASHIER',branchId:a.branchId,effectiveFrom:monthStart,reason:'Dashboard fixture',actorId:a.ownerId});
    } finally{c.release();}
    const d=await withBranch(a,()=>home.getHome(fakeRequest(a,a.cashierId,{permissions:['dashboard.view']}) as Request));
    assert.equal(d.functionCode,'GENERAL');assert.equal('cashier' in d,false);
  });
  await t.test('permissions revoked between reads remove details immediately without cache',async()=>{
    assert.ok((await own()).recentLoans.length); assert.deepEqual((await dashboard(a,['dashboard.view'],a.officerId)).recentLoans,[]);
  });
  await t.test('D14-01: archive policy controls identifiable rows, not aggregate debt',async()=>{
    const c=await adminPool.connect(); try {await c.query(`SELECT set_config('app.tenant_id',$1,false)`,[a.tenantId]);
      await c.query(`UPDATE clients SET is_archived=true,archived_at=CURRENT_TIMESTAMP,archived_by=created_by,archive_reason='Synthetic archive' WHERE tenant_id=$1 AND id=$2`,[a.tenantId,sharedClient]);
      const d=await own(); assert.deepEqual(d.dueToday,[]); assert.deepEqual(d.recentLoans,[]);
      assert.equal(amount(d,'portfolioByCurrency','DOP'),2093);
      assert.ok((await dashboard(a,[...scoped,'clients.archive'],a.officerId)).recentLoans.length);
    } finally { await c.query(`UPDATE clients SET is_archived=false,archived_at=NULL,archived_by=NULL,archive_reason=NULL WHERE tenant_id=$1 AND id=$2`,[a.tenantId,sharedClient]);c.release(); }
  });
  await t.test('same period/scope/currency collection report reconciles exactly',async()=>{
    const d=await own(); const report=await withBranch(a,()=>withTenant(a.tenantId,c=>reports.reportData(c,a.tenantId,{
      from:monthStart,to:today,operationalDate:today,productId:'',status:'',userId:'',clientId:'',
      assignedOnly:true,currentUserId:a.officerId,clientsVisible:false,readArchivedClients:false
    })));
    for(const row of report.collections) assert.equal(amount(d,'collectedThisMonthByCurrency',row.currency),Number(row.collections));
  });
  await t.test('dashboard/home reads do not create payments, accounting, audit or closure facts',async()=>{
    const totals=()=>withBranch(a,()=>withTenant(a.tenantId,c=>c.query(`SELECT
      (SELECT count(*) FROM payments WHERE tenant_id=$1)::int AS payments,
      (SELECT count(*) FROM accounting_events WHERE tenant_id=$1)::int AS accounting,
      (SELECT count(*) FROM audit_logs WHERE tenant_id=$1)::int AS audit,
      (SELECT count(*) FROM cash_sessions WHERE tenant_id=$1)::int AS sessions,
      (SELECT count(*) FROM tenant_policy_versions WHERE tenant_id=$1)::int AS policies`,[a.tenantId])));
    const before=await totals();await Promise.all([own(),own(),withBranch(a,()=>home.getHome(fakeRequest(a,a.officerId,{permissions:scoped}) as Request))]);
    assert.deepEqual((await totals()).rows,before.rows);
  });
  await t.test('D14-04: concurrent confirmed payment cannot split card and monthly chart snapshots',async()=>{
    const {dashboardRepository}=await import('../src/modules/dashboard/dashboard.repository.js');
    const original=dashboardRepository.withTenant;
    let inserted=false;
    dashboardRepository.withTenant=(async (tenant:string,work:(c:pg.PoolClient)=>Promise<unknown>,options?:{readOnlySnapshot?:boolean})=>original.call(dashboardRepository,tenant,async client=>{
      const query=client.query.bind(client);
      const observingQuery=(async (sql:unknown,...values:unknown[])=>{
        if(typeof sql==='string' && sql.includes('WITH months AS') && !inserted){
          inserted=true;const c=await adminPool.connect();try{
            await c.query(`SELECT set_config('app.tenant_id',$1,false),set_config('app.branch_all','true',false)`,[a.tenantId]);
            const id=randomUUID();
            await c.query(`INSERT INTO payments(id,tenant_id,loan_id,receipt_number,currency,amount,payment_date,method,
              payment_type,received_by,status,operational_date,balance_before,balance_after,recorded_by,payment_channel,cash_link_status,synchronized_at)
              VALUES($1,$2,$3,$4,'DOP',1,$5::date::timestamp AT TIME ZONE 'America/Santo_Domingo','TRANSFER','INSTALLMENT',
              $6,'CONFIRMED',$5::date,1000,999,$6,'BANK','LEGACY_UNLINKED',CURRENT_TIMESTAMP)`,[id,a.tenantId,loans.dop,`DASH-${id.slice(0,20)}`,today,a.ownerId]);
          }finally{c.release();}
        }
        return Reflect.apply(query,client,[sql,...values]);
      }) as typeof client.query;
      return work(Object.create(client,{query:{value:observingQuery}}) as pg.PoolClient);
    },options)) as typeof dashboardRepository.withTenant;
    try {const d=await own();assert.equal(inserted,true);assert.equal(amount(d,'collectedThisMonthByCurrency','DOP'),d.monthlyCollections.at(-1)?.amount);
    } finally{dashboardRepository.withTenant=original;}
    const fresh=await own();assert.equal(amount(fresh,'collectedThisMonthByCurrency','DOP'),111);
  });
  await t.test('role identity and FORCE RLS are reported; runtime runner proves non-owner',async()=>{
    const identity=await pool.query(`SELECT current_user,r.rolsuper,r.rolbypassrls,(SELECT relowner::regrole::text FROM pg_class WHERE oid='loans'::regclass) AS owner,
      (SELECT relforcerowsecurity FROM pg_class WHERE oid='loans'::regclass) AS force FROM pg_roles r WHERE rolname=current_user`);
    assert.equal(identity.rows[0].rolsuper,false);assert.equal(identity.rows[0].rolbypassrls,false);assert.equal(identity.rows[0].force,true);
    if(adminPool!==pool) assert.notEqual(identity.rows[0].current_user,identity.rows[0].owner);
    console.log('DASHBOARD DB IDENTITY',JSON.stringify(identity.rows[0]));
  });
});
