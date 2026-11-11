import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { accountingRepository, resolveRole } from './accounting.repository.js';
import { recordExplicitAccountingEvent, reverseAccountingEvent } from './accounting-ledger.service.js';
import { assertAuthorizedBranch } from '../branches/branch-access.service.js';
import { hasPermission } from '../../core/security/auth.middleware.js';
import { authOf, uuid } from '../../shared/http/request-helpers.js';
import { audit } from '../../shared/utils.js';
import { minorToMoneyText, moneyToMinor } from '../../shared/money.js';
import {
  bankAccountSchema, bankExpensePaymentSchema, expenseSchema,
  reconciliationSchema, reconciliationMatchSchema
} from './operational-accounting.schemas.js';

function fail(status: number, code: string, message: string): never {
  throw { status, code, message };
}

async function bank(client: PoolClient, tenantId: string, bankAccountId: string) {
  const result = await client.query(
    `SELECT b.id,b.branch_id AS "branchId",b.currency,b.gl_account_id AS "glAccountId",
            b.name,b.is_active AS "isActive"
       FROM accounting_bank_accounts b WHERE b.tenant_id=$1 AND b.id=$2`,
    [tenantId, bankAccountId]
  );
  return result.rows[0] as {
    id: string; branchId: string; currency: string; glAccountId: string;
    name: string; isActive: boolean
  } | undefined;
}

export async function listBankAccounts(req: Request) {
  const auth = authOf(req);
  return accountingRepository.withTenant(auth.tenantId, async (client) => {
    const result = await client.query(
      `SELECT b.id,b.branch_id AS "branchId",b.currency,b.name,
              b.gl_account_id AS "glAccountId",a.code AS "glAccountCode",
              b.is_active AS "isActive"
         FROM accounting_bank_accounts b JOIN accounting_chart_of_accounts a
           ON a.tenant_id=b.tenant_id AND a.id=b.gl_account_id
        WHERE b.tenant_id=$1 ORDER BY b.name`, [auth.tenantId]
    );
    return result.rows.filter((row) => {
      try { assertAuthorizedBranch(req, row.branchId); return true; }
      catch { return false; }
    });
  });
}

