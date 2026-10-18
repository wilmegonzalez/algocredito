import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { purgeTenant } from './helpers/purge-tenant.js';
import { seedCashTenant } from './helpers/cash-fixture.js';
import { nextCashOperationCode } from '../src/modules/cash/cash-denomination.repository.js';

// Source-column protection, tested with an actual nonowner in the 158→159
// harness. The full PostgreSQL runner additionally exercises these as owner.
test('PostgreSQL159: source cash identifiers are sealed', {
  skip: process.env.RUN_POSTGRES_TESTS !== '1'
}, async t => {
  assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1');
  const ownerPool = new pg.Pool({ connectionString: process.env.APP_TEST_DATABASE_URL });
  const runtimePool = new pg.Pool({ connectionString: process.env.CASH159_RUNTIME_URL ?? process.env.APP_TEST_DATABASE_URL });
  const owner = await ownerPool.connect();
  const rt = await runtimePool.connect();
  let cleanupFixtures: (()=>Promise<void>) | undefined;
  t.after(async()=> {
    try { await cleanupFixtures?.(); }
    finally { owner.release(); rt.release(); await ownerPool.end(); await runtimePool.end(); }
  });

  const f = await seedCashTenant(owner, { label: 'Guard159' });
  const other = await seedCashTenant(owner, { label: 'Other159' });
  async function context(c = rt, tenant = f.tenantId) {
    await c.query(`SELECT set_config('app.tenant_id',$1,false),set_config('app.branch_all','true',false),
      set_config('app.branch_scope_enabled','true',false)`, [tenant]);
  }
  await context(owner);
  const session = randomUUID(), pending = randomUUID(), movement = randomUUID(), payment = randomUUID();
  const delivery = randomUUID(), transfer = randomUUID(), custody = randomUUID(), customer = randomUUID(), loan = randomUUID();
  await owner.query(`INSERT INTO clients(id,tenant_id,first_name,last_name,phone,created_by,policy_version_id,policy_snapshot)
    VALUES($1,$2,'Synthetic','Guard','8095550100',$3,$4,'{}')`, [customer,f.tenantId,f.ownerId,f.policyVersionId]);
  await owner.query(`INSERT INTO loans(id,tenant_id,client_id,loan_number,principal,currency,annual_interest_rate,
    installment_count,frequency,planned_first_payment_date,total_interest,total_payable,status,created_by,policy_version_id,policy_snapshot)
    VALUES($1,$2,$3,'GUARD159',10,'DOP',0,1,'MONTHLY','2026-11-17',0,10,'DRAFT',$4,$5,'{}')`, [loan,f.tenantId,customer,f.ownerId,f.policyVersionId]);
  const pendingRegister=randomUUID();
  await owner.query(`INSERT INTO cash_registers(id,tenant_id,branch_id,code,name,currency) VALUES($1,$2,$3,'SECOND159','Second','DOP')`,[pendingRegister,f.tenantId,f.branchId]);
  for (const [id, status, code] of [[session,'OPEN','CJ-HISTORICAL'],[pending,'PENDING_FUNDING','CAJ-PROVISIONAL']]) {
    await owner.query(`INSERT INTO cash_sessions(id,tenant_id,branch_id,cash_register_id,opened_by,responsible_user_id,
      currency,operational_date,idempotency_key,session_code,status)
      VALUES($1,$2,$3,$4,$5,$5,'DOP','2026-10-17',$6,$7,$8)`, [id,f.tenantId,f.branchId,id===pending?pendingRegister:f.registerId,id===pending?f.cashierId:f.ownerId,randomUUID(),code,status]);
  }
  const insertMovement = async (c: pg.PoolClient, id: string, code: string|null) => c.query(`INSERT INTO cash_movements
    (id,tenant_id,branch_id,cash_session_id,movement_type,direction,category,amount,currency,operational_date,reason,created_by,idempotency_key,sequence_code)
    VALUES($1,$2,$3,$4,'OTHER','INFLOW','Fixture',10,'DOP','2026-10-17','Synthetic guard test',$5,$6,$7)`,
    [id,f.tenantId,f.branchId,session,f.ownerId,randomUUID(),code]);
  await insertMovement(owner,movement,'CJ-MOVEMENT');
  const insertPayment = async (c: pg.PoolClient, id: string, code: string|null) => c.query(`INSERT INTO payments
    (id,tenant_id,loan_id,receipt_number,currency,amount,payment_date,method,payment_type,received_by,status,
     operational_date,balance_before,balance_after,recorded_by,payment_channel,cash_link_status,synchronized_at,cash_sequence_code)
    VALUES($1,$2,$3,$4,'DOP',1,'2026-10-17','TRANSFER','INSTALLMENT',$5,'CONFIRMED','2026-10-17',10,9,$5,
     'IN_PERSON','LEGACY_UNLINKED',CURRENT_TIMESTAMP,$6)`, [id,f.tenantId,loan,`TEST-${id.slice(0,12)}`,f.ownerId,code]);
  await insertPayment(owner,payment,'CJ-PAYMENT');
  const vault = (await owner.query(`INSERT INTO cash_branch_vaults(tenant_id,branch_id,currency,created_by) VALUES($1,$2,'DOP',$3) RETURNING id`,[f.tenantId,f.branchId,f.officerId])).rows[0].id;
  const custodyPolicy=(await owner.query('SELECT id FROM cash_custody_policy_versions WHERE tenant_id=$1 AND is_current',[f.tenantId])).rows[0].id;
  await owner.query(`INSERT INTO cash_officer_custodies(id,tenant_id,branch_id,vault_id,officer_user_id,currency,operational_date,
    custody_code,policy_version_id,vault_balance_at_open,allocation_percent,allocated_amount,opened_by,idempotency_key)
    VALUES($1,$2,$3,$4,$5,'DOP','2026-10-17','CUS-GUARD159',$6,100,60,60,$5,$7)`,
    [custody,f.tenantId,f.branchId,vault,f.officerId,custodyPolicy,randomUUID()]);
  const insertDelivery = async (id: string, code: string|null) => owner.query(`INSERT INTO cash_fund_deliveries
    (id,tenant_id,branch_id,custody_id,cash_session_id,cash_register_id,officer_user_id,cashier_user_id,currency,
     delivery_type,direction,amount,operational_date,delivery_code,reason,registered_by,idempotency_key,sequence_code)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,'DOP','ADDITIONAL','OFFICER_TO_CASHIER',10,'2026-10-17',$9,
     'Synthetic guard delivery',$7,$10,$11)`, [id,f.tenantId,f.branchId,custody,session,f.registerId,f.officerId,f.ownerId,
      `ENT-${id.slice(0,8).toUpperCase()}`,randomUUID(),code]);
  await insertDelivery(delivery,'CJ-DELIVERY');
  const insertTransfer = async (id: string, code: string|null) => owner.query(`INSERT INTO cash_transfers
    (id,tenant_id,transfer_code,transfer_type,source_branch_id,destination_branch_id,sender_user_id,receiver_user_id,
     cash_register_id,cash_session_id,currency,amount,operational_date,reason,requested_by,idempotency_key,sequence_code)
    VALUES($1,$2,$3,'CASHIER_TO_OFFICER',$4,$4,$5,$6,$7,$8,'DOP',10,'2026-10-17','Synthetic guard transfer',$5,$9,$10)`,
    [id,f.tenantId,`TR-${id.slice(0,8).toUpperCase()}`,f.branchId,f.ownerId,f.officerId,f.registerId,session,randomUUID(),code]);
  await insertTransfer(transfer,'EG-TRANSFER');
  const oldNullMovement = randomUUID(), oldNullPayment = randomUUID(), pendingDelivery = randomUUID(), pendingTransfer = randomUUID();
  await insertMovement(owner,oldNullMovement,null); await insertPayment(owner,oldNullPayment,null);
  await insertDelivery(pendingDelivery,null); await insertTransfer(pendingTransfer,null);
  const targets = [['payments','cash_sequence_code',payment],['cash_movements','sequence_code',movement],
    ['cash_fund_deliveries','sequence_code',delivery],['cash_transfers','sequence_code',transfer],['cash_sessions','session_code',session]];
  const snapshot = async () => { const rows = []; for (const [table] of targets) rows.push((await owner.query(`SELECT to_jsonb(x)
    -'cash_identifier_created_xid_159'-'cash_identifier_confirmation_xid_159'-'cash_identifier_pending_159' AS row
    FROM ${table} x WHERE tenant_id=$1 ORDER BY id`, [f.tenantId])).rows); return rows; };
  cleanupFixtures=async()=> {
    await purgeTenant(owner,f.tenantId); await purgeTenant(owner,other.tenantId);
    await owner.query('DELETE FROM users WHERE id=ANY($1::uuid[])',[[f.ownerId,f.cashierId,f.officerId,other.ownerId,other.cashierId,other.officerId]]);
  };
  const before = await snapshot();
  if (process.env.CASH159_UPGRADE === '1') {
    assert.equal(Number((await owner.query('SELECT max(version) AS v FROM schema_migrations')).rows[0].v),158);
    if (process.env.CASH159_RED !== '1') {
      for (const kind of ['preflight','upgrade','verify']) {
        const sql=readFileSync(new URL(`../../database/algocredito_${kind}_159_cash_operation_identifier_guards.sql`,import.meta.url),'utf8').replace(/^\\set.*$/mg,'');
        await owner.query(sql);
      }
      assert.deepEqual(await snapshot(), before, 'upgrade must not change any historical field');
      for (const [table] of targets.filter(([table])=>table!=='cash_transfers')) {
        const col=table==='cash_sessions'?'cash_identifier_pending_159':table==='cash_fund_deliveries'?'cash_identifier_confirmation_xid_159':'cash_identifier_created_xid_159';
        assert.equal((await owner.query(`SELECT count(*)::int AS n FROM ${table} WHERE tenant_id=$1 AND ${col} IS NOT NULL`,[f.tenantId])).rows[0].n,0);
      }
    }
  }
  await context();
  const issue = (c = rt, kind:'INCOME'|'EGRESS'='INCOME') => nextCashOperationCode(c,{tenantId:f.tenantId,kind,operationalDate:'2026-10-17'});
  async function transaction(work:()=>Promise<void>) { await rt.query('BEGIN'); try { await work(); } finally {await rt.query('ROLLBACK');} }
  async function denied(sql:string, values:unknown[] = []) {
    await rt.query('SAVEPOINT denied');
    try { await assert.rejects(rt.query(sql,values), {code:'P0001', message:'CASH_OPERATION_CODE_IMMUTABLE'}); }
    finally {await rt.query('ROLLBACK TO SAVEPOINT denied'); await rt.query('RELEASE SAVEPOINT denied');}
  }
  for (const [table,column,id] of targets) {
    await t.test(`${table}: nonowner rejects historical replacement/removal; same value is safe`,()=>transaction(async()=>{
      for (const code of ['HISTORY-PROBE',null]) await denied(`UPDATE ${table} SET ${column}=$2 WHERE id=$1`,[id,code]);
      assert.equal((await rt.query(`UPDATE ${table} SET ${column}=${column} WHERE id=$1`,[id])).rowCount,1);
    }));
  }
  if(process.env.CASH159_RED==='1') return;
  await t.test('historical NULL payments/movements cannot be backfilled even with fresh reservation',()=>transaction(async()=>{
    const code=await issue();
    await denied('UPDATE payments SET cash_sequence_code=$2 WHERE id=$1',[oldNullPayment,code]);
    await denied('UPDATE cash_movements SET sequence_code=$2 WHERE id=$1',[oldNullMovement,code]);
  }));
  await t.test('initial assignment requires fresh matching reservation; savepoints, retries and rollback',()=>transaction(async()=>{
    for(const kind of ['payment','movement']) {
      const id=randomUUID(); await (kind==='payment'?insertPayment(rt,id,null):insertMovement(rt,id,null));
      const table=kind==='payment'?'payments':'cash_movements', column=kind==='payment'?'cash_sequence_code':'sequence_code';
      await denied(`UPDATE ${table} SET ${column}='CJ-NOT-RESERVED' WHERE id=$1`,[id]);
      const wrong=await issue(rt,'EGRESS'); await denied(`UPDATE ${table} SET ${column}=$2 WHERE id=$1`,[id,wrong]);
      const code=await issue(); await rt.query('SAVEPOINT initial_assignment');
      await rt.query(`UPDATE ${table} SET ${column}=$2 WHERE id=$1`,[id,code]);
      await rt.query(`UPDATE ${table} SET ${column}=$2 WHERE id=$1`,[id,code]);
      await denied(`UPDATE ${table} SET ${column}=$2 WHERE id=$1`,[id,await issue()]);
      await rt.query('ROLLBACK TO SAVEPOINT initial_assignment');
      await rt.query(`UPDATE ${table} SET ${column}=$2 WHERE id=$1`,[id,code]);
      await denied(`UPDATE ${table} SET cash_identifier_created_xid_159=NULL WHERE id=$1`,[id]);
    }
  }));
  await t.test('pending delivery can confirm, then assign once in that transaction',()=>transaction(async()=>{
    await rt.query(`UPDATE cash_fund_deliveries SET status='CONFIRMED',confirmed_by=$2,
      confirmed_at=now(),confirmed_amount=amount WHERE id=$1`,[pendingDelivery,f.ownerId]);
    await rt.query(`UPDATE cash_fund_deliveries SET sequence_code=$2 WHERE id=$1`,[pendingDelivery,await issue()]);
    await denied(`UPDATE cash_fund_deliveries SET sequence_code=$2 WHERE id=$1`,[pendingDelivery,await issue()]);
    await denied(`UPDATE cash_fund_deliveries SET cash_identifier_confirmation_xid_159=NULL WHERE id=$1`,[pendingDelivery]);
  }));
  await t.test('pending transfer only assigns during dispatch, not before or afterward',()=>transaction(async()=>{
    const code=await issue(rt,'EGRESS');
    await denied(`UPDATE cash_transfers SET sequence_code=$2 WHERE id=$1`,[pendingTransfer,code]);
    await rt.query(`UPDATE cash_transfers SET status='DISPATCHED',dispatched_by=$2,dispatched_at=now(),sequence_code=$3
      WHERE id=$1`,[pendingTransfer,f.ownerId,code]);
    await denied(`UPDATE cash_transfers SET sequence_code=$2 WHERE id=$1`,[pendingTransfer,await issue(rt,'EGRESS')]);
  }));
  await t.test('session provisional code assigns on activation once; cannot reopen the identifier seal',()=>transaction(async()=>{
    await rt.query(`UPDATE cash_sessions SET status='OPEN',session_code=$2 WHERE id=$1`,[pending,await issue()]);
    await denied('UPDATE cash_sessions SET session_code=$2 WHERE id=$1',[pending,await issue()]);
    await denied('UPDATE cash_sessions SET cash_identifier_pending_159=true WHERE id=$1',[pending]);
    // Guard the identifier even if another lifecycle guard currently permits this status dance.
    await rt.query(`UPDATE cash_sessions SET status='PENDING_FUNDING' WHERE id=$1`,[session]);
    await denied(`UPDATE cash_sessions SET status='OPEN',session_code=$2 WHERE id=$1`,[session,await issue()]);
  }));
  await t.test('committed reservation cannot authorize a later initial assignment',async()=>{
    await rt.query('BEGIN'); const old=await issue(); await rt.query('COMMIT');
    await transaction(async()=> {const id=randomUUID(); await insertMovement(rt,id,null);
      await denied('UPDATE cash_movements SET sequence_code=$2 WHERE id=$1',[id,old]);});
  });
  await t.test('RLS and minimum privileges remain effective',()=>transaction(async()=>{
    await context(rt,other.tenantId);
    for(const [table,column,id] of targets) {
      assert.equal((await rt.query(`SELECT id FROM ${table} WHERE id=$1`,[id])).rowCount,0);
      assert.equal((await rt.query(`UPDATE ${table} SET ${column}=${column} WHERE id=$1`,[id])).rowCount,0);
    }
    await context();
    const roles=await rt.query('SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user');
    assert.deepEqual(roles.rows[0],{rolsuper:false,rolbypassrls:false});
    if(process.env.CASH159_RUNTIME_URL) {
      await rt.query('SAVEPOINT privileges');
      await assert.rejects(rt.query('ALTER TABLE cash_movements DISABLE TRIGGER cash_operation_identifier_159'),{code:'42501'});
      await rt.query('ROLLBACK TO SAVEPOINT privileges');
      await assert.rejects(rt.query("SET session_replication_role='replica'"),{code:'42501'});
      await rt.query('ROLLBACK TO SAVEPOINT privileges');
    }
  }));
  await t.test('repeat159 preserves all business data and original provenance',async()=>{
    await context(owner);
    const provenance = async()=> { const result=[]; for(const [table] of targets) result.push((await owner.query(`SELECT to_jsonb(x) AS row FROM ${table} x WHERE tenant_id=$1 ORDER BY id`,[f.tenantId])).rows); return result; };
    const original=await provenance();
    // A baseline newer than 159 carries only its baseline_vNNN ledger row. Simulate
    // the historical 159 row so SQL159 repeats as on a history-upgraded database,
    // and remove it afterwards; data and provenance assertions are unchanged.
    const simulatedLedger=!(await owner.query('SELECT 1 FROM schema_migrations WHERE version IN (158,159)')).rowCount;
    if(simulatedLedger) await owner.query(`INSERT INTO schema_migrations(version,name) VALUES(159,'cash_operation_identifier_guards')`);
    try {
      for(let i=0;i<2;i++) for(const kind of ['preflight','upgrade','verify']) {
        const sql=readFileSync(new URL(`../../database/algocredito_${kind}_159_cash_operation_identifier_guards.sql`,import.meta.url),'utf8').replace(/^\\set.*$/mg,'');
        await owner.query(sql);
      }
    } finally {
      if(simulatedLedger) await owner.query(`DELETE FROM schema_migrations WHERE version=159 AND name='cash_operation_identifier_guards'`);
    }
    assert.deepEqual(await snapshot(),before);
    assert.deepEqual(await provenance(),original,'repeat preserves every field, including sealed transaction provenance');
  });
});
