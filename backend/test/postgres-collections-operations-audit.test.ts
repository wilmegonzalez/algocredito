import { officerPortfolio } from '../src/modules/dashboard/home.repository.js';
import { entityTimeline } from '../src/modules/timeline/timeline.service.js';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import type { Request, RequestHandler, Response } from 'express';
import { closeDatabase } from '../src/core/database/database.js';
import { runWithBranchContext } from '../src/core/database/branch-request-context.js';
import * as collections from '../src/modules/collections/collections.service.js';
import { getLoans } from '../src/modules/loans/loans.service.js';
import { exportCsv, getHistory as assignmentHistory } from '../src/modules/portfolio-management/portfolio-management.service.js';
import { getHistory } from '../src/modules/portfolio-aging/portfolio-aging.service.js';
import { captureSnapshot, ensureDefaultBuckets } from '../src/modules/portfolio-aging/portfolio-aging.repository.js';
import { exportsRepository, exportRows } from '../src/modules/exports/exports.repository.js';
import { postPayments } from '../src/modules/payments/payment-registration.service.js';
import { insertAssignment } from '../src/modules/business-officers/business-officers.repository.js';
import { seedCashTenant, withBranch, type CashFixture } from './helpers/cash-fixture.js';
import { purgeTenant } from './helpers/purge-tenant.js';

const enabled = process.env.RUN_POSTGRES_TESTS === '1';
const permissions = ['collections.view','collections.create','reports.view','portfolio.assigned'];
interface Page { items: { id: string; loanNumber: string }[]; pagination: { total: number } }
interface History { actions: { id: string; notes: string }[]; promises: { id: string }[]; agreements: { id: string }[] }
function request(f: CashFixture, perms: string[], loanId = '', body: unknown = {}, query = {}): Request {
  return {auth:{tenantId:f.tenantId,userId:perms.includes('*')?f.ownerId:f.officerId,role:'CUSTOM',roleCode:'CUSTOM',permissions:perms},
    params:{loanId},body,query,get:()=>undefined,branchContext:f.branchContext} as unknown as Request;
}
async function call<T>(handler: RequestHandler, req: Request): Promise<{status:number;body:T}> {
  return new Promise((resolve,reject)=>{
    let status=200;
    const res={status:(value:number)=>{status=value;return res;},json:(body:T)=>resolve({status,body})} as unknown as Response;
    void handler(req,res,reject);
  });
}

