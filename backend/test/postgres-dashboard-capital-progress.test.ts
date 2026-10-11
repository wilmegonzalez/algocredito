import assert from 'node:assert/strict';
import test from 'node:test';
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import type { Request, Response, RequestHandler } from 'express';
import type { SessionUser } from '../src/shared/types.js';
import { pool, withTenant } from '../src/core/database/database.js';
import { seedCashTenant, fakeRequest, withBranch, type CashFixture } from './helpers/cash-fixture.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import { makeBusinessOfficer } from './helpers/business-officer.js';
import { currentTenantPolicy } from '../src/core/policies/tenant-policy.service.js';
import { postLoanDisbursement } from '../src/modules/loans/loans.service.js';
import { generateSchedule } from '../src/modules/loans/amortization.service.js';
import { postPayments } from '../src/modules/payments/payment-registration.service.js';
import { postPaymentVoid } from '../src/modules/payments/payment-void.service.js';
import { loanSnapshot } from '../src/modules/accounting/loan-accounting.repository.js';
import { getDashboard } from '../src/modules/dashboard/dashboard.service.js';
import { postLoanWorkout, postWorkoutReview, postWorkoutApply } from '../src/modules/workouts/workouts.service.js';
import { postInterestRateChange } from '../src/modules/loans/interest-rate-change.service.js';
import { moneyToMinor, minorToMoneyText, minorToMoneyNumber } from '../src/shared/money.js';

type TestRequest = Request & { auth: Pick<SessionUser, 'tenantId' | 'userId' | 'role' | 'permissions'> };

interface Progress { originalPrincipal: string; amortizedPrincipal: string; percentage: number | null; state: string }
interface Recent { id: string; status: string; capitalRepayment?: Progress; amountPaid: number; totalPayable: number }
interface Dashboard { recentLoans: Recent[] }

