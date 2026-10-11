import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import pg from 'pg';
import express from 'express';
import { once } from 'node:events';
import { performance } from 'node:perf_hooks';
import { reconciliationRouter } from '../src/modules/reconciliation/reconciliation.routes.js';
import { runWithBranchContext } from '../src/core/database/branch-request-context.js';
import { pool, withTenant } from '../src/core/database/database.js';
import { fakeRequest, seedCashTenant, withBranch, type CashFixture } from './helpers/cash-fixture.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import * as daily from '../src/modules/reconciliation/reconciliation.service.js';
import * as cash from '../src/modules/cash/cash.service.js';

test('PostgreSQL H15-02: immutable operational closing rounds', {
  skip: process.env.RUN_POSTGRES_TESTS !== '1'
}, async t => {
  assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1');
  const setup = process.env.DASHBOARD_TEST_ADMIN_URL
    ? new pg.Pool({ connectionString: process.env.DASHBOARD_TEST_ADMIN_URL }) : pool;
  const fixtures: CashFixture[] = [];
  t.after(async () => {
    if (setup === pool) {
      const c = await pool.connect();
      try {
        for (const f of fixtures) await purgeTenant(c, f.tenantId);
        await c.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [fixtures.flatMap(f => [f.ownerId,f.officerId,f.cashierId])]);
      } finally { c.release(); }
    }
    await pool.end(); if (setup !== pool) await setup.end();
  });
  const c = await setup.connect();
  let a: CashFixture;
  try { a = await seedCashTenant(c,{label:'ClosingRoundsA'}); fixtures.push(a); }
  finally { c.release(); }
  const req = (body: unknown = {}, query: Record<string,unknown> = {}) => {
    const r = fakeRequest(a,a.ownerId,{role:'OWNER',permissions:['*'],body}) as Request;
    r.query = query as Request['query']; return r;
  };
  const run = <T>(action:()=>Promise<T>) => withBranch(a,action);
  const q = (sql: string, values: unknown[] = []) => run(()=>withTenant(a.tenantId,c=>c.query(sql,values)));
  const history = (query: Record<string,unknown> = {}) => run(()=>daily.dayHistory(req({}, {rounds:'true',limit:90,...query})));
  const close = (d: string) => run(()=>daily.closeDay(req({operationalDate:d,acknowledgePending:true,notes:'Confirmed synthetic round'})));
  const reopen = (d: string) => run(()=>daily.reopenDay(req({operationalDate:d,reason:'Authorized synthetic reopening'})));
  const code = (e: unknown) => String((e as {code?:string})?.code);
  const state = (d: string) => run(()=>daily.dayStatus(req({}, {operationalDate:d})));
  const date = (await run(()=>withTenant(a.tenantId,c=>c.query(
    'SELECT (now() AT TIME ZONE timezone)::date::text d FROM organizations WHERE id=$1',[a.tenantId])))).rows[0].d as string;
  await t.test('H15-02 RED → GREEN: first and second original snapshots remain queryable', async () => {
    await run(()=>daily.closeDay(req({operationalDate:date,notes:'Original first round'})));
    const first = (await run(()=>daily.dayHistory(req({}, {limit:10,rounds:'true'}))))[0];
    await run(()=>daily.reopenDay(req({operationalDate:date,reason:'Authorized new operations'})));
    await run(()=>cash.openSession(req({cashRegisterId:a.registerId,idempotencyKey:randomUUID()})));
    await run(()=>daily.closeDay(req({operationalDate:date,acknowledgePending:true,notes:'Second distinct round'})));
    const history = await run(()=>daily.dayHistory(req({}, {limit:10,rounds:'true'})));
    assert.equal(history.length,2,'Reclose must preserve two distinct historical rounds');
    assert.deepEqual(history[1].summary,first.summary);
    assert.notDeepEqual(history[0].summary,first.summary);
  });
  const originalRounds = await history({operationalDate:date});
  const digest = originalRounds.map(r => JSON.stringify({id:r.roundId,summary:r.summary,closedAt:r.closedAt,closedBy:r.closedBy,notes:r.closingNotes}));
  await t.test('01/04/07/08/09: stable IDs, ordinal and current round',async()=>{
    assert.deepEqual(originalRounds.map(r=>r.roundNumber),[2,1]);
    assert.equal(new Set(originalRounds.map(r=>r.roundId)).size,2);
    assert.equal(originalRounds[0].isCurrent,true); assert.equal(originalRounds[1].isCurrent,false);
    for (const r of originalRounds) assert.equal((await history({roundId:r.roundId}))[0].roundId,r.roundId);
    const current = await state(date); assert.equal(current.closure.roundId,originalRounds[0].roundId);
    assert.equal(current.closure.status,'CLOSED');
  });
  await t.test('03/10/11/12: three rounds and reopened current state',async()=>{
    await reopen(date);
    assert.equal((await state(date)).closure.status,'REOPENED');
    assert.ok((await history({operationalDate:date})).every(r=>!r.isCurrent));
    await close(date);
    const all=await history({operationalDate:date}); assert.deepEqual(all.map(r=>r.roundNumber),[3,2,1]);
    assert.deepEqual(all.slice(1).map(r=>JSON.stringify({id:r.roundId,summary:r.summary,closedAt:r.closedAt,closedBy:r.closedBy,notes:r.closingNotes})),digest);
    assert.equal(all[0].isCurrent,true);assert.equal(all[1].status,'REOPENED');
  });
  await t.test('14: lost-response retries keep canonical 409 and create no extra round',async()=>{
    const before=await history({operationalDate:date});
    for(let n=0;n<2;n++) await assert.rejects(close(date),e=>code(e)==='OPERATIONAL_DAY_ALREADY_CLOSED');
    assert.deepEqual(await history({operationalDate:date}),before);
  });
  await t.test('15: two concurrent closes produce one confirmed round',async()=>{
    const d='2001-02-01';
    const result=await Promise.allSettled([close(d),close(d)]);
    assert.equal(result.filter(r=>r.status==='fulfilled').length,1);
    const failure=result.find(r=>r.status==='rejected') as PromiseRejectedResult;
    assert.equal(code(failure.reason),'OPERATIONAL_DAY_ALREADY_CLOSED');
    assert.equal((await history({operationalDate:d})).length,1);
  });
  await t.test('16: concurrent reopening and reclose have serializable current state',async()=>{
    const d='2001-02-02'; await close(d);
    await Promise.allSettled([reopen(d),close(d)]);
    const rounds=await history({operationalDate:d}), current=await state(d);
    assert.ok(rounds.length===1 || rounds.length===2);
    assert.equal(rounds[0].isCurrent,current.closure.status==='CLOSED');
    assert.equal(rounds.filter(r=>r.isCurrent).length,current.closure.status==='CLOSED'?1:0);
    assert.equal(rounds.at(-1).roundNumber,1);
  });
  await t.test('16: two concurrent reopenings produce one immutable reopening record',async()=>{
    const d='2001-02-03';await close(d);
    const result=await Promise.allSettled([reopen(d),reopen(d)]);
    assert.equal(result.filter(r=>r.status==='fulfilled').length,1);
    assert.equal((await q(`SELECT count(*)::int n FROM operational_day_round_reopenings x
      JOIN operational_day_closing_rounds r ON r.tenant_id=x.tenant_id AND r.id=x.round_id
      WHERE r.tenant_id=$1 AND r.operational_date=$2::date`,[a.tenantId,d])).rows[0].n,1);
  });
  await t.test('13/24/25/26: ordinary runtime cannot edit, delete, truncate or inject round history',async()=>{
    const r=(await history({operationalDate:date}))[0];
    const identity=(await q(`SELECT rolsuper,rolbypassrls,
      pg_has_role(current_user,c.relowner,'MEMBER') owns,c.relrowsecurity,c.relforcerowsecurity
      FROM pg_roles p CROSS JOIN pg_class c WHERE p.rolname=current_user AND c.oid='operational_day_closing_rounds'::regclass`)).rows[0];
    assert.equal(identity.rolsuper,false);assert.equal(identity.rolbypassrls,false);
    assert.equal(identity.relrowsecurity,true);assert.equal(identity.relforcerowsecurity,true);
    for(const sql of ["UPDATE operational_day_closing_rounds SET summary='{}' WHERE id=$1",
      'DELETE FROM operational_day_closing_rounds WHERE id=$1']) {
      await assert.rejects(q(sql,[r.roundId]),e=>['42501','23514'].includes(code(e)));
    }
    await assert.rejects(q('TRUNCATE operational_day_closing_rounds CASCADE'),e=>['42501','23514'].includes(code(e)));
    if(setup!==pool) {
      assert.equal(identity.owns,false);
      for(const table of ['operational_day_closing_rounds','operational_day_round_reopenings']) {
        const acl=(await q(`SELECT has_table_privilege(current_user,$1,'INSERT') i,
          has_table_privilege(current_user,$1,'UPDATE') u,has_table_privilege(current_user,$1,'DELETE') d,
          has_table_privilege(current_user,$1,'TRUNCATE') t`,[table])).rows[0];
        assert.deepEqual(acl,{i:false,u:false,d:false,t:false});
      }
      await assert.rejects(q('INSERT INTO operational_day_closing_rounds SELECT * FROM operational_day_closing_rounds WHERE id=$1',[r.roundId]),e=>code(e)==='42501');
    }
    assert.deepEqual((await history({roundId:r.roundId}))[0].summary,r.summary);
  });
  await t.test('12/13: closure-row mutation cannot change earlier snapshots or their identity',async()=>{
    await assert.rejects(q("UPDATE operational_day_closures SET summary='{}' WHERE tenant_id=$1 AND operational_date=$2::date",[a.tenantId,date]),e=>code(e)==='23514');
    await assert.rejects(q('DELETE FROM operational_day_closures WHERE tenant_id=$1 AND operational_date=$2::date',[a.tenantId,date]),e=>code(e)==='23503');
    assert.equal((await history({operationalDate:date})).length,3);
  });
  await t.test('18/34: failure in audit rolls back current state, round and reopening metadata',async()=>{
    const d='2001-02-04'; await close(d); await reopen(d);
    const before=await history({operationalDate:d});
    const admin=await setup.connect(), name=`round_fail_${randomUUID().replaceAll('-','')}`;
    try {
      await admin.query(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        IF NEW.tenant_id='${a.tenantId}'::uuid AND NEW.action='OPERATIONAL_DAY_CLOSED' THEN
          RAISE EXCEPTION 'Injected closing audit failure'; END IF; RETURN NEW; END $$`);
      await admin.query(`CREATE TRIGGER ${name} BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION ${name}()`);
      await assert.rejects(close(d),/Injected closing audit failure/);
      assert.deepEqual(await history({operationalDate:d}),before);
      assert.equal((await state(d)).closure.status,'REOPENED');
    } finally {
      await admin.query(`DROP TRIGGER IF EXISTS ${name} ON audit_logs`);
      await admin.query(`DROP FUNCTION IF EXISTS ${name}()`);admin.release();
    }
    await close(d);assert.equal((await history({operationalDate:d})).length,2);
  });
  for (const table of ['operational_day_closing_rounds','operational_day_round_reopenings']) {
    await t.test(`18: failure writing ${table} rolls back the operational transition`,async()=>{
      const d=table==='operational_day_closing_rounds'?'2001-02-07':'2001-02-08';
      if(table==='operational_day_round_reopenings') await close(d);
      const before=await history({operationalDate:d});
      const admin=await setup.connect(),name=`round_failure_${randomUUID().replaceAll('-','')}`;
      try {
        await admin.query(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
          IF NEW.tenant_id='${a.tenantId}'::uuid THEN RAISE EXCEPTION 'Injected historical persistence failure'; END IF; RETURN NEW; END $$`);
        await admin.query(`CREATE TRIGGER ${name} BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION ${name}()`);
        await assert.rejects(table==='operational_day_closing_rounds'?close(d):reopen(d),/Injected historical persistence failure/);
        assert.deepEqual(await history({operationalDate:d}),before);
        const current=await state(d);
        if(table==='operational_day_closing_rounds') assert.equal(current.closure,null);
        else assert.equal(current.closure.status,'CLOSED');
      } finally {
        await admin.query(`DROP TRIGGER IF EXISTS ${name} ON ${table}`);await admin.query(`DROP FUNCTION IF EXISTS ${name}()`);admin.release();
      }
    });
  }
  await t.test('21/27: foreign tenant history, IDs, metadata and FKs are isolated',async()=>{
    const admin=await setup.connect(); let b:CashFixture;
    try { b=await seedCashTenant(admin,{label:'ClosingRoundsB'});fixtures.push(b); }
    finally {admin.release();}
    const request=fakeRequest(b,b.ownerId,{role:'OWNER',permissions:['*'],body:{operationalDate:'2001-02-05'}}) as Request;
    const result=await withBranch(b,()=>daily.closeDay(request));
    assert.equal((await q('SELECT count(*)::int n FROM operational_day_closing_rounds WHERE id=$1',[result.roundId])).rows[0].n,0);
    await assert.rejects(history({roundId:result.roundId}),e=>code(e)==='OPERATIONAL_DAY_NOT_CLOSED');
    const owner=await setup.connect();
    try {
      await owner.query('BEGIN');await owner.query("SELECT set_config('app.tenant_id',$1,true)",[a.tenantId]);
      await assert.rejects(owner.query(`INSERT INTO operational_day_closing_rounds(tenant_id,closure_id,operational_date,round_number,provenance,closed_by,closed_at,summary)
        VALUES($1,$2,'2001-02-05',1,'CONFIRMED',$3,now(),'{}')`,[a.tenantId,result.id,a.ownerId]),e=>code(e)==='23503');
    } finally {await owner.query('ROLLBACK');owner.release();}
  });
  await t.test('22/23/24/38: permission and company-wide scope revalidated for every historical query',async()=>{
    const allowed=req({}, {rounds:'true',limit:1});
    Object.assign(allowed,{auth:{tenantId:a.tenantId,userId:a.ownerId,role:'CUSTOM',permissions:['reconciliation.view']}});
    assert.equal((await run(()=>daily.dayHistory(allowed))).length,1);
    Object.assign(allowed,{auth:{tenantId:a.tenantId,userId:a.ownerId,role:'CUSTOM',permissions:[]}});
    await assert.rejects(run(()=>daily.dayHistory(allowed)),e=>code(e)==='PERMISSION_DENIED');
    const limited=req({}, {rounds:'true'});
    Object.assign(limited,{branchContext:{...a.branchContext,canViewAll:false,mode:'BRANCH',branchId:a.branchId}});
    await assert.rejects(run(()=>daily.dayHistory(limited)),e=>code(e)==='OPERATIONAL_DAY_COMPANY_SCOPE_REQUIRED');
    const readOnly=req({operationalDate:'2001-02-06'});
    Object.assign(readOnly,{auth:{tenantId:a.tenantId,userId:a.ownerId,role:'CUSTOM',permissions:['reconciliation.view']}});
    await assert.rejects(run(()=>daily.closeDay(readOnly)),e=>code(e)==='PERMISSION_DENIED');
    readOnly.body={operationalDate:'2001-02-06',reason:'Authorized reason but no action permission'};
    await assert.rejects(run(()=>daily.reopenDay(readOnly)),e=>code(e)==='PERMISSION_DENIED');
  });
  await t.test('28/29/36: existing API default keeps one current row/date; rounds use stable pagination',async()=>{
    const classic=await run(()=>daily.dayHistory(req({}, {limit:90,operationalDate:date})));
    assert.equal(classic.length,1);assert.equal(classic[0].status,'CLOSED');
    const p1=await history({operationalDate:date,limit:2});
    const p2=await history({operationalDate:date,limit:2,beforeRound:p1.at(-1).roundNumber});
    assert.deepEqual([...p1,...p2].map(r=>r.roundNumber),[3,2,1]);
    const before=(await q('SELECT md5(string_agg(to_jsonb(r)::text,\'|\' ORDER BY id)) d FROM operational_day_closing_rounds r WHERE tenant_id=$1',[a.tenantId])).rows[0].d;
    await history({operationalDate:date});
    const after=(await q('SELECT md5(string_agg(to_jsonb(r)::text,\'|\' ORDER BY id)) d FROM operational_day_closing_rounds r WHERE tenant_id=$1',[a.tenantId])).rows[0].d;
    assert.equal(after,before);
  });
  await t.test('29/38: HTTP router preserves permission denial and additive history contract',async()=>{
    const app=express();app.use(express.json());let permitted=false;
    app.use((r,_s,next)=>{
      const request=req();Object.assign(r,{auth:{tenantId:a.tenantId,userId:a.ownerId,role:'CUSTOM',permissions:permitted?['reconciliation.view']:[]},branchContext:a.branchContext});
      runWithBranchContext(a.branchContext,next);
    });
    app.use('/api',reconciliationRouter);
    const server=app.listen(0,'127.0.0.1');await once(server,'listening');
    try {
      const address=server.address();assert.ok(address && typeof address==='object');
      const url=`http://127.0.0.1:${address.port}/api/operational-day/history?rounds=true&operationalDate=${date}`;
      assert.equal((await fetch(url)).status,403);permitted=true;
      const response=await fetch(url);assert.equal(response.status,200);
      const rows=await response.json() as Array<{roundNumber:number}>;assert.deepEqual(rows.map(r=>r.roundNumber),[3,2,1]);
      permitted=false;assert.equal((await fetch(url)).status,403);
    } finally {await new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()));}
  });
  await t.test('34: all close/reopen audit events reference their immutable round',async()=>{
    const rows=(await q("SELECT action,metadata FROM audit_logs WHERE tenant_id=$1 AND entity_type='operational-day'",[a.tenantId])).rows;
    assert.ok(rows.length>=10);
    for(const row of rows) {
      assert.ok(row.metadata.roundId);assert.ok(row.metadata.roundNumber>0);
      assert.equal((await history({roundId:row.metadata.roundId})).length,1);
    }
  });
  await t.test('35: original operational dates survive month/year boundaries',async()=>{
    for(const d of ['2000-12-31','2001-01-01','2001-01-31']) {
      await close(d);await reopen(d);await close(d);
      const rounds=await history({operationalDate:d});assert.equal(rounds.length,2);
      assert.ok(rounds.every(r=>r.operationalDate===d));
    }
  });
  await t.test('performance: 120 retained rounds, indexed current lookup and bounded history page',async()=>{
    const d='2001-03-01', start=performance.now();
    for(let n=0;n<120;n++){if(n) await reopen(d);await close(d);}
    const generated=performance.now()-start, read=performance.now();
    const current=await state(d), page=await history({operationalDate:d,limit:30});
    assert.equal(current.closure.roundNumber,120);assert.equal(page.length,30);
    assert.equal(page[0].roundNumber,120);
    const plan=(await q(`EXPLAIN(ANALYZE,BUFFERS,FORMAT JSON) SELECT id FROM operational_day_closing_rounds
      WHERE tenant_id=$1 AND closure_id=$2 ORDER BY round_number DESC LIMIT 1`,[a.tenantId,current.closure.id])).rows[0]['QUERY PLAN'];
    t.diagnostic(JSON.stringify({rounds:120,generationMs:generated,readMs:performance.now()-read,plan}));
  });
});
