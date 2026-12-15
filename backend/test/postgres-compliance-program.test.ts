import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Request } from 'express';
import pg from 'pg';
import type { CashFixture } from './helpers/cash-fixture.js';

test('C7 sobre PostgreSQL con RLS, rol runtime y datos sintéticos',{skip:process.env.RUN_POSTGRES_TESTS!=='1'},async t=>{
  // The broad runner uses the fixture role by default. Compliance negatives need the real runtime role.
  if (process.env.ACCOUNTS_RUNTIME_DATABASE_URL) process.env.DATABASE_URL = process.env.ACCOUNTS_RUNTIME_DATABASE_URL;
  const { fakeRequest, seedCashTenant, withBranch } = await import('./helpers/cash-fixture.js');
  const host=new pg.Pool({connectionString:process.env.COMPLIANCE_TEST_SUPER_URL});
  const admin=await host.connect();
  let tenant:CashFixture;
  let other:CashFixture;
  try{
    tenant=await seedCashTenant(admin,{label:'C7-programa'});
    other=await seedCashTenant(admin,{label:'C7-aislamiento'});
  }finally{admin.release();}
  const {pool,withTenant}=await import('../src/core/database/database.js');
  const {setComplianceActor}=await import('../src/modules/compliance/compliance-context.js');
  const { complianceReminders }=await import('../src/modules/compliance/compliance-reminders.service.js');
  const c7=await import('../src/modules/compliance/program.service.js');
  const documents=await import('../src/modules/compliance/compliance-evidence.service.js');
  t.after(async()=>{await pool.end();await host.end();});
  const perm=['compliance.view','branches.view-all','compliance.program.manage','compliance.program.review'];
  const {tenantId,ownerId,officerId,cashierId}=tenant;
  await host.query("UPDATE roles SET permissions=permissions||$2::text[] WHERE tenant_id IN ($1,$3) AND code IN ('CASH_OFFICER','CASHIER')",[tenantId,perm,other.tenantId]);
  const Y=(await host.query<{year:number}>('SELECT extract(year FROM current_date)::int AS year')).rows[0]!.year;
  const base={title:'Programa anual sintético',description:'Objetivo de formación y control de prueba.',assigneeId:officerId,
    startOn:`${Y}-01-01`,dueOn:`${Y}-12-31`,reminderOn:`${Y}-12-15`,catalogCode:null,basis:null,frequency:null,policyVersionId:null};
  const req=(actor=officerId,body:unknown={},params:Record<string,string>={},query:Record<string,unknown>={},f=tenant,permissions=actor===f.ownerId?['*']:perm)=>
    Object.assign(fakeRequest(f,actor,{role:actor===f.ownerId?'OWNER':'CUSTOM',permissions,body,params}),{query}) as Request;
  const run=<T>(work:()=>Promise<T>,f=tenant)=>withBranch(f,work);
  const sql=<T>(actor:string,work:Parameters<typeof withTenant<T>>[1])=>run(()=>withTenant<T>(tenantId,async db=>{
    await setComplianceActor(db,actor);return work(db);
  }));
  const why='Justificación de una operación sintética.';
  const root={id:randomUUID(),kind:'PROGRAM',year:Y,parentId:null,definition:base,reason:why};
  const create=(body:unknown)=>run(()=>c7.create(req(officerId,body)));
  const step=(itemId:string,revision:number,action:string,actor=officerId,extra:Record<string,unknown>={},id=randomUUID())=>
    run(()=>c7.transition(req(actor,{id,revision,action,reason:why,...extra},{itemId})));
  const details=(id:string)=>run(()=>c7.detail(req(officerId,{},{itemId:id})));
  const child=(kind:string,parentId:string,name:string,changes:Record<string,unknown>={})=>
    ({id:randomUUID(),kind,year:Y,parentId,reason:why,definition:{...base,title:name,...changes}});

  async function attach(type:string,target:string){
    await sql(officerId,async db=>{
      const sha='d'.repeat(64);
      const file=(await db.query<{id:string}>(`INSERT INTO stored_files(tenant_id,storage_key,original_name,mime_type,extension,byte_size,sha256,
        malware_scan_status,created_by) VALUES($1,$2,'respaldo.pdf','application/pdf','pdf',9,$3,'CLEAN',$4) RETURNING id`,
        [tenantId,`${tenantId}/aa/${randomUUID()}.pdf`,sha,officerId])).rows[0]!;
      await db.query(`INSERT INTO compliance_evidence(tenant_id,target_type,target_id,file_id,sha256,title,uploaded_by,idempotency_key)
        VALUES($1,$2,$3,$4,$5,'Respaldo sintético',$6,gen_random_uuid())`,[tenantId,type,target,file.id,sha,officerId]);
    });
  }

  await t.test('programa anual idempotente, revisión independiente, versiones y bloqueo de edición',async()=>{
    assert.deepEqual(await Promise.all([create(root),create(root)]),[{id:root.id},{id:root.id}]);
    await assert.rejects(create({...root,id:randomUUID()}),{code:'C7_DUPLICATE'});
    await step(root.id,1,'SUBMIT');
    await assert.rejects(step(root.id,2,'APPROVE'),{code:'C7_INDEPENDENT'});
    await step(root.id,2,'APPROVE',cashierId);
    await assert.rejects(step(root.id,3,'EDIT',officerId,{definition:base}),{code:'C7_TRANSITION'});
    await step(root.id,3,'REVISE',officerId,{definition:{...base,title:'Revisión del programa'}});
    const revision=await details(root.id);
    assert.equal(revision.published.definition.title,base.title);
    assert.equal(revision.item.status,'DRAFT');
    assert.equal(revision.published.revision,3);
  });

  await t.test('catálogo usa C1 verificado y preserva fundamento, frecuencia y evidencia',async()=>{
    const item={...child('OBLIGATION',root.id,'Capacitación normativa',{catalogCode:'DO-PROGRAM',basis:'Ley 155-17, artículo 34',frequency:'Según política documentada'}),parentId:null};
    await assert.rejects(create(item),{code:'C7_OBLIGATION_SOURCE'});
    const profile=await sql<{id:string}>(officerId,async db=>(await db.query<{id:string}>(`INSERT INTO compliance_regulatory_profiles
      (tenant_id,version,jurisdiction,institution_type,supervisor_code,obligated_status,legal_basis,effective_from,proposed_by,idempotency_key,request_hash)
      VALUES($1,1,'DO','FINANCIAL_INTERMEDIARY','SB','OBLIGATED','Perfil sintético de prueba',current_date-10,$2,
        gen_random_uuid(),repeat('a',64)) RETURNING id`,[tenantId,officerId])).rows[0]!);
    await attach('PROFILE',profile.id);
    await sql(cashierId,db=>db.query(`UPDATE compliance_regulatory_profiles SET status='APPROVED',decided_by=$3,decision_reason='Evidencia de prueba revisada'
      WHERE (tenant_id,id)=($1,$2)`,[tenantId,profile.id,cashierId]));
    assert.ok((await run(()=>c7.options(req(officerId,{},{},{year:Y})))).catalog.some(row=>row.code==='DO-PROGRAM'));
    await create(item);
    await assert.rejects(step(item.id,1,'SUBMIT'),{code:'C7_EVIDENCE'});
    await attach('PROGRAM_ITEM',item.id);
    await step(item.id,1,'SUBMIT');
    await step(item.id,2,'APPROVE',cashierId);
    assert.equal((await details(item.id)).published.definition.frequency,item.definition.frequency);
  });

  await t.test('capacitación con asistencia y evaluación, evidencia y conservación del historial',async()=>{
    const training=child('TRAINING',root.id,'Taller sintético');
    await create(training);
    await step(training.id,1,'OPEN');
    await step(training.id,2,'LOG',officerId,{log:{participantId:cashierId,attendance:'PRESENT',effectiveness:null,result:'Evaluación documentada'}});
    await assert.rejects(step(training.id,3,'SUBMIT'),{code:'C7_EVIDENCE'});
    await attach('PROGRAM_ITEM',training.id);
    const docs=await run(()=>documents.listEvidence(req(officerId,{},{targetType:'PROGRAM_ITEM',targetId:training.id})));
    assert.equal(docs.items[0].fileName,'respaldo.pdf');
    await step(training.id,3,'SUBMIT');
    await step(training.id,4,'APPROVE',cashierId);
    assert.equal((await details(training.id)).attendance[0].result,'Evaluación documentada');
    assert.equal((await details(training.id)).item.status,'COMPLETED');
  });

  await t.test('control, hallazgo y remediación necesitan resultados y cierre independiente',async()=>{
    const control=child('CONTROL',root.id,'Control sintético',{frequency:'Frecuencia institucional'});
    await create(control);await step(control.id,1,'OPEN');
    await step(control.id,2,'LOG',officerId,{log:{participantId:null,attendance:null,effectiveness:'PARTIAL',result:'Prueba parcial'}});
    await attach('PROGRAM_ITEM',control.id);
    await step(control.id,3,'SUBMIT');
    await assert.rejects(step(control.id,4,'APPROVE'),{code:'C7_INDEPENDENT'});
    await step(control.id,4,'APPROVE',cashierId);
    const finding=child('FINDING',control.id,'Hallazgo sintético');
    await create(finding);await step(finding.id,1,'OPEN');
    await assert.rejects(step(finding.id,2,'SUBMIT'),{code:'C7_REMEDIATION'});
    const remedy=child('REMEDIATION',finding.id,'Remediación sintética');
    await create(remedy);await step(remedy.id,1,'OPEN');
    await step(remedy.id,2,'LOG',officerId,{log:{participantId:null,attendance:null,effectiveness:null,result:'Corrección comprobable'}});
    await attach('PROGRAM_ITEM',remedy.id);
    await step(remedy.id,3,'SUBMIT');await step(remedy.id,4,'APPROVE',cashierId);
    const id=randomUUID();
    const decided=await step(finding.id,2,'SUBMIT',officerId,{},id);
    assert.deepEqual(await step(finding.id,2,'SUBMIT',officerId,{},id),decided);
    await assert.rejects(step(finding.id,2,'SUBMIT'),{code:'C7_STALE'});
    await step(finding.id,3,'APPROVE',cashierId);
    await assert.rejects(create({...remedy,id:randomUUID()}),{code:'C7_PARENT'});
  });

  await t.test('recordatorio del programa deduplicado y visible solo al responsable autorizado', async () => {
    const date = (await host.query<{ day: string }>("SELECT to_char(current_date, 'YYYY-MM-DD') AS day")).rows[0]!.day;
    const one = child('ACTIVITY', root.id, 'Actividad de prueba', { dueOn: date, reminderOn: date });
    const two = child('ACTIVITY', root.id, 'Otra actividad de prueba', { dueOn: date, reminderOn: null });
    await create(one); await create(two);
    await step(one.id, 1, 'OPEN'); await step(two.id, 1, 'OPEN');
    const forOfficer = await run(() => complianceReminders(req()));
    assert.equal(forOfficer.filter(item => item.code === 'COMPLIANCE_PROGRAM_DUE').length, 1);
    assert.deepEqual(await run(() => complianceReminders(req(cashierId))), []);
    assert.deepEqual(await run(() => complianceReminders(req(other.officerId, {}, {}, {}, other)), other), []);
    assert.deepEqual(await run(() => complianceReminders(req(officerId, {}, {}, {}, tenant, []))), []);
    const limited = Object.assign(req(), { branchContext: { ...tenant.branchContext, mode: 'BRANCH', branchId: tenant.branchId } });
    assert.deepEqual(await complianceReminders(limited), []);
  });

  await t.test('calendario, auditoría compartida y agregados sin acceso a investigaciones o ROS',async()=>{
    const calendar=await run(()=>c7.list(req(ownerId,{},{},{year:Y,calendar:'1',month:12})));
    assert.ok(calendar.items.length>0);
    assert.ok(calendar.items.every(row=>row.definition.dueOn?.startsWith(`${Y}-12-`)));
    assert.ok(calendar.items.some(row=>row.definition.dueOn===`${Y}-12-31`));
    assert.equal(calendar.canManage,false);
    const summary=await run(()=>c7.managementReport(req(ownerId,{},{},{year:Y})));
    assert.deepEqual(Object.keys(summary).sort(),['policyCounts','totals','year']);
    assert.ok(summary.totals.some(row=>row.kind==='TRAINING'&&row.status==='COMPLETED'));
    const audited=await run(()=>c7.managementReport(req(officerId,{},{},{year:Y,audit:'1'})));
    assert.ok(audited.evidence?.every(row=>row.sha256==='d'.repeat(64)));
    await assert.rejects(run(()=>c7.managementReport(req(ownerId,{},{},{year:Y,audit:'1'}))),{code:'C7_SCOPE'});
    await assert.rejects(run(()=>c7.create(req(ownerId,root))),{code:'C7_SCOPE'});
    await assert.rejects(run(()=>c7.detail(req(other.officerId,{},{itemId:root.id},{},other)),other),{code:'C7_NOT_FOUND'});
    const limited=Object.assign(req(officerId,{},{},{year:Y}),{branchContext:{...tenant.branchContext,mode:'BRANCH',branchId:tenant.branchId}});
    await assert.rejects(c7.list(limited),{code:'C7_SCOPE'});
    await sql(ownerId,async db=>{
      assert.ok((await db.query("SELECT 1 FROM compliance_audit_events WHERE action='PROGRAM_APPROVE'")).rowCount!>0);
      assert.equal((await db.query('SELECT compliance_audit_chain_break_197($1) AS broken',[tenantId])).rows[0].broken,null);
    });
    await assert.rejects(sql(officerId,db=>db.query('DELETE FROM compliance_program_events WHERE item_id=$1',[root.id])),{code:'42501'});
  });
});