test('PostgreSQL Audit14.1: Dashboard consumes confirmed principal authorities', {
  skip: process.env.RUN_POSTGRES_TESTS !== '1'
}, async t => {
  const adminPool = process.env.DASHBOARD_TEST_ADMIN_URL
    ? new pg.Pool({ connectionString: process.env.DASHBOARD_TEST_ADMIN_URL }) : pool;
  const fixtures: CashFixture[] = [];
  t.after(async () => {
    const c = await pool.connect();
    try {
      // The runtime runner destroys its whole disposable cluster.
      if (adminPool === pool) for (const f of fixtures) await purgeTenant(c, f.tenantId);
      if (adminPool === pool) await c.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [fixtures.flatMap(f => [f.ownerId, f.officerId, f.cashierId])]);
    } finally { c.release(); await pool.end(); if (adminPool !== pool) await adminPool.end(); }
  });
  const q = (f: CashFixture, sql: string, values: unknown[] = []) => withBranch(f, () => withTenant(f.tenantId, c => c.query(sql, values)));
  function req(f: CashFixture, body: unknown = {}, params: Record<string, string> = {}, key?: string) {
    const r = fakeRequest(f, f.ownerId, { role: 'OWNER', permissions: ['*'], body, params }) as TestRequest;
    r.query = {}; r.headers = {};
    r.get = ((name: string) => name.toLowerCase() === 'idempotency-key' ? key : undefined) as Request['get'];
    return r;
  }
  async function invoke<T>(f: CashFixture, handler: RequestHandler, r: Request): Promise<T> {
    let body: T | undefined; let error: unknown; let status = 200;
    await withBranch(f, async () => { await handler(r, { status(value: number) { status = value; return this; }, json(value: T) { body = value; return this; } } as Response, e => { error = e; }); });
    if (error) throw error;
    assert.ok(body); assert.ok(status < 300, JSON.stringify(body)); return body;
  }
  async function fixture(label: string) {
    const c = await adminPool.connect();
    try {
      const f = await seedCashTenant(c, { label }); fixtures.push(f);
      await currentTenantPolicy(c, f.tenantId);
      await makeBusinessOfficer(c, { tenantId: f.tenantId, userId: f.officerId, assignedBy: f.ownerId });
      await c.query(`INSERT INTO subscriptions(tenant_id,plan_id,status,trial_ends_at)
        SELECT $1,id,'TRIALING',now()+interval '14 days' FROM plans WHERE code='ESSENTIAL'`, [f.tenantId]);
      await c.query(`UPDATE organizations SET require_identity_document_for_disbursement=false,
        require_signed_contract_for_disbursement=false,require_signed_contract_copy_for_disbursement=false WHERE id=$1`, [f.tenantId]);
      return f;
    } finally { c.release(); }
  }
  const a = await fixture('CapitalProgressA'); const b = await fixture('CapitalProgressB');
  const today = (await q(a, `SELECT (now() AT TIME ZONE timezone)::date::text AS day FROM organizations WHERE id=$1`, [a.tenantId])).rows[0].day as string;
  const firstDate = (await q(a, `SELECT ($1::date+35)::text AS day`, [today])).rows[0].day as string;
  async function loan(principal = 100000, rate = 0, disburse = true) {
    const customer = randomUUID(); const id = randomUUID();
    await q(a, `INSERT INTO clients(id,tenant_id,first_name,last_name,phone,created_by,reviewed_by,reviewed_at,
      approval_status,status,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
      VALUES($1,$2,'Synthetic','Capital','8095550100',$3,$3,now(),'APPROVED','ACTIVE',$4,'{}',$5,$5)`, [customer,a.tenantId,a.ownerId,a.policyVersionId,a.branchId]);
    const schedule = generateSchedule({principal,annualRate:rate,installments:4,frequency:'MONTHLY',firstPaymentDate:firstDate});
    const total = schedule.reduce((v,i)=>v+moneyToMinor(i.totalAmount),0n);
    const interest = schedule.reduce((v,i)=>v+moneyToMinor(i.interestAmount),0n);
    await q(a, `INSERT INTO loans(id,tenant_id,client_id,loan_number,principal,currency,annual_interest_rate,
      installment_count,frequency,planned_first_payment_date,total_interest,total_payable,status,created_by,
      approved_by,approved_at,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id,assigned_to)
      VALUES($1,$2,$3,$4,$5,'DOP',$6,4,'MONTHLY',$7,$8,$9,'READY_FOR_DISBURSEMENT',$10,$10,now(),$11,'{}',$12,$12,$13)`,
    [id,a.tenantId,customer,`CP-${id.slice(0,20)}`,principal,rate,firstDate,minorToMoneyText(interest),minorToMoneyText(total),a.ownerId,a.policyVersionId,a.branchId,a.officerId]);
    if(disburse) await invoke(a,postLoanDisbursement,req(a,{expectedLoanId:id,method:'TRANSFER',reason:'Isolated Dashboard test'},{id},randomUUID()));
    return id;
  }
  const dashboard = (f=a, r=req(f)) => invoke<Dashboard>(f,getDashboard,r);
  async function read(id: string) {
    const data = await dashboard(); const row = data.recentLoans.find(l=>l.id===id);
    assert.ok(row, 'fixture is among the five most recent loans');
    assert.ok(row.capitalRepayment, 'backend must provide capital progress');
    const official = await withBranch(a,()=>withTenant(a.tenantId,c=>loanSnapshot(c,a.tenantId,id,false)));
    assert.ok(official);
    assert.equal(row.capitalRepayment.originalPrincipal,minorToMoneyText(official.principalMinor));
    assert.equal(row.capitalRepayment.amortizedPrincipal,minorToMoneyText(official.principalPaidMinor));
    return row.capitalRepayment;
  }
  const pay = (id: string, amount: number, extra: Record<string,unknown> = {}) => invoke<{id:string}>(a,postPayments,req(a,{
    loanId:id,amount,method:'TRANSFER',reference:'CP-BANK',paymentType:'INSTALLMENT',collectorIsRecorder:true,
    idempotencyKey:randomUUID(),...extra
  }));

  await t.test('01: disbursed original principal, no payments = 0%',async()=>{const id=await loan();assert.equal((await read(id)).percentage,0);});
  await t.test('02: 100,000 original / 25,000 officially amortized = 25%',async()=>{const id=await loan();await pay(id,25000);assert.equal((await read(id)).percentage,25);});
  await t.test('03: mixed payment uses principal only; interest-only partial does not advance',async()=>{
    const id=await loan(100000,12);
    const interest = (await q(a,'SELECT interest_amount::text AS n FROM installments WHERE loan_id=$1 ORDER BY installment_number LIMIT 1',[id])).rows[0].n as string;
    const first=moneyToMinor(interest)/2n;
    await pay(id,minorToMoneyNumber(first));assert.equal((await read(id)).percentage,0);
    await pay(id,minorToMoneyNumber(moneyToMinor(interest)-first+1000000n));
    assert.equal((await read(id)).percentage,10);
  });
  await t.test('04/15: REDUCE_TERM and REDUCE_PAYMENT include loan-level principal allocations',async()=>{
    for(const principalStrategy of ['REDUCE_TERM','REDUCE_PAYMENT']) {
      const id=await loan(100000,12);await pay(id,25000,{paymentType:'PRINCIPAL',principalStrategy});
      assert.equal((await read(id)).percentage,25);
      assert.equal((await q(a,'SELECT principal::text AS n FROM loans WHERE id=$1',[id])).rows[0].n,'100000.00');
    }
  });
  await t.test('05: executed reversal removes principal; receipt/payment history remains',async()=>{
    const id=await loan();const p=await pay(id,25000);assert.equal((await read(id)).percentage,25);
    await invoke(a,postPaymentVoid,req(a,{reason:'Isolated capital reversal'},{id:p.id}));
    assert.equal((await read(id)).percentage,0);
    assert.equal((await q(a,'SELECT status FROM payments WHERE id=$1',[p.id])).rows[0].status,'VOIDED');
  });
  await t.test('06: actual full repayment gives 100%',async()=>{const id=await loan();await pay(id,100000);assert.equal((await read(id)).percentage,100);});
  await t.test('08: approved, not disbursed is unavailable, not fictitious zero',async()=>{const id=await loan(100000,0,false);const p=await read(id);assert.equal(p.state,'UNDISBURSED');assert.equal(p.percentage,null);});
  await t.test('09: another tenant cannot see principal or progress',async()=>{const id=await loan();assert.ok(!(await dashboard(b)).recentLoans.some(l=>l.id===id));});
  await t.test('10: portfolio scope does not broaden through the customer',async()=>{
    const id=await loan();const r=req(a);r.auth={tenantId:a.tenantId,userId:a.cashierId,role:'CUSTOM',permissions:['dashboard.view','clients.view','loans.view','portfolio.assigned']};
    assert.ok(!(await dashboard(a,r)).recentLoans.some(l=>l.id===id));
    r.auth.userId=a.officerId;assert.ok((await dashboard(a,r)).recentLoans.some(l=>l.id===id));
  });
  await t.test('branch RLS excludes the loan and its derived amounts',async()=>{
    const id=await loan(); const branch=randomUUID();
    await q(a,`INSERT INTO branches(id,tenant_id,code,name,timezone) VALUES($1,$2,'CP-OTHER','Other test branch','America/Santo_Domingo')`,[branch,a.tenantId]);
    const restricted={...a,branchContext:{...a.branchContext,mode:'BRANCH' as const,branchId:branch,canViewAll:false,allowedBranchIds:[branch]}};
    assert.ok(!(await dashboard(restricted)).recentLoans.some(l=>l.id===id));
  });
  await t.test('new draft has no amortization base until disbursement',async()=>{
    const id=await loan(100000,0,false);
    await q(a,"UPDATE loans SET status='DRAFT' WHERE id=$1",[id]);
    assert.equal((await read(id)).percentage,null);
  });
  await t.test('11: rate revision preserves original base and previously paid principal',async()=>{
    const id=await loan(100000,12);await pay(id,25000,{paymentType:'PRINCIPAL',principalStrategy:'REDUCE_PAYMENT'});
    await invoke(a,postInterestRateChange,req(a,{annualInterestRate:10,effectiveFrom:today,idempotencyKey:randomUUID(),reason:'Isolated rate revision'},{id}));
    assert.equal((await read(id)).percentage,25);
  });
  await t.test('14: decimal money remains exact; 99.6% is not shown as complete',async()=>{
    const id=await loan(1000.05);await pay(id,996.05);const p=await read(id);assert.equal(p.percentage,99.6000);assert.notEqual(p.percentage,100);
  });
  for(const workoutType of ['RESTRUCTURING','REFINANCING']) await t.test(`13: ${workoutType} closure is not principal repayment`,async()=>{
    const id=await loan();await pay(id,25000);
    const w=await invoke<{id:string}>(a,postLoanWorkout,req(a,{workoutType,proposedPrincipal:75000,annualInterestRate:12,installmentCount:4,
      frequency:'MONTHLY',firstPaymentDate:firstDate,reason:'Isolated capital progress workout',idempotencyKey:randomUUID()},{loanId:id}));
    const file=randomUUID(),document=randomUUID();
    await q(a,`INSERT INTO stored_files(id,tenant_id,storage_key,original_name,mime_type,extension,byte_size,sha256,malware_scan_status,created_by)
      VALUES($1,$2,$3,'addendum.pdf','application/pdf','pdf',10,repeat('a',64),'SKIPPED_DEVELOPMENT',$4)`,[file,a.tenantId,`test/${file}`,a.ownerId]);
    await q(a,`INSERT INTO loan_supporting_documents(id,tenant_id,loan_id,file_id,document_type,title,version,signature_status,integrity_sha256,uploaded_by)
      VALUES($1,$2,$3,$4,'ADDENDUM','Signed fixture',1,'SIGNED',repeat('a',64),$5)`,[document,a.tenantId,id,file,a.ownerId]);
    const review=req(a,{action:'APPROVE',reason:'Signed fixture approval',signedDocumentId:document},{id:w.id});
    review.auth!.userId=a.officerId; review.auth!.role='CUSTOM';
    await invoke(a,postWorkoutReview,review);
    const applied=await invoke<{resultingLoanId:string}>(a,postWorkoutApply,req(a,{expectedWorkoutId:w.id},{id:w.id},randomUUID()));
    assert.equal((await read(id)).percentage,25,'source CLOSED/CANCELED must not become 100%');
    const next=(await q(a,'SELECT resulting_loan_id AS id FROM loan_workouts WHERE id=$1',[w.id])).rows[0].id as string;
    assert.equal(applied.resultingLoanId,next);const p=await read(next);assert.equal(p.originalPrincipal,'75000.00');assert.equal(p.percentage,0);
  });
});
