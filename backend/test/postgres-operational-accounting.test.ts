import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Request } from 'express';
import { assertSchemaIncludes } from './helpers/schema-version.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import { fakeRequest, seedCashTenant, withBranch, type CashFixture } from './helpers/cash-fixture.js';

test('PostgreSQL: gasto, cuentas por pagar, banco y conciliación (141)',
  { skip: process.env.RUN_POSTGRES_TESTS !== '1' }, async (t) => {
    const { pool, withTenant } = await import('../src/core/database/database.js');
    const operations = await import('../src/modules/accounting/operational-accounting.service.js');
    let f: CashFixture;
    const setup = await pool.connect();
    try {
      await assertSchemaIncludes(setup, 141);
      f = await seedCashTenant(setup, { label: 'Operativa' });
    } finally { setup.release(); }
    t.after(async () => {
      const cleanup = await pool.connect();
      try {
        await purgeTenant(cleanup, f.tenantId);
        await cleanup.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [[f.ownerId,f.officerId,f.cashierId]]);
      } finally { cleanup.release(); await pool.end(); }
    });
    const q = (sql: string, values: unknown[] = []) => withTenant(f.tenantId,c => c.query(sql,values));
    const req = (body: unknown = {}, params: Record<string,string> = {}, query: Record<string,unknown> = {}) => {
      const value = fakeRequest(f,f.ownerId,{role:'OWNER',permissions:['*'],body,params}) as any;
      value.query=query;
      return value as Request;
    };
    const call = <T>(action:()=>Promise<T>) => withBranch(f,action);
    const account = async (code:string) => (await q(
      'SELECT id FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code=$2',
      [f.tenantId,code])).rows[0].id as string;
    const date = (await q(`SELECT (CURRENT_TIMESTAMP AT TIME ZONE timezone)::date::text AS d
      FROM organizations WHERE id=$1`,[f.tenantId])).rows[0].d as string;
    const bank = await call(async()=>operations.createBankAccount(req({branchId:f.branchId,name:'Banco de prueba',
      currency:'DOP',glAccountId:await account('1120')})));
    assert.ok(bank?.id);
    const base = {branchId:f.branchId,businessDate:date,currency:'DOP',
      expenseAccountId:await account('5300'),taxAccountId:await account('1400'),
      withholdingAccountId:await account('2210'),baseAmount:'100.00',taxAmount:'18.00',
      withholdingAmount:'5.00'};
    const pendingKey=randomUUID();
    const pending=await call(async()=>operations.createExpense(req({...base,description:'Factura pendiente',
      payableAccountId:await account('2100'),idempotencyKey:pendingKey})));
    assert.equal(pending.status,'PENDING');
    assert.equal(pending.amountDue,'113.00');
    const replay=await call(async()=>operations.createExpense(req({...base,description:'Factura pendiente',
      payableAccountId:await account('2100'),idempotencyKey:pendingKey})));
    assert.equal(replay.id,pending.id);
    assert.equal(replay.idempotentReplay,true);
    await assert.rejects(call(async()=>operations.createExpense(req({...base,description:'Factura pendiente',
      payableAccountId:await account('2100'),businessDate:'2000-01-01',idempotencyKey:pendingKey}))),
      (error:any)=>error.code==='IDEMPOTENCY_CONFLICT');
    const lines=(await q(`SELECT a.code,l.debit::text AS debit,l.credit::text AS credit
      FROM accounting_journal_lines l JOIN accounting_chart_of_accounts a
        ON a.tenant_id=l.tenant_id AND a.id=l.account_id
      JOIN accounting_journal_entries j ON j.tenant_id=l.tenant_id AND j.id=l.entry_id
      WHERE j.tenant_id=$1 AND j.source_type='operational_expense' AND j.source_id=$2
      ORDER BY a.code`,[f.tenantId,pending.id])).rows;
    assert.deepEqual(lines,[
      {code:'1400',debit:'18.00',credit:'0.00'},
      {code:'2100',debit:'0.00',credit:'113.00'},
      {code:'2210',debit:'0.00',credit:'5.00'},
      {code:'5300',debit:'100.00',credit:'0.00'}
    ]);
    const paymentKey=randomUUID();
    const paid=await call(()=>operations.payExpenseFromBank(req({bankAccountId:bank.id,
      businessDate:date,idempotencyKey:paymentKey},{expenseId:pending.id})));
    assert.equal(paid.amount,'113.00');
    const paidReplay=await call(()=>operations.payExpenseFromBank(req({bankAccountId:bank.id,
      businessDate:date,idempotencyKey:paymentKey},{expenseId:pending.id})));
    assert.equal(paidReplay.id,paid.id);
    assert.equal(paidReplay.idempotentReplay,true);
    const payoutLines=(await q(`SELECT a.code,l.debit::text AS debit,l.credit::text AS credit
      FROM accounting_journal_lines l JOIN accounting_chart_of_accounts a
        ON a.tenant_id=l.tenant_id AND a.id=l.account_id
      JOIN accounting_journal_entries j ON j.tenant_id=l.tenant_id AND j.id=l.entry_id
      WHERE j.tenant_id=$1 AND j.source_type='operational_expense_payment' AND j.source_id=$2
      ORDER BY a.code`,[f.tenantId,paid.id])).rows;
    assert.deepEqual(payoutLines,[
      {code:'1120',debit:'0.00',credit:'113.00'},
      {code:'2100',debit:'113.00',credit:'0.00'}
    ]);
    const periodId=(await q(`INSERT INTO payroll_periods
      (tenant_id,code,name,starts_on,ends_on,pay_date,pay_frequency,currency,status,
       branch_id,employee_count,total_gross,total_net,calculated_at,calculated_by,
       approved_at,approved_by,created_by)
      VALUES ($1,$2,'Nómina de prueba',$3::date,$3::date,$3::date,'MONTHLY','DOP',
        'APPROVED',$4,1,50,50,now(),$5,now(),$5,$5) RETURNING id`,
      [f.tenantId,`NOM-${randomUUID().slice(0,8)}`,date,f.branchId,f.ownerId])).rows[0].id as string;
    await q(`INSERT INTO accounting_account_roles
      (tenant_id,branch_id,role_code,currency,account_id,change_reason,created_by)
      VALUES ($1,NULL,'PAYROLL_NET_PAYABLE','DOP',$2,'Pago de prueba',$3)`,
      [f.tenantId,await account('2100'),f.ownerId]);
    const { recordExplicitAccountingEvent }=await import('../src/modules/accounting/accounting-ledger.service.js');
    const salaryExpenseAccountId=await account('5300');
    const salaryPayableAccountId=await account('2100');
    await withTenant(f.tenantId,client=>recordExplicitAccountingEvent(client,{
      tenantId:f.tenantId,operationType:'PAYROLL_ACCRUAL',sourceType:'payroll_period',
      sourceId:periodId,branchId:f.branchId,currency:'DOP',amount:'50.00',
      operationalDate:date,description:'Devengo de nómina de prueba',actorId:f.ownerId,
      lines:[
        {accountId:salaryExpenseAccountId,direction:'DEBIT',amount:'50.00'},
        {accountId:salaryPayableAccountId,direction:'CREDIT',amount:'50.00'}
      ]
    }));
    const payrollPayment=await call(()=>operations.payPayrollFromBank(req({
      bankAccountId:bank.id,businessDate:date,idempotencyKey:randomUUID()},{periodId})));
    assert.equal(payrollPayment.amount,'50.00');
    await assert.rejects(q(`UPDATE accounting_payroll_payments SET amount=1
      WHERE tenant_id=$1 AND id=$2`,[f.tenantId,payrollPayment.id]));
    const reconciliation=await call(()=>operations.createBankReconciliation(req({
      bankAccountId:bank.id,statementDate:date,statementBalance:'-163.00'})));
    assert.equal(reconciliation.registeredMovements,2);
    assert.equal(reconciliation.unreconciledMovements,2);
    assert.equal(reconciliation.difference,'0.00');
    await assert.rejects(q(`UPDATE accounting_bank_reconciliations
      SET status='RECONCILED',closed_at=now(),closed_by=$3
      WHERE tenant_id=$1 AND id=$2`,[f.tenantId,reconciliation.id,f.ownerId]),
      (error:any)=>String(error.message).includes('ACCOUNTING_BANK_RECON_DIFFERENCE'));
    await assert.rejects(call(()=>operations.closeBankReconciliation(req({},
      {reconciliationId:reconciliation.id}))), (error:any)=>error.code==='ACCOUNTING_BANK_RECONCILIATION_DIFFERENCE');
    for(const [index,movement] of reconciliation.movements.entries()) {
      const matched=await call(()=>operations.matchBankMovement(req({
        journalLineId:movement.journalLineId,bankDate:date,
        bankReference:`EST-${index+1}`},{reconciliationId:reconciliation.id})));
      assert.equal(matched.reconciledMovements,index+1);
    }
    const corrected=await call(()=>operations.unmatchBankMovement(req({},
      {reconciliationId:reconciliation.id,journalLineId:reconciliation.movements[0].journalLineId})));
    assert.equal(corrected.unreconciledMovements,1);
    await call(()=>operations.matchBankMovement(req({
      journalLineId:reconciliation.movements[0].journalLineId,bankDate:date,
      bankReference:'EST-CORREGIDA'},{reconciliationId:reconciliation.id})));
    await assert.rejects(call(()=>operations.matchBankMovement(req({
      journalLineId:reconciliation.movements[0].journalLineId,bankDate:date,
      bankReference:'EST-001'},{reconciliationId:reconciliation.id}))));
    const closed=await call(()=>operations.closeBankReconciliation(req({},
      {reconciliationId:reconciliation.id})));
    assert.equal(closed.status,'RECONCILED');
    await assert.rejects(call(()=>operations.unmatchBankMovement(req({},
      {reconciliationId:reconciliation.id,journalLineId:reconciliation.movements[0].journalLineId}))),
      (error:any)=>error.code==='ACCOUNTING_BANK_RECONCILIATION_CLOSED');
    await assert.rejects(q(`UPDATE accounting_operational_expenses SET base_amount=999
      WHERE tenant_id=$1 AND id=$2`,[f.tenantId,pending.id]));
    await assert.rejects(q(`UPDATE accounting_bank_reconciliations SET statement_balance=0
      WHERE tenant_id=$1 AND id=$2`,[f.tenantId,reconciliation.id]));
    await assert.rejects(q(`INSERT INTO accounting_operational_expenses
      (tenant_id,branch_id,currency,business_date,description,expense_account_id,
       payable_account_id,base_amount,idempotency_key,created_by)
      VALUES ($1,$2,'DOP',$3::date,'Gasto huérfano',$4,$5,1,$6,$7)`,
      [f.tenantId,f.branchId,date,await account('5300'),await account('2100'),randomUUID(),f.ownerId]),
      (error:any)=>String(error.message).includes('ACCOUNTING_OPERATIONAL_SOURCE_UNPOSTED'));
  });
