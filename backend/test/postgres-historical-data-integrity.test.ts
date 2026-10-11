import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import pg, { type PoolClient } from 'pg';
import express from 'express';
import { once } from 'node:events';
import { performance } from 'node:perf_hooks';
import * as reportData from '../src/modules/financial-reporting/financial-reporting.repository.js';
import { financialReportingRouter } from '../src/modules/financial-reporting/financial-reporting.routes.js';
import { unzipSync, strFromU8 } from 'fflate';
import { pool, withTenant } from '../src/core/database/database.js';
import { fakeRequest, seedCashTenant, withBranch, type CashFixture } from './helpers/cash-fixture.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import * as journal from '../src/modules/accounting/accounting-journal.service.js';
import * as accounting from '../src/modules/accounting/accounting.service.js';
import * as reporting from '../src/modules/financial-reporting/financial-reporting.service.js';
import * as reversals from '../src/modules/accounting/accounting-manual-reversal.service.js';
import * as daily from '../src/modules/reconciliation/reconciliation.service.js';
import * as operations from '../src/modules/accounting/operational-accounting.service.js';
import * as cash from '../src/modules/cash/cash.service.js';

// Audit evidence, not a new ledger/reconciliation engine. Only existing services
// produce facts; sums below check accounting identities, never business rules.
test('PostgreSQL Audit15: historical authorities and cross-module evidence', {
  skip: process.env.RUN_POSTGRES_TESTS !== '1'
}, async t => {
  assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1');
  const setupPool = process.env.DASHBOARD_TEST_ADMIN_URL
    ? new pg.Pool({ connectionString: process.env.DASHBOARD_TEST_ADMIN_URL }) : pool;
  const fixtures: CashFixture[] = [];
  t.after(async () => {
    if (setupPool === pool) {
      const c = await pool.connect();
      try {
        for (const f of fixtures) await purgeTenant(c, f.tenantId);
        await c.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [fixtures.flatMap(f => [f.ownerId,f.officerId,f.cashierId])]);
      } finally { c.release(); }
    }
    // Non-owner runs destroy the entire temporary cluster using the runner trap.
    await pool.end(); if (setupPool !== pool) await setupPool.end();
  });
  async function fixture(label: string) {
    const c = await setupPool.connect();
    try {
      const f = await seedCashTenant(c, { label }); fixtures.push(f);
      await c.query('UPDATE organizations SET cash_module_enabled=false WHERE id=$1',[f.tenantId]);
      return f;
    } finally { c.release(); }
  }
  const a = await fixture('HistoryAuditA'), b = await fixture('HistoryAuditB');
  const q = (f: CashFixture, sql: string, values: unknown[] = []) => withBranch(f,()=>withTenant(f.tenantId,c=>c.query(sql,values)));
  function req(f: CashFixture, body: unknown = {}, params: Record<string,string> = {}, query: Record<string,unknown> = {}, actor = f.ownerId, key?: string) {
    const r = fakeRequest(f,actor,{role:'OWNER',permissions:['*'],body,params}) as Request;
    r.query = query as Request['query'];
    r.get = ((name: string)=>name.toLowerCase()==='idempotency-key'?key:undefined) as Request['get'];
    return r;
  }
  const run = <T>(f: CashFixture, action: ()=>Promise<T>) => withBranch(f,action);
  const account = async (f: CashFixture, code: string) => (await q(f,'SELECT id FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND code=$2',[f.tenantId,code])).rows[0].id as string;
  async function draft(f: CashFixture, date: string, amount: string) {
    return run(f,async()=>journal.createManualEntry(req(f,{branchId:f.branchId,accountingDate:date,description:'Synthetic historical audit',
      lines:[{accountId:await account(f,'5300'),debit:amount},{accountId:await account(f,'2320'),credit:amount}]},{},{},f.ownerId,randomUUID())));
  }
  const post = (f: CashFixture,id: string) => run(f,()=>journal.postManualEntry(req(f,{}, {manualEntryId:id},{},f.officerId)));
  type LedgerPage = {rows:Array<{lineId:string;entryId:string;runningBalance:string;debit:string;credit:string}>;openingBalance:string;total:number};
  const readLedger = (f: CashFixture, query: Record<string, unknown>) => run(f, () =>
    reporting.getStatement(req(f, {}, {statement:'GENERAL_LEDGER'}, query))) as Promise<LedgerPage>;
  const ledger = (f: CashFixture,accountId: string,page=1,limit=1,to='2001-01-31') =>
    readLedger(f,{accountId,from:'2001-01-01',to,page,limit,currency:'DOP'});
  const expense = await account(a,'5300');
  const initial = await draft(a,'2000-12-31','50.00'); await post(a,initial.id);
  for(const [date,amount] of [['2001-01-01','100.00'],['2001-01-02','200.00'],['2001-01-03','300.00']]) {
    const d=await draft(a,date,amount); await post(a,d.id);
  }
  await t.test('runtime identity: no superuser/bypass; separate runner has no ownership',async()=>{
    const row=(await q(a,`SELECT current_user,session_user,r.rolsuper,r.rolbypassrls,
      (SELECT bool_or(pg_has_role(current_user,c.relowner,'MEMBER')) FROM pg_class c
       WHERE c.relname IN ('accounting_journal_entries','audit_logs')) owns,
      (SELECT bool_and(c.relrowsecurity AND c.relforcerowsecurity) FROM pg_class c
       WHERE c.relname IN ('accounting_journal_entries','payments')) rls
      FROM pg_roles r WHERE r.rolname=current_user`)).rows[0];
    assert.equal(row.rolsuper,false);assert.equal(row.rolbypassrls,false);assert.equal(row.rls,true);
    if(setupPool!==pool) assert.equal(row.owns,false);
    t.diagnostic(`runtime=${row.current_user}; session=${row.session_user}; owner=${row.owns}`);
  });
  await t.test('whole-range balance agrees with canonical account ledger',async()=>{
    const all=await ledger(a,expense,1,100);
    assert.equal(all.openingBalance,'50.00');assert.equal(all.total,3);
    assert.deepEqual(all.rows.map(r=>r.runningBalance),['150.00','350.00','650.00']);
    const official=await run(a,()=>accounting.generalLedger(req(a,{}, {},{accountId:expense,from:'2001-01-01',to:'2001-01-31',currency:'DOP'})));
    assert.equal(official.lines.at(-1)?.runningBalance,'650.00');
  });
  await t.test('H15-01: running balances remain identical across pages',async()=>{
    const all=await ledger(a,expense,1,100);const pages=[];
    for(let page=1;page<=3;page++) pages.push((await ledger(a,expense,page,1)).rows[0]);
    assert.deepEqual(pages.map(r=>r.lineId),all.rows.map(r=>r.lineId));
    t.diagnostic(`expected=${all.rows.map(r=>r.runningBalance)}; paged=${pages.map(r=>r.runningBalance)}`);
    assert.deepEqual(pages.map(r=>r.runningBalance),all.rows.map(r=>r.runningBalance),
      'A page boundary must not discard earlier posted movements of the same filter');
  });
  await t.test('export includes the entire filtered ledger with correct cumulative values',async()=>{
    const x=await run(a,()=>reporting.exportStatement(req(a,{}, {statement:'GENERAL_LEDGER'},
      {accountId:expense,from:'2001-01-01',to:'2001-01-31',currency:'DOP',page:3,limit:1,format:'xlsx'})));
    const sheets=Object.entries(unzipSync(x.buffer)).filter(([path])=>/^xl\/worksheets\/sheet\d+\.xml$/.test(path));
    const xml=sheets.map(([,bytes])=>strFromU8(bytes)).join('\n');
    for(const value of ['150','350','650']) assert.match(xml,new RegExp(`<v>${value}(?:\\.0+)?</v>`),`${value} in exported ledger`);
  });
  await t.test('GL-04/06/12/21: page sizes, partial final page and repeatable order', async () => {
    const whole = await ledger(a, expense, 1, 100);
    for (const size of [1, 2, 3, 100]) {
      const collected: typeof whole.rows = [];
      for (let page = 1; page <= Math.ceil(whole.total / size); page++) {
        const result = await ledger(a, expense, page, size);
        assert.equal(result.total, 3); collected.push(...result.rows);
      }
      assert.deepEqual(collected, whole.rows);
    }
    assert.deepEqual((await ledger(a, expense, 2, 2)).rows.map(r => r.runningBalance), ['650.00']);
    assert.deepEqual(await ledger(a, expense, 1, 100), whole);
  });
  await t.test('GL-05/07/08/24: empty period and out-of-range page retain opening/metadata contract', async () => {
    const outside = await ledger(a, expense, 9, 1);
    assert.equal(outside.openingBalance, '50.00'); assert.deepEqual(outside.rows, []);
    // Existing COUNT OVER metadata returns zero when there is no page row.
    assert.equal(outside.total, 0);
    const empty = await readLedger(a,{accountId:expense,from:'2000-01-01',to:'2000-01-31',currency:'DOP',page:1,limit:2});
    assert.equal(empty.openingBalance, '0.00'); assert.deepEqual(empty.rows, []);
    const carried = await readLedger(a,{accountId:expense,from:'2001-04-01',to:'2001-04-30',currency:'DOP',page:1,limit:2});
    assert.equal(carried.openingBalance, '650.00'); assert.deepEqual(carried.rows, []);
  });
  await t.test('GL-09/10: credit-normal account retains signed debit-minus-credit convention', async () => {
    const payable = await account(a, '2320');
    const result = await ledger(a, payable, 1, 100);
    assert.equal(result.openingBalance, '-50.00');
    assert.deepEqual(result.rows.map(r => r.runningBalance), ['-150.00','-350.00','-650.00']);
    assert.deepEqual((await ledger(a, payable, 3)).rows, result.rows.slice(2));
  });
  await t.test('GL-13/14/15: period boundaries carry opening, not fictitious movements', async () => {
    const feb = await readLedger(a,{accountId:expense,from:'2001-02-01',to:'2001-02-28',currency:'DOP',page:1,limit:1});
    assert.equal(feb.openingBalance,'650.00'); assert.deepEqual(feb.rows,[]);
    const year = await readLedger(a,{accountId:expense,from:'2000-12-31',to:'2001-01-01',currency:'DOP',page:2,limit:1});
    assert.equal(year.openingBalance,'0.00');
    assert.deepEqual(year.rows.map((r: {runningBalance:string})=>r.runningBalance),['150.00']);
  });
  await t.test('GL-11/12: same date/entry orders tied lines by stable line UUID', async () => {
    const c = await fixture('LedgerTie');
    const debit = await account(c,'5300'), credit = await account(c,'2320');
    const d = await run(c, () => journal.createManualEntry(req(c,{branchId:c.branchId,accountingDate:'2002-01-01',description:'Synthetic tied lines',
      lines:[{accountId:debit,debit:'11.00'},{accountId:debit,debit:'22.00'},{accountId:credit,credit:'33.00'}]}, {}, {}, c.ownerId, randomUUID())));
    await post(c,d.id);
    const query = (page:number,limit:number)=>readLedger(c,{accountId:debit,from:'2002-01-01',to:'2002-01-01',currency:'DOP',page,limit});
    const all=await query(1,100);
    assert.equal(all.rows.length,2);assert.equal(all.rows[0].entryId,all.rows[1].entryId);
    assert.ok(all.rows[0].lineId < all.rows[1].lineId);
    assert.equal(all.rows[1].runningBalance,'33.00');
    assert.deepEqual([...(await query(1,1)).rows,...(await query(2,1)).rows],all.rows);
    assert.deepEqual((await query(1,100)).rows,all.rows);
  });
  await t.test('GL filters: subtree and branch dimensions retain their opening universe', async () => {
    const parent = (await q(a,'SELECT parent_id id FROM accounting_chart_of_accounts WHERE tenant_id=$1 AND id=$2',[a.tenantId,expense])).rows[0].id as string;
    const result=await ledger(a,parent,2,1);
    assert.deepEqual(result.rows.map(r=>r.runningBalance),['350.00']);
    const filtered=await readLedger(a,{accountId:expense,from:'2001-01-01',to:'2001-01-31',currency:'DOP',branchId:a.branchId,page:3,limit:1});
    assert.equal(filtered.openingBalance,'50.00');assert.equal(filtered.rows[0].runningBalance,'650.00');
    const limited = {...a,branchContext:{...a.branchContext,canViewAll:false,allowedBranchIds:[a.branchId]}};
    await assert.rejects(readLedger(limited,{accountId:expense,from:'2001-01-01',to:'2001-01-31',currency:'DOP',branchId:b.branchId}),
      (e:unknown)=>typeof e==='object' && e!==null && 'status' in e && e.status===403);
  });
  await t.test('GL-18: HTTP caller without accounting.view cannot invoke the reader', async () => {
    const app=express();app.use((request,_response,next)=>{Object.assign(request,{auth:{tenantId:a.tenantId,userId:a.ownerId,role:'CUSTOM',permissions:[]}});next();});
    app.use('/api',financialReportingRouter);
    const server=app.listen(0,'127.0.0.1');await once(server,'listening');
    try {
      const address=server.address();assert.ok(address&&typeof address==='object');
      const response=await fetch(`http://127.0.0.1:${address.port}/api/accounting/financial-statements/GENERAL_LEDGER?accountId=${expense}`);
      assert.equal(response.status,403);
    } finally {await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
  });
  await t.test('GL-22/23: query succeeds in read-only transaction without changing journal facts', async () => {
    const digest=()=>q(a,`SELECT md5(string_agg(row_to_json(l)::text,',' ORDER BY l.id)) value FROM accounting_journal_lines l WHERE tenant_id=$1`,[a.tenantId]);
    const before=(await digest()).rows[0].value;
    await withBranch(a,()=>withTenant(a.tenantId,async client=>{
      const result=await reportData.accountEntryLines(client,a.tenantId,{currency:'DOP',branchId:null,allowedBranchIds:null,
        productId:null,officerUserId:null,cashRegisterId:null,bankAccountId:null},[expense],'2001-01-01','2001-01-31',1,2,{runningBalance:true});
      assert.equal(result.rows[0].runningBalance,'650.00');
    },{readOnlySnapshot:true}));
    assert.equal((await digest()).rows[0].value,before);
  });
  await t.test('GL-25: representative volume and old/new SQL execution plans', async () => {
    const c=await fixture('LedgerVolume'), debit=await account(c,'5300'),credit=await account(c,'2320');
    // Canonical producers create 50 real posted journals, 10,000 balanced lines.
    for(let i=0;i<50;i++){
      const lines=Array.from({length:100},()=>[{accountId:debit,debit:'0.01'},{accountId:credit,credit:'0.01'}]).flat();
      const d=await run(c,()=>journal.createManualEntry(req(c,{branchId:c.branchId,accountingDate:'2003-01-01',description:'Synthetic volume',lines},{},{},c.ownerId,randomUUID())));
      await post(c,d.id);
    }
    await withBranch(c,()=>withTenant(c.tenantId,async client=>{
      const filters={currency:'DOP',branchId:null,allowedBranchIds:null,productId:null,officerUserId:null,cashRegisterId:null,bankAccountId:null};
      const captured:Array<{sql:string;values:unknown[]}>=[];
      const probe={query(sql:string,values:unknown[]){
        captured.push({sql,values});return client.query(sql,values);
      }} as unknown as PoolClient;
      await reportData.accountSums(probe,c.tenantId,filters,[{from:null,to:'2002-12-31'}]);
      await reportData.accountEntryLines(probe,c.tenantId,filters,[debit],'2003-01-01','2003-01-31',50,4950);
      const result=await reportData.accountEntryLines(probe,c.tenantId,filters,[debit],'2003-01-01','2003-01-31',50,4950,{runningBalance:true});
      assert.equal(result.total,5000);assert.equal(result.rows.length,50);assert.equal(result.rows.at(-1)?.runningBalance,'50.00');
      const timings=[];
      for(const item of captured){
        const begin=performance.now();
        const plan=(await client.query('EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) '+item.sql,item.values)).rows[0]['QUERY PLAN'][0];
        const nodes:Array<{type:string;rows:number;loops:number;sortKB:number}>=[];
        function walk(node:Record<string,unknown>){nodes.push({type:String(node['Node Type']),rows:Number(node['Actual Rows']),loops:Number(node['Actual Loops']),sortKB:Number(node['Sort Space Used']??0)});
          for(const child of (node.Plans??[]) as Array<Record<string,unknown>>)walk(child);}
        walk(plan.Plan);
        if (timings.length === 2) assert.ok(nodes.filter(node=>node.type==='WindowAgg').every(node=>node.loops===1),
          'the full running balance must not be recalculated for each page row');
        timings.push({executionMs:plan['Execution Time'],planningMs:plan['Planning Time'],roundTripMs:performance.now()-begin,nodes});
      }
      t.diagnostic('GL-25 synthetic benchmark '+JSON.stringify({lines:10000,eligible:5000,offset:4950,limit:50,plans:timings}));
    },{readOnlySnapshot:true}));
  });
  await t.test('another tenant cannot access the historical account; journal remains balanced',async()=>{
    await assert.rejects(ledger(b,expense),e=>(e as {code?:string}).code==='ACCOUNTING_ACCOUNT_NOT_FOUND');
    const unbalanced=(await q(a,`SELECT e.id FROM accounting_journal_entries e JOIN accounting_journal_lines l
      ON l.tenant_id=e.tenant_id AND l.entry_id=e.id WHERE e.tenant_id=$1
      GROUP BY e.id,e.currency HAVING sum(l.debit)<>sum(l.credit)`,[a.tenantId])).rows;
    assert.deepEqual(unbalanced,[]);
  });
  await t.test('pending reversal does not change balances; concurrent approvals produce one compensator',async()=>{
    const d=await draft(a,'2001-02-01','40.00');const p=await post(a,d.id);
    const request=await run(a,()=>reversals.requestManualReversal(req(a,{reason:'Synthetic incorrect entry',accountingDate:'2001-02-02'},
      {manualEntryId:d.id},{},a.officerId)));
    const before=await ledger(a,expense,1,100,'2001-02-02');assert.equal(before.rows.at(-1)?.runningBalance,'690.00');
    const results=await Promise.allSettled([1,2].map(()=>run(a,()=>reversals.approveManualReversal(req(a,{}, {requestId:String(request.id)})))));
    assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
    const rows=(await q(a,'SELECT id FROM accounting_journal_entries WHERE tenant_id=$1 AND reversal_of_entry_id=$2',[a.tenantId,p.journalEntryId])).rows;
    assert.equal(rows.length,1);
    assert.equal((await ledger(a,expense,1,100,'2001-02-02')).rows.at(-1)?.runningBalance,'650.00');
    assert.equal((await ledger(a,expense,1,100,'2001-02-01')).rows.at(-1)?.runningBalance,'690.00','as-of before reversal includes original');
    assert.deepEqual((await ledger(a,expense,1,100)).rows.map(r=>r.runningBalance),['150.00','350.00','650.00']);
  });
  await t.test('material facts have no orphan lines/events; originals survive reversal',async()=>{
    const counts=(await q(a,`SELECT
      (SELECT count(*)::int FROM accounting_journal_lines l LEFT JOIN accounting_journal_entries e
       ON e.tenant_id=l.tenant_id AND e.id=l.entry_id WHERE l.tenant_id=$1 AND e.id IS NULL) lines,
      (SELECT count(*)::int FROM accounting_journal_entries e LEFT JOIN accounting_events v
       ON v.tenant_id=e.tenant_id AND v.id=e.event_id WHERE e.tenant_id=$1 AND e.event_id IS NOT NULL AND v.id IS NULL) events,
      (SELECT count(*)::int FROM accounting_journal_entries r LEFT JOIN accounting_journal_entries o
       ON o.tenant_id=r.tenant_id AND o.id=r.reversal_of_entry_id WHERE r.tenant_id=$1 AND r.reversal_of_entry_id IS NOT NULL AND o.id IS NULL) reversals`,[a.tenantId])).rows[0];
    assert.deepEqual(counts,{lines:0,events:0,reversals:0});
  });
  await t.test('H15-02: reclose preserves the original round and current-row compatibility',async()=>{
    const date=(await q(b,'SELECT (now() AT TIME ZONE timezone)::date::text d FROM organizations WHERE id=$1',[b.tenantId])).rows[0].d as string;
    await q(b,'UPDATE organizations SET cash_module_enabled=true WHERE id=$1',[b.tenantId]);
    await run(b,()=>daily.closeDay(req(b,{operationalDate:date,notes:'First synthetic round'})));
    const first=(await run(b,()=>daily.dayHistory(req(b,{}, {},{limit:10}))))[0];
    await run(b,()=>daily.reopenDay(req(b,{operationalDate:date,reason:'Authorized synthetic recheck'})));
    const opened=(await run(b,()=>daily.dayHistory(req(b,{}, {},{limit:10}))))[0];
    assert.deepEqual(opened.summary,first.summary);
    await run(b,()=>cash.openSession(req(b,{cashRegisterId:b.registerId,idempotencyKey:randomUUID()})));
    await run(b,()=>daily.closeDay(req(b,{operationalDate:date,acknowledgePending:true,notes:'Second synthetic round'})));
    const history=await run(b,()=>daily.dayHistory(req(b,{}, {},{limit:10})));assert.equal(history.length,1);
    assert.notDeepEqual(history[0].summary,first.summary);
    const audits=(await q(b,"SELECT action,metadata FROM audit_logs WHERE tenant_id=$1 AND action IN ('OPERATIONAL_DAY_CLOSED','OPERATIONAL_DAY_REOPENED') ORDER BY created_at,id",[b.tenantId])).rows;
    assert.equal(audits.length,3);assert.ok(audits.every(row=>!('summary' in row.metadata)));
    const rounds=await run(b,()=>daily.dayHistory(req(b,{}, {},{limit:10,rounds:'true',operationalDate:date})));
    assert.equal(rounds.length,2);assert.deepEqual(rounds[1].summary,first.summary);
    assert.deepEqual(rounds.map(r=>r.roundNumber),[2,1]);
    assert.ok(audits.every(row=>row.metadata.roundId));
    t.diagnostic('current row reflects reclose; both immutable snapshots and reopening reference remain available');
  });
  await t.test('currency and year boundary use distinct legitimate books',async()=>{
    await run(a,async()=>operations.createExpense(req(a,{branchId:a.branchId,businessDate:'2001-12-31',currency:'USD',
      expenseAccountId:expense,payableAccountId:await account(a,'2320'),baseAmount:'7.25',taxAmount:'0',withholdingAmount:'0',
      description:'Synthetic USD year-end',idempotencyKey:randomUUID()})));
    const usd=await run(a,()=>accounting.generalLedger(req(a,{}, {},{accountId:expense,from:'2002-01-01',to:'2002-01-31',currency:'USD'})));
    assert.equal(usd.openingBalance,'7.25');assert.equal(usd.lines.length,0);
    const dop=await ledger(a,expense,1,100,'2001-12-31');assert.equal(dop.rows.at(-1)?.runningBalance,'650.00');
  });
});