export async function createBankAccount(req: Request) {
  const auth = authOf(req);
  const data = bankAccountSchema.parse(req.body);
  assertAuthorizedBranch(req, data.branchId);
  return accountingRepository.withTenant(auth.tenantId, async (client) => {
    const result = await client.query(
      `INSERT INTO accounting_bank_accounts
       (tenant_id,branch_id,name,currency,gl_account_id,created_by)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [auth.tenantId,data.branchId,data.name,data.currency,data.glAccountId,auth.userId]
    );
    await audit(client,auth.tenantId,auth.userId,'ACCOUNTING_BANK_ACCOUNT_MAPPED',
      'accounting-bank-account',result.rows[0].id,{branchId:data.branchId,glAccountId:data.glAccountId});
    return bank(client,auth.tenantId,result.rows[0].id);
  });
}

async function expense(client: PoolClient, tenantId: string, expenseId: string, lock = false) {
  const result = await client.query(
    `SELECT id,branch_id AS "branchId",currency,business_date::text AS "businessDate",
            description,expense_account_id AS "expenseAccountId",tax_account_id AS "taxAccountId",
            withholding_account_id AS "withholdingAccountId",payable_account_id AS "payableAccountId",
            bank_account_id AS "bankAccountId",base_amount::text AS "baseAmount",
            tax_amount::text AS "taxAmount",withholding_amount::text AS "withholdingAmount",
            amount_due::text AS "amountDue",status,idempotency_key AS "idempotencyKey"
       FROM accounting_operational_expenses WHERE tenant_id=$1 AND id=$2 ${lock ? 'FOR UPDATE' : ''}`,
    [tenantId,expenseId]
  );
  return result.rows[0];
}

export async function listExpenses(req: Request) {
  const auth=authOf(req);
  return accountingRepository.withTenant(auth.tenantId,async (client) => {
    const result=await client.query(
      `SELECT e.id,e.branch_id AS "branchId",e.business_date::text AS "businessDate",
              e.description,e.currency,e.base_amount::text AS "baseAmount",
              e.tax_amount::text AS "taxAmount",e.withholding_amount::text AS "withholdingAmount",
              e.amount_due::text AS "amountDue",e.status,
              j.id AS "journalEntryId",p.id AS "paymentId"
         FROM accounting_operational_expenses e
         LEFT JOIN accounting_journal_entries j ON j.tenant_id=e.tenant_id
          AND j.source_type='operational_expense' AND j.source_id=e.id AND j.reversal_of_entry_id IS NULL
         LEFT JOIN accounting_operational_expense_payments p ON p.tenant_id=e.tenant_id
          AND p.expense_id=e.id AND p.status='POSTED'
        WHERE e.tenant_id=$1 ORDER BY e.business_date DESC,e.created_at DESC LIMIT 200`,[auth.tenantId]
    );
    return result.rows.filter((row) => {
      try { assertAuthorizedBranch(req,row.branchId); return true; }
      catch { return false; }
    });
  });
}

export async function createExpense(req: Request) {
  const auth=authOf(req);
  const data=expenseSchema.parse(req.body);
  assertAuthorizedBranch(req,data.branchId);
  // C-07: registrar un gasto ya pagado por banco es preparar y pagar a la vez. Pagar una cuenta por pagar exige
  // `accounting.journal.post` por banco y por Caja; esta vía lo eludía con solo `accounting.journal.create`.
  if (data.paidFromBankAccountId && !hasPermission(auth,'accounting.journal.post')) {
    fail(403,'ACCOUNTING_EXPENSE_PAYMENT_DENIED','No tienes permiso para pagar cuentas por pagar.');
  }
  const base=moneyToMinor(data.baseAmount);
  const tax=moneyToMinor(data.taxAmount);
  const withheld=moneyToMinor(data.withholdingAmount);
  const due=base+tax-withheld;
  if (base<=0n || due<=0n) fail(422,'ACCOUNTING_EXPENSE_AMOUNT_INVALID','El gasto debe tener monto positivo.');
  return accountingRepository.withTenant(auth.tenantId,async (client) => {
    const previous=await client.query(
      `SELECT id FROM accounting_operational_expenses WHERE tenant_id=$1 AND idempotency_key=$2`,
      [auth.tenantId,data.idempotencyKey]
    );
    if (previous.rowCount) {
      const existing=await expense(client,auth.tenantId,previous.rows[0].id);
      if (existing.branchId!==data.branchId || existing.description!==data.description
          || existing.currency!==data.currency || existing.businessDate!==data.businessDate
          || existing.expenseAccountId!==data.expenseAccountId
          || existing.taxAccountId!==(data.taxAccountId??null)
          || existing.withholdingAccountId!==(data.withholdingAccountId??null)
          || existing.payableAccountId!==(data.payableAccountId??null)
          || existing.bankAccountId!==(data.paidFromBankAccountId??null)
          || moneyToMinor(existing.baseAmount)!==base || moneyToMinor(existing.taxAmount)!==tax
          || moneyToMinor(existing.withholdingAmount)!==withheld) {
        fail(409,'IDEMPOTENCY_CONFLICT','La clave ya pertenece a otro gasto.');
      }
      return { ...existing,idempotentReplay:true };
    }
    let selectedBank: Awaited<ReturnType<typeof bank>>;
    if (data.paidFromBankAccountId) {
      selectedBank=await bank(client,auth.tenantId,data.paidFromBankAccountId);
      if (!selectedBank?.isActive || selectedBank.branchId!==data.branchId
          || selectedBank.currency!==data.currency) {
        fail(422,'ACCOUNTING_BANK_ACCOUNT_INVALID','El banco no corresponde a la sucursal y moneda.');
      }
    }
    const inserted=await client.query(
      `INSERT INTO accounting_operational_expenses
       (tenant_id,branch_id,currency,business_date,description,expense_account_id,
        tax_account_id,withholding_account_id,payable_account_id,bank_account_id,
        base_amount,tax_amount,withholding_amount,status,idempotency_key,created_by)
       VALUES ($1,$2,$3,$4::date,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
       ON CONFLICT (tenant_id,idempotency_key) DO NOTHING RETURNING id`,
      [auth.tenantId,data.branchId,data.currency,data.businessDate,data.description,
       data.expenseAccountId,data.taxAccountId??null,data.withholdingAccountId??null,
       data.payableAccountId??null,data.paidFromBankAccountId??null,
       minorToMoneyText(base),minorToMoneyText(tax),minorToMoneyText(withheld),
       selectedBank?'PAID':'PENDING',data.idempotencyKey,auth.userId]
    );
    if (!inserted.rowCount) fail(409,'IDEMPOTENCY_CONFLICT','La clave ya pertenece a otro gasto.');
    const expenseId=inserted.rows[0].id as string;
    const lines: Array<{accountId:string;direction:'DEBIT'|'CREDIT';amount:string}>=[
      {accountId:data.expenseAccountId,direction:'DEBIT',amount:minorToMoneyText(base)}
    ];
    if (tax>0n) lines.push({accountId:data.taxAccountId!,direction:'DEBIT',amount:minorToMoneyText(tax)});
    if (withheld>0n) lines.push({accountId:data.withholdingAccountId!,direction:'CREDIT',amount:minorToMoneyText(withheld)});
    lines.push({accountId:selectedBank?.glAccountId??data.payableAccountId!,direction:'CREDIT',amount:minorToMoneyText(due)});
    await recordExplicitAccountingEvent(client,{
      tenantId:auth.tenantId,operationType:'OPERATIONAL_EXPENSE',sourceType:'operational_expense',
      sourceId:expenseId,branchId:data.branchId,currency:data.currency,
      amount:minorToMoneyText(base+tax),operationalDate:data.businessDate,
      description:data.description,actorId:auth.userId,lines
    });
    await audit(client,auth.tenantId,auth.userId,'ACCOUNTING_OPERATIONAL_EXPENSE_RECORDED',
      'operational-expense',expenseId,{branchId:data.branchId,amountDue:minorToMoneyText(due),
        paidDirectly:Boolean(selectedBank)});
    return expense(client,auth.tenantId,expenseId);
  });
}

async function settle(client: PoolClient,input: {
  tenantId:string; actorId:string; expenseId:string; method:'BANK'|'CASH';
  bankAccountId?:string; cashMovementId?:string; businessDate:string; idempotencyKey:string
}) {
  const current=await expense(client,input.tenantId,input.expenseId,true);
  if (!current) fail(404,'ACCOUNTING_EXPENSE_NOT_FOUND','Gasto no encontrado.');
  const prior=await client.query(
    `SELECT id,expense_id AS "expenseId",business_date::text AS "businessDate",
            method,bank_account_id AS "bankAccountId",cash_movement_id AS "cashMovementId",
            amount::text,status FROM accounting_operational_expense_payments
      WHERE tenant_id=$1 AND idempotency_key=$2`,[input.tenantId,input.idempotencyKey]
  );
  if (prior.rowCount) {
    const payment=prior.rows[0];
    if (payment.expenseId!==input.expenseId || payment.businessDate!==input.businessDate
        || payment.method!==input.method || payment.bankAccountId!==(input.bankAccountId??null)
        || payment.cashMovementId!==(input.cashMovementId??null)) {
      fail(409,'IDEMPOTENCY_CONFLICT','La clave ya pertenece a otro pago.');
    }
    if (payment.status==='REVERSED') fail(409,'ACCOUNTING_EXPENSE_PAYMENT_REVERSED',
      'El pago de esta clave fue reversado.');
    return {...payment,idempotentReplay:true};
  }
  if (current.status!=='PENDING') fail(409,'ACCOUNTING_EXPENSE_ALREADY_PAID','El gasto ya está pagado.');
  if (input.businessDate<current.businessDate) fail(422,'ACCOUNTING_PAYMENT_BEFORE_EXPENSE',
    'La fecha del pago no puede preceder al gasto.');
  let creditAccountId:string;
  if (input.method==='BANK') {
    const selected=await bank(client,input.tenantId,input.bankAccountId!);
    if (!selected?.isActive || selected.branchId!==current.branchId
        || selected.currency!==current.currency) {
      fail(422,'ACCOUNTING_BANK_ACCOUNT_INVALID','El banco no corresponde al gasto.');
    }
    creditAccountId=selected.glAccountId;
  } else {
    const cash=await client.query(
      `SELECT m.id,s.cash_register_id,m.branch_id,m.currency,m.amount::text,m.status
         FROM cash_movements m JOIN cash_sessions s ON s.tenant_id=m.tenant_id AND s.id=m.cash_session_id
        WHERE m.tenant_id=$1 AND m.id=$2`,[input.tenantId,input.cashMovementId]
    );
    if (!cash.rowCount || cash.rows[0].branch_id!==current.branchId
        || cash.rows[0].currency!==current.currency
        || moneyToMinor(cash.rows[0].amount)!==moneyToMinor(current.amountDue)) {
      fail(422,'ACCOUNTING_CASH_EXPENSE_MOVEMENT_INVALID','El movimiento de caja no corresponde al gasto.');
    }
    const role=await client.query(
      `SELECT account_id FROM accounting_account_roles
        WHERE tenant_id=$1 AND role_code='CASHIER_CASH_CONTROL' AND currency=$2 AND status='ACTIVE'
          AND (branch_id=$3 OR branch_id IS NULL)
        ORDER BY branch_id NULLS LAST LIMIT 1`,
      [input.tenantId,current.currency,current.branchId]
    );
    if (!role.rowCount) fail(409,'ACCOUNTING_CASH_ROLE_UNMAPPED','Falta cuenta contable de caja.');
    creditAccountId=role.rows[0].account_id;
  }
  const inserted=await client.query(
    `INSERT INTO accounting_operational_expense_payments
     (tenant_id,expense_id,branch_id,currency,business_date,amount,method,
      cash_movement_id,bank_account_id,idempotency_key,created_by)
     VALUES ($1,$2,$3,$4,$5::date,$6,$7,$8,$9,$10,$11)
     ON CONFLICT (tenant_id,idempotency_key) DO NOTHING RETURNING id`,
    [input.tenantId,input.expenseId,current.branchId,current.currency,input.businessDate,
     current.amountDue,input.method,input.cashMovementId??null,input.bankAccountId??null,
     input.idempotencyKey,input.actorId]
  );
  if (!inserted.rowCount) fail(409,'IDEMPOTENCY_CONFLICT','La clave ya pertenece a otro pago.');
  const paymentId=inserted.rows[0].id as string;
  await recordExplicitAccountingEvent(client,{
    tenantId:input.tenantId,operationType:'OPERATIONAL_EXPENSE_PAYMENT',
    sourceType:'operational_expense_payment',sourceId:paymentId,branchId:current.branchId,
    currency:current.currency,amount:current.amountDue,operationalDate:input.businessDate,
    description:`Pago de ${current.description}`,actorId:input.actorId,
    lines:[
      {accountId:current.payableAccountId,direction:'DEBIT',amount:current.amountDue},
      {accountId:creditAccountId,direction:'CREDIT',amount:current.amountDue}
    ]
  });
  await client.query(`UPDATE accounting_operational_expenses SET status='PAID' WHERE tenant_id=$1 AND id=$2`,
    [input.tenantId,input.expenseId]);
  await audit(client,input.tenantId,input.actorId,'ACCOUNTING_OPERATIONAL_EXPENSE_PAID',
    'operational-expense-payment',paymentId,{expenseId:input.expenseId,method:input.method});
  return {id:paymentId,expenseId:input.expenseId,amount:current.amountDue,method:input.method};
}

export async function listPayrollPayables(req:Request) {
  const auth=authOf(req);
  return accountingRepository.withTenant(auth.tenantId,async(client)=>{
    const result=await client.query(
      `SELECT p.id,p.code,p.status,p.currency,p.pay_date::text AS "payDate",
              coalesce(p.branch_id,(SELECT id FROM branches b
                WHERE b.tenant_id=p.tenant_id AND b.is_main ORDER BY created_at LIMIT 1)) AS "branchId",
              p.total_net::text AS "netAmount",payment.id AS "paymentId",
              event.status AS "accrualStatus"
         FROM payroll_periods p
         LEFT JOIN accounting_payroll_payments payment
           ON payment.tenant_id=p.tenant_id AND payment.payroll_period_id=p.id
         LEFT JOIN accounting_events event
           ON event.tenant_id=p.tenant_id AND event.source_type='payroll_period'
          AND event.source_id=p.id AND event.operation_type='PAYROLL_ACCRUAL'
        WHERE p.tenant_id=$1 AND p.status IN ('APPROVED','CLOSED')
        ORDER BY p.pay_date DESC LIMIT 100`,[auth.tenantId]
    );
    return result.rows.filter((row)=>{
      try{assertAuthorizedBranch(req,row.branchId);return true;}catch{return false;}
    });
  });
}

export async function payPayrollFromBank(req:Request) {
  const auth=authOf(req);
  const periodId=uuid.parse(req.params.periodId);
  const data=bankExpensePaymentSchema.parse(req.body);
  return accountingRepository.withTenant(auth.tenantId,async(client)=>{
    const result=await client.query(
      `SELECT p.id,p.code,p.status,p.currency,p.pay_date::text AS "payDate",
              p.total_net::text AS "netAmount",
              coalesce(p.branch_id,(SELECT id FROM branches b
                WHERE b.tenant_id=p.tenant_id AND b.is_main ORDER BY created_at LIMIT 1)) AS "branchId"
         FROM payroll_periods p WHERE p.tenant_id=$1 AND p.id=$2 FOR UPDATE`,
      [auth.tenantId,periodId]
    );
    if(!result.rowCount)fail(404,'PAYROLL_PERIOD_NOT_FOUND','Nómina no encontrada.');
    const period=result.rows[0];
    assertAuthorizedBranch(req,period.branchId);
    const existing=await client.query(
      `SELECT id,idempotency_key AS "idempotencyKey",bank_account_id AS "bankAccountId",
              business_date::text AS "businessDate" FROM accounting_payroll_payments
        WHERE tenant_id=$1 AND payroll_period_id=$2`,[auth.tenantId,periodId]
    );
    if(existing.rowCount){
      const payment=existing.rows[0];
      if(payment.idempotencyKey!==data.idempotencyKey || payment.bankAccountId!==data.bankAccountId
          || payment.businessDate!==data.businessDate) {
        fail(409,'PAYROLL_ALREADY_PAID','La nómina ya tiene un pago bancario.');
      }
      return {...payment,idempotentReplay:true};
    }
    if(!['APPROVED','CLOSED'].includes(period.status) || moneyToMinor(period.netAmount)<=0n)
      fail(409,'PAYROLL_NOT_PAYABLE','La nómina no está aprobada o no tiene neto por pagar.');
    if(data.businessDate<period.payDate)fail(422,'PAYROLL_PAYMENT_BEFORE_PAY_DATE',
      'La fecha del pago no puede preceder a la fecha de nómina.');
    const advances=await client.query(
      `SELECT coalesce(sum(line.amount),0)::text AS amount
         FROM payroll_item_lines line JOIN payroll_items item
           ON item.tenant_id=line.tenant_id AND item.id=line.item_id
        WHERE item.tenant_id=$1 AND item.period_id=$2 AND line.kind='DEDUCTION'
          AND line.advance_id IS NOT NULL`,[auth.tenantId,periodId]
    );
    if(moneyToMinor(advances.rows[0].amount)>0n)fail(409,'PAYROLL_ADVANCE_RECOVERY_UNSUPPORTED',
      'Esta nómina tiene adelantos sin desembolso contable registrado; no se puede liquidar automáticamente.');
    const accrual=await client.query(
      `SELECT status FROM accounting_events WHERE tenant_id=$1 AND source_type='payroll_period'
        AND source_id=$2 AND operation_type='PAYROLL_ACCRUAL' AND reversal_of_event_id IS NULL`,
      [auth.tenantId,periodId]
    );
    if(accrual.rows[0]?.status!=='POSTED')fail(409,'PAYROLL_ACCRUAL_NOT_POSTED',
      'Configura la cuenta de nómina y contabiliza el devengo antes de pagar.');
    const selected=await bank(client,auth.tenantId,data.bankAccountId);
    if(!selected?.isActive || selected.branchId!==period.branchId || selected.currency!==period.currency)
      fail(422,'ACCOUNTING_BANK_ACCOUNT_INVALID','El banco no corresponde a la nómina.');
    const payable=await resolveRole(client,{tenantId:auth.tenantId,branchId:period.branchId,
      role:'PAYROLL_NET_PAYABLE',currency:period.currency});
    if(!payable)fail(409,'PAYROLL_PAYABLE_UNMAPPED','Falta la cuenta por pagar de nómina.');
    const inserted=await client.query(
      `INSERT INTO accounting_payroll_payments
       (tenant_id,payroll_period_id,bank_account_id,branch_id,currency,business_date,amount,
        idempotency_key,created_by)
       VALUES ($1,$2,$3,$4,$5,$6::date,$7,$8,$9) RETURNING id`,
      [auth.tenantId,periodId,data.bankAccountId,period.branchId,period.currency,
       data.businessDate,period.netAmount,data.idempotencyKey,auth.userId]
    );
    const paymentId=inserted.rows[0].id as string;
    await recordExplicitAccountingEvent(client,{
      tenantId:auth.tenantId,operationType:'PAYROLL_PAYMENT',sourceType:'payroll_payment',
      sourceId:paymentId,branchId:period.branchId,currency:period.currency,
      amount:period.netAmount,operationalDate:data.businessDate,
      description:`Pago bancario de nómina ${period.code}`,actorId:auth.userId,
      lines:[
        {accountId:payable.accountId,direction:'DEBIT',amount:period.netAmount},
        {accountId:selected.glAccountId,direction:'CREDIT',amount:period.netAmount}
      ]
    });
    await audit(client,auth.tenantId,auth.userId,'PAYROLL_PAYMENT_POSTED',
      'payroll-payment',paymentId,{periodId,bankAccountId:data.bankAccountId,amount:period.netAmount});
    return {id:paymentId,periodId,bankAccountId:data.bankAccountId,amount:period.netAmount};
  });
}

export async function payExpenseFromBank(req:Request) {
  const auth=authOf(req);
  const expenseId=uuid.parse(req.params.expenseId);
  const data=bankExpensePaymentSchema.parse(req.body);
  return accountingRepository.withTenant(auth.tenantId,async (client)=>{
    const current=await expense(client,auth.tenantId,expenseId);
    if (!current) fail(404,'ACCOUNTING_EXPENSE_NOT_FOUND','Gasto no encontrado.');
    assertAuthorizedBranch(req,current.branchId);
    return settle(client,{tenantId:auth.tenantId,actorId:auth.userId,expenseId,
      method:'BANK',bankAccountId:data.bankAccountId,businessDate:data.businessDate,
      idempotencyKey:data.idempotencyKey});
  });
}

export async function settleExpenseWithCashMovement(client:PoolClient,input:{
  tenantId:string;actorId:string;expenseId:string;cashMovementId:string;businessDate:string;
  idempotencyKey:string;branchId:string
}) {
  const current=await expense(client,input.tenantId,input.expenseId);
  if (!current || current.branchId!==input.branchId) {
    fail(422,'ACCOUNTING_EXPENSE_BRANCH_MISMATCH','El gasto no corresponde a la caja.');
  }
  return settle(client,{...input,method:'CASH'});
}

export async function reverseCashExpensePayment(client:PoolClient,input:{
  tenantId:string;actorId:string;cashMovementId:string;businessDate:string;reason:string
}) {
  const result=await client.query(
    `SELECT id,expense_id FROM accounting_operational_expense_payments
      WHERE tenant_id=$1 AND cash_movement_id=$2 AND status='POSTED' FOR UPDATE`,
    [input.tenantId,input.cashMovementId]
  );
  if (!result.rowCount) return false;
  const payment=result.rows[0];
  await reverseAccountingEvent(client,{
    tenantId:input.tenantId,operationType:'OPERATIONAL_EXPENSE_PAYMENT',
    sourceType:'operational_expense_payment',sourceId:payment.id,
    operationalDate:input.businessDate,reason:input.reason,actorId:input.actorId
  });
  await client.query(`UPDATE accounting_operational_expense_payments SET status='REVERSED'
     WHERE tenant_id=$1 AND id=$2`,[input.tenantId,payment.id]);
  await client.query(`UPDATE accounting_operational_expenses SET status='PENDING'
     WHERE tenant_id=$1 AND id=$2`,[input.tenantId,payment.expense_id]);
  return true;
}

async function reconciliationReport(client:PoolClient,tenantId:string,reconciliationId:string) {
  const header=await client.query(
    `SELECT r.id,r.bank_account_id AS "bankAccountId",r.statement_date::text AS "statementDate",
            r.statement_balance::text AS "statementBalance",r.status,b.branch_id AS "branchId",
            b.gl_account_id AS "glAccountId",b.name AS "bankName",b.currency
       FROM accounting_bank_reconciliations r JOIN accounting_bank_accounts b
         ON b.tenant_id=r.tenant_id AND b.id=r.bank_account_id
      WHERE r.tenant_id=$1 AND r.id=$2`,[tenantId,reconciliationId]
  );
  if (!header.rowCount) fail(404,'ACCOUNTING_BANK_RECONCILIATION_NOT_FOUND','Conciliación no encontrada.');
  const h=header.rows[0];
  const result=await client.query(
    `SELECT l.id AS "journalLineId",e.id AS "journalEntryId",e.entry_number AS "entryNumber",
            e.operational_date::text AS "operationalDate",e.source_type AS "sourceType",
            e.source_id AS "sourceId",l.debit::text,l.credit::text,
            l.branch_id AS "branchId",l.cash_register_id AS "cashRegisterId",
            l.officer_user_id AS "officerUserId",m.bank_date::text AS "bankDate",
            m.bank_reference AS "bankReference",m.reconciliation_id AS "matchedInReconciliationId",
            mr.statement_date::text AS "matchedInStatementDate"
       FROM accounting_journal_lines l JOIN accounting_journal_entries e
         ON e.tenant_id=l.tenant_id AND e.id=l.entry_id
       LEFT JOIN accounting_bank_reconciliation_lines m
         ON m.tenant_id=l.tenant_id AND m.journal_line_id=l.id
       LEFT JOIN accounting_bank_reconciliations mr
         ON mr.tenant_id=m.tenant_id AND mr.id=m.reconciliation_id
      WHERE l.tenant_id=$1 AND l.account_id=$2 AND e.operational_date<=$3::date
        AND e.entry_kind='POSTING'
      ORDER BY e.operational_date,e.entry_number,l.id`,
    [tenantId,h.glAccountId,h.statementDate]
  );
  const movements=result.rows;
  const gl=movements.reduce((sum,row)=>sum+moneyToMinor(row.debit)-moneyToMinor(row.credit),0n);
  const matched=movements.filter((row)=>row.bankReference && row.bankDate<=h.statementDate
    && row.matchedInStatementDate<=h.statementDate);
  const matchedNet=matched.reduce((sum,row)=>sum+moneyToMinor(row.debit)-moneyToMinor(row.credit),0n);
  const statement=moneyToMinor(h.statementBalance);
  return {...h,glBalance:minorToMoneyText(gl),registeredMovements:movements.length,
    reconciledMovements:matched.length,unreconciledMovements:movements.length-matched.length,
    reconciledNet:minorToMoneyText(matchedNet),difference:minorToMoneyText(statement-gl),
    movements};
}

export async function listBankReconciliations(req:Request) {
  const auth=authOf(req);
  const bankAccountId=uuid.parse(req.query.bankAccountId);
  return accountingRepository.withTenant(auth.tenantId,async(client)=>{
    const selected=await bank(client,auth.tenantId,bankAccountId);
    if (!selected) fail(404,'ACCOUNTING_BANK_ACCOUNT_NOT_FOUND','Banco no encontrado.');
    assertAuthorizedBranch(req,selected.branchId);
    const result=await client.query(
      `SELECT id FROM accounting_bank_reconciliations
        WHERE tenant_id=$1 AND bank_account_id=$2 ORDER BY statement_date DESC LIMIT 24`,
      [auth.tenantId,bankAccountId]
    );
    return Promise.all(result.rows.map((row)=>reconciliationReport(client,auth.tenantId,row.id)));
  });
}

export async function createBankReconciliation(req:Request) {
  const auth=authOf(req);
  const data=reconciliationSchema.parse(req.body);
  return accountingRepository.withTenant(auth.tenantId,async(client)=>{
    const selected=await bank(client,auth.tenantId,data.bankAccountId);
    if (!selected?.isActive) fail(404,'ACCOUNTING_BANK_ACCOUNT_NOT_FOUND','Banco no encontrado.');
    assertAuthorizedBranch(req,selected.branchId);
    const inserted=await client.query(
      `INSERT INTO accounting_bank_reconciliations
       (tenant_id,bank_account_id,statement_date,statement_balance,created_by)
       VALUES ($1,$2,$3::date,$4,$5)
       ON CONFLICT (tenant_id,bank_account_id,statement_date) DO NOTHING RETURNING id`,
      [auth.tenantId,data.bankAccountId,data.statementDate,data.statementBalance,auth.userId]
    );
    const id=inserted.rows[0]?.id ?? (await client.query(
      `SELECT id FROM accounting_bank_reconciliations
        WHERE tenant_id=$1 AND bank_account_id=$2 AND statement_date=$3::date`,
      [auth.tenantId,data.bankAccountId,data.statementDate]
    )).rows[0]?.id;
    const report=await reconciliationReport(client,auth.tenantId,id);
    if (moneyToMinor(report.statementBalance)!==moneyToMinor(data.statementBalance)) {
      fail(409,'ACCOUNTING_BANK_RECONCILIATION_CONFLICT','La fecha ya tiene otro saldo bancario.');
    }
    return report;
  });
}

export async function getBankReconciliation(req:Request) {
  const auth=authOf(req);const id=uuid.parse(req.params.reconciliationId);
  return accountingRepository.withTenant(auth.tenantId,async(client)=>{
    const report=await reconciliationReport(client,auth.tenantId,id);
    assertAuthorizedBranch(req,report.branchId);
    return report;
  });
}

export async function matchBankMovement(req:Request) {
  const auth=authOf(req);const id=uuid.parse(req.params.reconciliationId);
  const data=reconciliationMatchSchema.parse(req.body);
  return accountingRepository.withTenant(auth.tenantId,async(client)=>{
    const report=await reconciliationReport(client,auth.tenantId,id);
    assertAuthorizedBranch(req,report.branchId);
    if (report.status!=='OPEN') fail(409,'ACCOUNTING_BANK_RECONCILIATION_CLOSED','Conciliación cerrada.');
    await client.query(
      `INSERT INTO accounting_bank_reconciliation_lines
       (tenant_id,reconciliation_id,journal_line_id,bank_date,bank_reference,created_by)
       VALUES ($1,$2,$3,$4::date,$5,$6)`,
      [auth.tenantId,id,data.journalLineId,data.bankDate,data.bankReference,auth.userId]
    );
    await audit(client,auth.tenantId,auth.userId,'ACCOUNTING_BANK_MOVEMENT_MATCHED',
      'accounting-bank-reconciliation',id,{journalLineId:data.journalLineId,bankDate:data.bankDate});
    return reconciliationReport(client,auth.tenantId,id);
  });
}

export async function unmatchBankMovement(req:Request) {
  const auth=authOf(req);
  const id=uuid.parse(req.params.reconciliationId);
  const journalLineId=uuid.parse(req.params.journalLineId);
  return accountingRepository.withTenant(auth.tenantId,async(client)=>{
    const report=await reconciliationReport(client,auth.tenantId,id);
    assertAuthorizedBranch(req,report.branchId);
    if(report.status!=='OPEN') fail(409,'ACCOUNTING_BANK_RECONCILIATION_CLOSED','Conciliación cerrada.');
    const removed=await client.query(
      `DELETE FROM accounting_bank_reconciliation_lines
        WHERE tenant_id=$1 AND reconciliation_id=$2 AND journal_line_id=$3 RETURNING id`,
      [auth.tenantId,id,journalLineId]
    );
    if(!removed.rowCount) fail(404,'ACCOUNTING_BANK_MATCH_NOT_FOUND','Movimiento conciliado no encontrado.');
    await audit(client,auth.tenantId,auth.userId,'ACCOUNTING_BANK_MOVEMENT_UNMATCHED',
      'accounting-bank-reconciliation',id,{journalLineId});
    return reconciliationReport(client,auth.tenantId,id);
  });
}

export async function closeBankReconciliation(req:Request) {
  const auth=authOf(req);const id=uuid.parse(req.params.reconciliationId);
  return accountingRepository.withTenant(auth.tenantId,async(client)=>{
    const bankRef=await client.query(`SELECT bank_account_id FROM accounting_bank_reconciliations
      WHERE tenant_id=$1 AND id=$2`,[auth.tenantId,id]);
    if(!bankRef.rowCount) fail(404,'ACCOUNTING_BANK_RECONCILIATION_NOT_FOUND','Conciliación no encontrada.');
    await client.query(`SELECT id FROM accounting_bank_accounts WHERE tenant_id=$1 AND id=$2 FOR UPDATE`,
      [auth.tenantId,bankRef.rows[0].bank_account_id]);
    await client.query(`SELECT id FROM accounting_bank_reconciliations WHERE tenant_id=$1 AND id=$2 FOR UPDATE`,
      [auth.tenantId,id]);
    const report=await reconciliationReport(client,auth.tenantId,id);
    assertAuthorizedBranch(req,report.branchId);
    if (report.status==='RECONCILED') return report;
    if (moneyToMinor(report.difference)!==0n || report.unreconciledMovements!==0) {
      fail(409,'ACCOUNTING_BANK_RECONCILIATION_DIFFERENCE',
        'El saldo bancario difiere del mayor o hay movimientos sin conciliar.');
    }
    await client.query(`UPDATE accounting_bank_reconciliations
      SET status='RECONCILED',closed_by=$3,closed_at=now() WHERE tenant_id=$1 AND id=$2`,
      [auth.tenantId,id,auth.userId]);
    await audit(client,auth.tenantId,auth.userId,'ACCOUNTING_BANK_RECONCILIATION_CLOSED',
      'accounting-bank-reconciliation',id,{statementDate:report.statementDate});
    return reconciliationReport(client,auth.tenantId,id);
  });
}