test('collections operations: financial authorities, negative scope, promises, exports and history', {skip:!enabled}, async t=>{
  const pool=new pg.Pool({connectionString:process.env.APP_TEST_DATABASE_URL ?? process.env.DATABASE_URL});
  const db=await pool.connect();let fixture:CashFixture|undefined;
  try {
    const f=await seedCashTenant(db,{label:'collections-operations'});fixture=f;
    for(const officerUserId of [f.officerId,f.cashierId]) await insertAssignment(db,{tenantId:f.tenantId,officerUserId,
      reason:'Fixture de cartera',effectiveFrom:null,effectiveUntil:null,assignedBy:f.ownerId});
    const customer=randomUUID();
    await db.query(`INSERT INTO clients (id,tenant_id,client_code,first_name,last_name,phone,status,approval_status,
      created_by,assigned_to,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
      VALUES ($1,$2,$3,'Cliente','Compartido','8095550101','ACTIVE','APPROVED',$4,$5,$6,'{}',$7,$7)`,
      [customer,f.tenantId,`CLI-${customer.slice(0,8)}`,f.ownerId,f.officerId,f.policyVersionId,f.branchId]);
    const visible=randomUUID(),hidden=randomUUID(),current=randomUUID(),formal=randomUUID(),closed=randomUUID();
    for(const [id,actor,status,days] of [[visible,f.officerId,'ACTIVE',-10],[hidden,f.cashierId,'ACTIVE',-40],
      [current,f.officerId,'ACTIVE',30],[formal,f.officerId,'DEFAULTED',30],[closed,f.officerId,'CANCELED',-15]] as const) {
      await db.query(`INSERT INTO loans (id,tenant_id,client_id,loan_number,currency,principal,annual_interest_rate,
        installment_count,frequency,planned_first_payment_date,total_interest,total_payable,status,created_by,assigned_to,
        policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
        VALUES ($1,$2,$3,$4,'DOP',100,0,1,'MONTHLY',(CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo')::date+$5::int,
        0,100,$6,$7,$8,$9,'{}',$10,$10)`,[id,f.tenantId,customer,`PRE-${id.slice(0,8)}`,days,status,f.ownerId,actor,f.policyVersionId,f.branchId]);
      await db.query(`INSERT INTO installments (tenant_id,loan_id,installment_number,due_date,principal_amount,interest_amount,total_amount,paid_amount,balance_after,status)
        VALUES ($1,$2,1,(CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo')::date+$3::int,100,0,100,0,0,'PENDING')`,[f.tenantId,id,days]);
      await db.query(`INSERT INTO loan_disbursements (tenant_id,loan_id,idempotency_key,request_hash,operational_date,disbursed_by,status)
        VALUES ($1,$2,$3,repeat('a',64),(CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo')::date-60,$4,'CONFIRMED')`,[f.tenantId,id,randomUUID(),f.ownerId]);
    }
    const date=(await db.query(`SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'America/Santo_Domingo')::date::text date`)).rows[0].date as string;
    const invoke=<T>(handler:RequestHandler,perms=permissions,loanId='',body:unknown={},query={})=>
      withBranch(f,()=>call<T>(handler,request(f,perms,loanId,body,query)));
    await t.test('TODAY usa fecha empresarial y encuentra cuota de hoy aunque haya una más antigua vencida',async()=>{
      await db.query('UPDATE loans SET installment_count=2 WHERE tenant_id=$1 AND id=$2',[f.tenantId,visible]);
      await db.query('UPDATE installments SET principal_amount=95,total_amount=95,balance_after=5 WHERE tenant_id=$1 AND loan_id=$2 AND installment_number=1',[f.tenantId,visible]);
      await db.query(`INSERT INTO installments(tenant_id,loan_id,installment_number,due_date,principal_amount,interest_amount,total_amount,paid_amount,balance_after,status)
        VALUES($1,$2,2,$3::date,5,0,5,0,0,'PENDING')`,[f.tenantId,visible,date]);
      try {
        const today=await invoke<Page>(collections.getDelinquencyPortfolio,permissions,'',{}, {status:'TODAY',page:1,limit:10});
        assert.equal(today.body.pagination.total,1);
        assert.deepEqual(today.body.items.map(row=>row.id),[visible]);
        const beyond=await invoke<Page>(collections.getDelinquencyPortfolio,permissions,'',{}, {status:'TODAY',page:2,limit:10});
        assert.deepEqual(beyond.body.items,[]);
        assert.equal(beyond.body.pagination.total,1,'an empty requested page must not erase the scoped total');
        const future=await invoke<Page>(collections.getDelinquencyPortfolio,permissions,'',{}, {status:'UPCOMING',page:1,limit:10});
        assert.ok(!future.body.items.some(row=>row.id===visible));
        const other=await invoke<Page>(collections.getDelinquencyPortfolio,permissions,'',{}, {status:'TODAY',search:'no-such-customer',page:1,limit:10});
        assert.equal(other.body.pagination.total,0);
      } finally {
        await db.query('DELETE FROM installments WHERE tenant_id=$1 AND loan_id=$2 AND installment_number=2',[f.tenantId,visible]);
        await db.query('UPDATE installments SET principal_amount=100,total_amount=100,balance_after=0 WHERE tenant_id=$1 AND loan_id=$2 AND installment_number=1',[f.tenantId,visible]);
        await db.query('UPDATE loans SET installment_count=1 WHERE tenant_id=$1 AND id=$2',[f.tenantId,visible]);
      }
    });
    await t.test('ACTIVE con cuota vencida aparece en filtro En mora del listado, count y scope coinciden',async()=>{
      const result=await invoke<Page>(getLoans,permissions,'',{}, {delinquency:'OVERDUE'});
      assert.deepEqual(result.body.items.map(i=>i.id),[visible]);assert.equal(result.body.pagination.total,1);
    });
    await t.test('ACTIVE corriente y DEFAULTED corriente no se convierten automáticamente en mora',async()=>{
      const result=await invoke<Page>(collections.getDelinquencyPortfolio,['*'],'',{}, {status:'OVERDUE'});
      assert.deepEqual(new Set(result.body.items.map(i=>i.id)),new Set([visible,hidden]));
    });
    await t.test('cartera compartida devuelve exclusivamente el préstamo asignado y count correcto',async()=>{
      const result=await invoke<Page>(collections.getDelinquencyPortfolio,permissions,'',{}, {status:'OVERDUE',search:'Compartido'});
      assert.equal(result.body.pagination.total,1);assert.equal(result.body.items[0].id,visible);
    });
    for(const [name,id] of [['fuera de cartera',hidden],['inexistente',randomUUID()]] as const) {
      await t.test(`history, action, promise y agreement rechazan ${name}`,async()=>{
        for(const [handler,body] of [[collections.getLoanCollectionHistory,{}],[collections.postCollectionAction,{actionType:'CALL',outcome:'Sin respuesta'}],
          [collections.postPaymentPromise,{promisedAmount:10,promisedDate:date}], [collections.postPaymentAgreement,{terms:{title:'Compromiso'}}]] as const) {
          assert.equal((await invoke(handler,permissions,id,body)).status,404);
        }
      });
    }
    await t.test('wrong tenant y sucursal no autorizada no permiten history ni escritura',async()=>{
      for(const handler of [collections.getLoanCollectionHistory,collections.postPaymentPromise]) {
        const req=request(f,permissions,visible,{promisedAmount:10,promisedDate:date});req.auth!.tenantId=randomUUID();
        assert.equal((await withBranch(f,()=>call(handler,req))).status,404);
        const branchContext={...f.branchContext,mode:'BRANCH' as const,branchId:randomUUID(),canViewAll:false,allowedBranchIds:[]};
        const branchReq=request(f,permissions,visible,{promisedAmount:10,promisedDate:date});Object.assign(branchReq,{branchContext});
        assert.equal((await runWithBranchContext(branchContext,()=>call(handler,branchReq))).status,404);
      }
    });
    await t.test('historial de asignaciones respeta cartera del préstamo y no la del cliente compartido',async()=>{
      const job=randomUUID();await db.query(`INSERT INTO portfolio_assignment_jobs (id,tenant_id,assignment_type,selection_mode,selected_loan_ids,responsible_user_id,starts_on,reason,created_by,idempotency_key)
        VALUES ($1,$2,'USER','SELECTED',ARRAY[$3::uuid,$4::uuid],$5,$6::date,'Asignación sintética',$7,$8)`,[job,f.tenantId,visible,hidden,f.ownerId,date,f.ownerId,job]);
      for(const [loan,actor] of [[visible,f.officerId],[hidden,f.cashierId]]) await db.query(`INSERT INTO loan_portfolio_assignments
        (tenant_id,loan_id,assignment_type,responsible_user_id,starts_on,status,reason,assigned_by,job_id)
        VALUES ($1,$2,'USER',$3,$4::date,'ACTIVE','Asignación sintética',$5,$6)`,[f.tenantId,loan,actor,date,f.ownerId,job]);
      const result=await withBranch(f,()=>assignmentHistory(request(f,permissions)));
      assert.deepEqual(result.items.map(row=>row.loanId),[visible]);assert.equal(result.pagination.total,1);
    });
    const financialSnapshot=async()=> (await db.query(`SELECT
      (SELECT jsonb_agg(to_jsonb(i) ORDER BY id) FROM installments i WHERE tenant_id=$1) installments,
      (SELECT jsonb_agg(to_jsonb(l) ORDER BY id) FROM loans l WHERE tenant_id=$1) loans,
      (SELECT count(*)::int FROM payments WHERE tenant_id=$1) payments,
      (SELECT count(*)::int FROM payment_allocations WHERE tenant_id=$1) allocations,
      (SELECT count(*)::int FROM accounting_events WHERE tenant_id=$1) accounting`,[f.tenantId])).rows[0];
    await t.test('promesas y acuerdos son compromisos operativos: ninguna mutación financiera',async()=>{
      const before=await financialSnapshot();
      assert.equal((await invoke(collections.postPaymentPromise,permissions,visible,{promisedAmount:10,promisedDate:date,notes:'Promesa sintética'})).status,201);
      assert.equal((await invoke(collections.postPaymentPromise,['*'],hidden,{promisedAmount:900,promisedDate:date})).status,201);
      assert.equal((await invoke(collections.postPaymentAgreement,permissions,visible,{terms:{title:'Compromiso',amount:10,dueDate:date}})).status,201);
      assert.deepEqual(await financialSnapshot(),before);
    });
    await t.test('resumen diario cuenta promesa OPEN vencida/hoy solo dentro de cartera',async()=>{
      const result=await invoke<{promises:number}>(collections.getDailyCollectionSummary);
      assert.equal(result.body.promises,1);
    });
    await t.test('documento firmado de otro préstamo no puede respaldar acuerdo',async()=>{
      const result=await invoke(collections.postPaymentAgreement,permissions,visible,{terms:{title:'Compromiso'},signedDocumentId:randomUUID()});
      assert.equal(result.status,409);
    });
    await t.test('dashboard consume vencidas de préstamos vivos y promesas OPEN vencidas sin cambiar estados',async()=>{
      const past=new Date(`${date}T00:00:00Z`);past.setUTCDate(past.getUTCDate()-1);
      assert.equal((await invoke(collections.postPaymentPromise,permissions,current,{promisedAmount:10,promisedDate:past.toISOString().slice(0,10)})).status,201);
      const dashboard=await withBranch(f,()=>exportsRepository.withTenant(f.tenantId,c=>officerPortfolio(c,{tenantId:f.tenantId,userId:f.officerId,operationalDate:date})));
      assert.equal(dashboard.overdueLoans,1,'no reclama cuotas históricas del CANCELED');
      assert.equal(dashboard.brokenPromises,1,'OPEN vencida es incumplida operacionalmente, sin UPDATE de estado');
    });
    const offlineId=randomUUID();const action={actionType:'CALL',outcome:'Sin respuesta',notes:'Gestión sintética',offlineId};
    await t.test('gestión offline concurrente de igual key registra un solo hecho y una auditoría',async()=>{
      const results=await Promise.all([1,2].map(()=>invoke<{id:string}>(collections.postCollectionAction,permissions,visible,action)));
      assert.equal(results[0].body.id,results[1].body.id);
      assert.deepEqual(new Set(results.map(r=>r.status)),new Set([200,201]));
      assert.equal((await db.query(`SELECT count(*)::int n FROM collection_actions WHERE offline_id=$1`,[offlineId])).rows[0].n,1);
      assert.equal((await db.query(`SELECT count(*)::int n FROM audit_logs WHERE tenant_id=$1 AND action='COLLECTION_ACTION_RECORDED'`,[f.tenantId])).rows[0].n,1);
    });
    await t.test('reutilizar key offline en otro préstamo no devuelve ni confirma gestión ajena',async()=>{
      assert.equal((await invoke(collections.postCollectionAction,permissions,current,action)).status,409);
    });
    await t.test('timeline no expone promesas/acuerdos/gestiones sin collections.view',async()=>{
      const req=request(f,['clients.view','loans.view','portfolio.assigned']);Object.assign(req,{params:{entityKind:'CLIENT',entityId:customer}});
      const result=await withBranch(f,()=>entityTimeline(req));
      assert.equal(result.entries.some(entry=>['PROMISE','PAYMENT_AGREEMENT','COLLECTION_ACTION'].includes(entry.kind)),false);
      const allowed=request(f,[...permissions,'clients.view','loans.view']);Object.assign(allowed,{params:{entityKind:'CLIENT',entityId:customer}});
      const entries=(await withBranch(f,()=>entityTimeline(allowed))).entries;
      assert.ok(entries.some(entry=>entry.kind==='PROMISE'));
      assert.equal(entries.filter(entry=>entry.kind==='PROMISE').length,2,'cliente compartido no filtra promesa del préstamo ajeno');
    });
    await db.query('UPDATE organizations SET cash_module_enabled=false WHERE id=$1',[f.tenantId]);
    for(const loanId of [visible,hidden]) {
      const paid=await invoke<{id:string}>(postPayments,['*'],'',{loanId,amount:10,method:'TRANSFER',reference:'Transferencia sintética',
        paymentType:'INSTALLMENT',collectorIsRecorder:true,idempotencyKey:randomUUID(),paymentDate:new Date().toISOString()});
      assert.equal(paid.status,201,JSON.stringify(paid.body));
    }
    for(const code of ['LOANS','PAYMENTS','OVERDUE_INSTALLMENTS','PAYMENT_PROMISES','DISBURSEMENTS']) {
      await t.test(`export ${code} respeta cartera aunque el cliente sea compartido`,async()=>{
        const rows=await withBranch(f,()=>exportsRepository.withTenant(f.tenantId,c=>exportRows(c,{code,tenantId:f.tenantId,
          branchId:null,allowedBranchIds:[],limit:100,operationalDate:date,assignedOnly:true,userId:f.officerId})));
        assert.equal(rows.some(row=>row.loanNumber===`PRE-${hidden.slice(0,8)}`),false);
        assert.ok(rows.some(row=>row.loanNumber===`PRE-${visible.slice(0,8)}`));
      });
    }
    await ensureDefaultBuckets(db,f.tenantId);
    await captureSnapshot(db,f.tenantId,date,'America/Santo_Domingo',f.ownerId);
    await t.test('historial aging no incluye snapshots de préstamos de otro gestor',async()=>{
      const result=await withBranch(f,()=>getHistory(request(f,permissions)));
      const series=result.series as {loanCount:number}[];
      assert.equal(series.reduce((total,row)=>total+row.loanCount,0),3);
      const recovery=result.recovery as {recoveredPrincipal:number}[];
      assert.equal(recovery.reduce((total,row)=>total+row.recoveredPrincipal,0),10);
    });
    await t.test('CSV de cartera neutraliza fórmulas, enmascara identificación y deja auditoría',async()=>{
      await db.query("UPDATE clients SET first_name='=1+1',document_number='40200000119' WHERE id=$1",[customer]);
      try {
        const csv=await withBranch(f,()=>exportCsv(request(f,permissions,'',{})));
        assert.ok(csv.includes("'="),'el texto comienza con apostrofe, no formula');
        assert.equal(csv.includes('40200000119'),false,'no hay sensitive.export');
        assert.equal((await db.query("SELECT count(*)::int n FROM audit_logs WHERE tenant_id=$1 AND action='DATA_EXPORTED'",[f.tenantId])).rows[0].n,1);
      } finally {await db.query("UPDATE clients SET first_name='Cliente',document_number=NULL WHERE id=$1",[customer]);}
    });
    await t.test('cliente archivado oculta historial, gestiones, promesas y acuerdos sin permiso de retención',async()=>{
      await db.query(`UPDATE clients SET status='INACTIVE',approval_status='REJECTED',is_archived=true,archived_at=CURRENT_TIMESTAMP,archived_by=$2,archive_reason='Fixture de privacidad' WHERE id=$1`,[customer,f.ownerId]);
      try {
        for(const [handler,body] of [[collections.getLoanCollectionHistory,{}],[collections.postCollectionAction,{actionType:'CALL',outcome:'Sin respuesta'}],
          [collections.postPaymentPromise,{promisedAmount:10,promisedDate:date}],[collections.postPaymentAgreement,{terms:{title:'Compromiso'}}]] as const)
          assert.equal((await invoke(handler,permissions,visible,body)).status,404);
        assert.equal((await invoke<History>(collections.getLoanCollectionHistory,['*'],visible)).status,200);
        assert.equal((await invoke<Page>(collections.getDelinquencyPortfolio)).body.items.length,0);
      } finally {await db.query(`UPDATE clients SET status='ACTIVE',approval_status='APPROVED',is_archived=false,archived_at=NULL,archived_by=NULL,archive_reason=NULL WHERE id=$1`,[customer]);}
    });
    await t.test('pago real mediante motor existente actualiza cartera y no cumple promesa automáticamente',async()=>{
      await db.query('UPDATE organizations SET cash_module_enabled=false WHERE id=$1',[f.tenantId]);
      const paid=await invoke<{id:string}>(postPayments,['*'],'',{loanId:visible,amount:90,method:'TRANSFER',reference:'Transferencia sintética',
        paymentType:'INSTALLMENT',collectorIsRecorder:true,idempotencyKey:randomUUID(),paymentDate:new Date().toISOString()});
      assert.equal(paid.status,201,JSON.stringify(paid.body));
      assert.equal((await invoke<Page>(collections.getDelinquencyPortfolio,permissions,'',{}, {status:'OVERDUE'})).body.items.length,0);
      assert.equal((await db.query(`SELECT status FROM payment_promises WHERE loan_id=$1`,[visible])).rows[0].status,'OPEN');
    });
  } finally {
    if(fixture) {await db.query("SELECT set_config('app.tenant_id',$1,false)",[fixture.tenantId]);await purgeTenant(db,fixture.tenantId);}
    db.release();await pool.end();await closeDatabase();
  }
});
