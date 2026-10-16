import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import express, { type Request } from 'express';
import { createDefaultTenantRoles } from '../src/core/security/permissions.js';
import { pool, withTenant } from '../src/core/database/database.js';
import { withCommercialNumber, allocateCommercialNumber, nextCandidate } from '../src/modules/numbering/numbering.engine.js';
import * as service from '../src/modules/numbering/numbering.service.js';
import { numberingRouter } from '../src/modules/numbering/numbering.routes.js';
import type { AuthenticatedRequest, SessionUser } from '../src/shared/types.js';
test('PostgreSQL: numeraciones comerciales por empresa', { skip: process.env.RUN_POSTGRES_TESTS !== '1' }, async t => {
  assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1');
  t.after(() => pool.end());
  async function fixture() {
    const tenant = randomUUID(), user = randomUUID();
    await withTenant(tenant, async sql => {
      await sql.query("INSERT INTO organizations(id,name,slug,timezone) VALUES($1,'Numeraciones',$2,'America/Santo_Domingo')", [tenant, `numbering-${tenant}`]);
      await createDefaultTenantRoles(sql, tenant);
      await sql.query("INSERT INTO users(id,name,email,username,password_hash) VALUES($1,'Owner',$2,$3,'synthetic-only')", [user, `${user}@example.test`, `numbering-${user}`]);
      await sql.query("INSERT INTO memberships(tenant_id,user_id,role,role_id) SELECT $1,$2,'OWNER',id FROM roles WHERE tenant_id=$1 AND code='OWNER'",[tenant,user]);
    });
    const auth = { tenantId: tenant, userId: user, role: 'OWNER', permissions: ['*'] } as SessionUser;
    const req = (body: unknown = {}): Request => ({ auth, body } as AuthenticatedRequest);
    const issue = (date = '2026-10-16') => withTenant(tenant, sql => allocateCommercialNumber(sql, tenant, 'RECEIPTS', date));
    const set = (template: string, reset = 'YEARLY', revision = 0) => service.update(req({ module: 'RECEIPTS', template, reset, revision }));
    return { tenant, user, auth, req, issue, set };
  }
  await t.test('primera emisión, concurrencia entre conexiones y empresas independientes', async () => {
    const a = await fixture(), b = await fixture();
    const numbers = await Promise.all(Array.from({ length: 8 }, () => a.issue()));
    assert.deepEqual(numbers.sort(), Array.from({ length: 8 }, (_, i) => `REC-2026-${String(i+1).padStart(6,'0')}`));
    assert.equal(await b.issue(), 'REC-2026-000001');
  });
  await t.test('formatos, revisiones, cambios futuros, reinicios y reservas históricas', async () => {
    const a = await fixture();
    assert.equal(await a.issue(), 'REC-2026-000001');
    await a.set('REC-{YYYY}{MM}-{SEQ:8}', 'MONTHLY');
    assert.equal(await a.issue(), 'REC-202610-00000001');
    assert.equal(await a.issue('2026-11-01'), 'REC-202611-00000001');
    await a.set('REC-{SEQ:10}', 'NONE', 1);
    assert.equal(await a.issue(), 'REC-0000000001');
    assert.equal(await a.issue('2027-01-01'), 'REC-0000000002');
    await a.set('REC-{YYYY}-{SEQ:6}', 'YEARLY', 2);
    assert.equal(await a.issue(), 'REC-2026-000002');
    assert.equal(await a.issue('2027-01-01'), 'REC-2027-000001');
    const original = await withTenant(a.tenant, sql => sql.query('SELECT number FROM commercial_numbering_issues WHERE tenant_id=$1 AND number=$2', [a.tenant, 'REC-2026-000001']));
    assert.equal(original.rowCount, 1);
  });
  await t.test('preview no consume, guardado duplicado es idempotente y edición antigua no sobrescribe', async () => {
    const a = await fixture();
    const command = { module: 'RECEIPTS', template: 'TEST-{YYYY}-{SEQ:7}', reset: 'YEARLY', revision: 0 };
    const [x,y] = await Promise.all([service.update(a.req(command)),service.update(a.req(command))]);
    assert.deepEqual(x,y);
    await service.preview(a.req(command)); await service.preview(a.req(command));
    const count = await withTenant(a.tenant, sql => sql.query('SELECT count(*)::int AS n FROM commercial_numbering_issues WHERE tenant_id=$1', [a.tenant]));
    assert.equal(count.rows[0].n,0);
    await assert.rejects(a.set('OTHER-{YYYY}-{SEQ:6}'), { code: 'NUMBERING_REVISION_CONFLICT' });
    const audit = await withTenant(a.tenant, sql => sql.query("SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id=$1 AND action='COMMERCIAL_NUMBERING_FORMAT_UPDATED'", [a.tenant]));
    assert.equal(audit.rows[0].n,1);
  });
  await t.test('rollback libera número, fallo del registro no deja reserva y errores ajenos no se ocultan', async () => {
    const a = await fixture();
    await assert.rejects(withTenant(a.tenant, async sql => {
      assert.equal(await allocateCommercialNumber(sql,a.tenant,'RECEIPTS','2026-10-16'),'REC-2026-000001');
      throw new Error('rollback');
    }), /rollback/);
    const error = Object.assign(new Error('otra restricción'),{code:'23505',constraint:'other_key'});
    await assert.rejects(withTenant(a.tenant, sql => withCommercialNumber(sql,a.tenant,'RECEIPTS','2026-10-16',async () => {throw error;})), e=>e===error);
    assert.equal(await a.issue(),'REC-2026-000001');
  });
  await t.test('RLS, inmutabilidad y tenant del payload rechazado', async () => {
    const a = await fixture(), b = await fixture(); await a.issue();
    const hidden = await withTenant(b.tenant, sql => sql.query('SELECT * FROM commercial_numbering_issues WHERE tenant_id=$1',[a.tenant]));
    assert.equal(hidden.rowCount,0);
    await assert.rejects(withTenant(b.tenant,sql=>sql.query("INSERT INTO commercial_numbering_issues(tenant_id,module,period,sequence_number,number,issued_on) VALUES($1,'RECEIPTS','2026',2,'foreign','2026-10-16')",[a.tenant])), {code:'42501'});
    await assert.rejects(withTenant(a.tenant,sql=>sql.query('DELETE FROM commercial_numbering_issues WHERE tenant_id=$1',[a.tenant])), {code:'23514'});
    await assert.rejects(service.update(a.req({ module:'RECEIPTS',template:'X-{SEQ:6}',reset:'NONE',revision:0,tenantId:b.tenant })));
  });
  await t.test('colisión por cambio de formato entre períodos se salta y límite real se valida', async () => {
    const a = await fixture();
    await a.set('X-{YY}-{SEQ:6}');
    assert.equal(await a.issue('2026-10-16'),'X-26-000001');
    assert.equal(await a.issue('2126-10-16'),'X-26-000002');
    await assert.rejects(a.set('X'.repeat(32)+'{SEQ:6}','NONE',1),{code:'NUMBERING_FORMAT_INVALID'});
    const next = await withTenant(a.tenant,sql=>nextCandidate(sql,a.tenant,'RECEIPTS','2026-10-16',{template:'X-{YY}-{SEQ:6}',reset:'YEARLY'}));
    assert.equal(next.number,'X-26-000003');
  });
  await t.test('una serie agotada sigue siendo administrable y se recupera ampliando el formato', async () => {
    const a=await fixture();
    const year=new Date().getUTCFullYear().toString();
    await withTenant(a.tenant,sql=>sql.query(`INSERT INTO commercial_numbering_issues
      (tenant_id,module,period,sequence_number,number,issued_on)
      VALUES($1,'RECEIPTS',$2,999999999,$3,CURRENT_DATE)`,[a.tenant,year,`REC-${year}-999999999`]));
    const before=await service.list(a.req());
    const item=before.items.find(i=>i.module==='RECEIPTS');
    assert.equal(item?.nextNumber,'');assert.ok(item?.warning);
    await a.set('REC-{YYYY}-{SEQ:10}');
    const after=await service.list(a.req());
    assert.equal(after.items.find(i=>i.module==='RECEIPTS')?.nextNumber,`REC-${year}-1000000000`);
  });
  await t.test('los cuatro helpers comerciales respetan el formato de la empresa', async () => {
    const a=await fixture();
    for (const [module,template,reset] of [
      ['LOANS','CRED-{YY}-{SEQ:7}','YEARLY'],
      ['EMPLOYEES','PERSON-{SEQ:6}','NONE'],
      ['PAYROLL','PAY-{YYYY}{MM}-{SEQ:8}','MONTHLY'],
      ['RECEIPTS','RC-{YYYY}-{SEQ:7}','YEARLY']
    ]) await service.update(a.req({module,template,reset,revision:0}));
    const {nextLoanNumber}=await import('../src/modules/loans/loan-number.js');
    const {nextEmployeeCode}=await import('../src/modules/employees/employees.repository.js');
    const {nextPayrollPeriodCode}=await import('../src/modules/payroll/payroll.repository.js');
    const {withReceiptNumber}=await import('../src/modules/payments/receipt-number.js');
    await withTenant(a.tenant,async sql=>{
      assert.equal(await nextLoanNumber(sql,a.tenant,new Date('2026-10-16T12:00:00Z')),'CRED-26-0000001');
      assert.equal(await nextEmployeeCode(sql,a.tenant),'PERSON-000001');
      assert.equal(await nextPayrollPeriodCode(sql,a.tenant,'2026-02-01'),'PAY-202602-00000001');
      const receipt=await withReceiptNumber(sql,a.tenant,new Date('2026-10-16T12:00:00Z'),'America/Santo_Domingo','2026-10-16',async number=>({number}));
      assert.equal(receipt.receiptNumber,'RC-2026-0000001');
      assert.equal(receipt.result.number,receipt.receiptNumber);
    });
  });
  await t.test('HTTP requiere permisos en lectura, preview y escritura', async () => {
    const a=await fixture(); let permitted=false;
    const app=express(); app.use(express.json());
    app.use((req,_res,next)=>{(req as AuthenticatedRequest).auth={...a.auth,role:'CUSTOM',permissions:permitted?['organization.manage']:['organization.view']};next();});
    app.use(numberingRouter); const server=app.listen(0,'127.0.0.1');
    await new Promise<void>(done=>server.once('listening',done));
    try {
      const base=`http://127.0.0.1:${(server.address() as {port:number}).port}/numbering`;
      for(const [path,method] of [['','GET'],['/preview','POST'],['','PUT']]) assert.equal((await fetch(base+path,{method})).status,403);
      permitted=true; assert.equal((await fetch(base)).status,200);
    } finally {server.closeAllConnections();await new Promise<void>(done=>server.close(()=>done()));}
  });
  await t.test('consecutivo libre editable hacia arriba y abajo, sin reservas de preview ni cambios históricos', async () => {
    const a=await fixture(), b=await fixture();
    const date=(await service.list(a.req())).date, year=date.slice(0,4);
    const command={module:'RECEIPTS',template:'REC-{YYYY}-{SEQ:6}',reset:'YEARLY',revision:0,nextSequence:'500',sequenceDate:date};
    assert.equal((await service.preview(a.req(command))).nextNumber,`REC-${year}-000500`);
    const first=await service.update(a.req(command));
    assert.deepEqual(await service.update(a.req(command)),first);
    assert.equal(await a.issue(date),`REC-${year}-000500`);
    // A delayed duplicate after an issuance cannot rewind the counter.
    assert.deepEqual(await service.update(a.req(command)),first);
    assert.equal(await a.issue(date),`REC-${year}-000501`);
    await service.update(a.req({...command,revision:1,nextSequence:'2'}));
    assert.equal(await a.issue(date),`REC-${year}-000002`);
    assert.equal(await a.issue(date),`REC-${year}-000003`);
    assert.equal(await b.issue(date),`REC-${year}-000001`);
    await assert.rejects(service.update(a.req({...command,revision:2,nextSequence:'500'})),{code:'NUMBERING_SEQUENCE_USED'});
    await assert.rejects(service.update(a.req({...command,revision:0,nextSequence:'1000'})),{code:'NUMBERING_REVISION_CONFLICT'});
    await assert.rejects(service.update(a.req({...command,revision:2,nextSequence:'1000',sequenceDate:'2000-01-01'})),{code:'NUMBERING_DATE_CHANGED'});
    const stored=await withTenant(a.tenant,sql=>sql.query('SELECT sequence_number::text AS seq FROM commercial_numbering_issues WHERE tenant_id=$1 ORDER BY sequence_number',[a.tenant]));
    assert.deepEqual(stored.rows.map(r=>r.seq),['2','3','500','501']);
    assert.equal((await service.list(a.req())).items.find(i=>i.module==='RECEIPTS')?.nextSequence,'4');
  });
  await t.test('consecutivo modificado mantiene concurrencia, salta rangos usados y reinicia en otro período', async () => {
    const a=await fixture(),date=(await service.list(a.req())).date,year=date.slice(0,4);
    const command={module:'RECEIPTS',template:'REC-{YYYY}-{SEQ:6}',reset:'YEARLY',revision:0,nextSequence:'200',sequenceDate:date};
    await service.update(a.req(command));
    await Promise.all(Array.from({length:8},()=>a.issue(date)));
    await service.update(a.req({...command,revision:1,nextSequence:'199'}));
    assert.equal(await a.issue(date),`REC-${year}-000199`);
    assert.equal(await a.issue(date),`REC-${year}-000208`);
    const otherYear=String(Number(year)+1);
    assert.equal(await a.issue(`${otherYear}-01-01`),`REC-${otherYear}-000001`);
    // Monthly starts apply only to the current local month, not future payroll periods.
    await service.update(a.req({...command,template:'R-{YYYY}{MM}-{SEQ:6}',reset:'MONTHLY',revision:2,nextSequence:'50'}));
    assert.match(await a.issue(date),/000050$/);
    const nextMonth=new Date(`${date.slice(0,7)}-01T12:00:00Z`);nextMonth.setUTCMonth(nextMonth.getUTCMonth()+1);
    assert.match(await a.issue(nextMonth.toISOString().slice(0,10)),/000001$/);
  });
  await t.test('consecutivos de 18 dígitos son exactos y rollback no consume el inicio', async () => {
    const a=await fixture(),date=(await service.list(a.req())).date;
    await service.update(a.req({module:'EMPLOYEES',template:'{SEQ:18}',reset:'NONE',revision:0,nextSequence:'999999999999999998',sequenceDate:date}));
    await assert.rejects(withTenant(a.tenant,async sql=>{
      assert.equal(await allocateCommercialNumber(sql,a.tenant,'EMPLOYEES',date),'999999999999999998');throw new Error('rollback seed');
    }),/rollback seed/);
    const issue=()=>withTenant(a.tenant,sql=>allocateCommercialNumber(sql,a.tenant,'EMPLOYEES',date));
    assert.equal(await issue(),'999999999999999998');assert.equal(await issue(),'999999999999999999');
    await assert.rejects(issue(),{code:'NUMBERING_EXHAUSTED'});
  });
});
