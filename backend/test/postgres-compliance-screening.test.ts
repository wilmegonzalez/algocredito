import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { Request } from 'express';
import { fakeRequest, seedCashTenant, withBranch, type CashFixture } from './helpers/cash-fixture.js';
import { purgeAsOwner } from './helpers/owner-cleanup.js';

test('PostgreSQL C3: lotes, cobertura, decisiones independientes e aislamiento', {
  skip: process.env.RUN_POSTGRES_TESTS !== '1'
}, async t => {
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const screening = await import('../src/modules/compliance/screening.service.js');
  const { setComplianceActor } = await import('../src/modules/compliance/compliance-context.js');
  const policies = await import('../src/modules/compliance/compliance-policies.service.js');
  const { submitDeclaration } = await import('../src/modules/identity/identity.service.js');
  const db=await pool.connect();
  let a:CashFixture, b:CashFixture;
  try {
    a=await seedCashTenant(db,{label:'C3A'});
    b=await seedCashTenant(db,{label:'C3B'});
  } finally {db.release();}
  t.after(async()=>{
    try {await purgeAsOwner(pool,[a.tenantId,b.tenantId],[a,b].flatMap(f=>[f.ownerId,f.cashierId,f.officerId]));}
    finally {await pool.end();}
  });
  const tx = <T>(f:CashFixture, fn: Parameters<typeof withTenant<T>>[1])=>withBranch(f,()=>withTenant(f.tenantId,fn));
  const ids=[randomUUID(),randomUUID()];
  const permissions=['clients.compliance.view','compliance.screening.view','compliance.screening.review','compliance.pep.approve','compliance.policies.approve'];
  await tx(a,async client=>{
    for(const id of ids) await client.query(`INSERT INTO clients(id,tenant_id,first_name,last_name,phone,created_by,approval_status,status,
      policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
      VALUES($1,$2,'Persona','Sintética','8095550199',$3,'APPROVED','ACTIVE',$4,'{}',$5,$5)`,
    [id,a.tenantId,a.ownerId,a.policyVersionId,a.branchId]);
    await client.query("UPDATE roles SET permissions=permissions || $2::text[] WHERE tenant_id=$1 AND code='CASH_OFFICER'",[a.tenantId,permissions]);
  });
  const req = (f:CashFixture, actor:string, body:unknown={},params:Record<string,string>={},query={})=>
    Object.assign(fakeRequest(f,actor,{role:actor===f.ownerId ? 'OWNER':'CUSTOM',
      permissions:actor===f.ownerId ? ['*']:permissions,body,params}),{query}) as Request;
  const requestId=randomUUID();
  const run=()=>withBranch(a,()=>screening.runCheck(req(a,a.ownerId,{requestId,clientIds:[...ids,ids[0]]})));
  await t.test('lotes deduplicados, replay concurrente y cobertura no disponible',async()=>{
    const results=await Promise.all([run(),run()]);
    assert.deepEqual(results[0].ids,results[1].ids);
    assert.equal(results[0].ids.length,2);
    assert.equal(results.filter(r=>r.replayed).length,1);
    const dashboard=await withBranch(a,()=>screening.dashboard(req(a,a.ownerId,{}, {},{clientId:ids[0]})));
    assert.equal(dashboard.items[0].incomplete,true);
    assert.ok(dashboard.coverage.some(source=>source.status==='LICENSE_PENDING'));
    await assert.rejects(withBranch(a,()=>screening.runCheck(req(a,a.ownerId,{requestId,clientIds:[ids[0]]}))),
      {code:'COMPLIANCE_SCREENING_REQUEST_REUSED'});
  });
  const matchId=await tx(a,async client=>{
    await setComplianceActor(client,a.ownerId);
    return (await client.query<{id:string}>(`INSERT INTO compliance_screening_checks(tenant_id,client_id,actor_id,request_id,
      request_hash,coverage,candidates,incomplete) VALUES($1,$2,$3,$4,repeat('a',64),'[]',$5,true) RETURNING id`,
    [a.tenantId,ids[0],a.ownerId,randomUUID(),JSON.stringify([{name:'Sintético',source:'OFAC-SDN',reference:'1',signals:['SIMILAR_NAME']}])])).rows[0]!.id;
  });
  await t.test('revisión independiente y decisiones repetidas no se duplican',async()=>{
    const input={index:0,decision:'FALSE_POSITIVE',reason:'Prueba de revisión independiente.'};
    const decide=(actor:string)=>withBranch(a,()=>screening.reviewCandidate(req(a,actor,input,{checkId:matchId})));
    await assert.rejects(decide(a.ownerId),{code:'COMPLIANCE_SCREENING_SELF_REVIEW'});
    await assert.rejects(decide(a.officerId),{message:'COMPLIANCE_RISK_ACTOR_FORBIDDEN'});
    await withBranch(a,()=>submitDeclaration(req(a,a.officerId,{statement:'NO_RELEVANT_RELATIONSHIPS'})));
    await Promise.all([decide(a.officerId),decide(a.officerId)]);
    assert.equal(await tx(a,async client=>(await client.query("SELECT 1 FROM compliance_audit_events WHERE entity_id=$1 AND action='SCREENING_REVIEWED'",[matchId])).rowCount),1);
  });
  await t.test('PEP manual no modifica KYC y alta gerencia sin política permanece bloqueada',async()=>{
    const observation=await withBranch(a,()=>screening.addPep(req(a,a.ownerId,{
      clientId:ids[0],requestId:randomUUID(),observation:'PEP',source:'Fuente local',reason:'Verificación sintética.'
    })));
    await assert.rejects(withBranch(a,()=>screening.reviewPep(req(a,a.officerId,{
      decision:'APPROVED',reason:'Revisión de alta gerencia.'
    },{observationId:observation.id}))),{code:'COMPLIANCE_SCREENING_POLICY_REQUIRED'});
    assert.equal(await tx(a,async client=>(await client.query('SELECT 1 FROM client_compliance_profiles WHERE client_id=$1',[ids[0]])).rowCount),0);
  });
  async function approvePolicy(code:string,category:string,content:object) {
    const created=await withBranch(a,()=>policies.createPolicy(req(a,a.ownerId,{
      code,category,title:'Política sintética C3',summary:'Validación del flujo local',
      content:JSON.stringify(content),effectiveFrom:'2020-01-01',idempotencyKey:randomUUID()
    })));
    await tx(a,async db=>{
      await setComplianceActor(db,a.ownerId);
      const file=(await db.query<{id:string}>(`INSERT INTO stored_files(tenant_id,storage_key,original_name,mime_type,extension,byte_size,
        sha256,malware_scan_status,created_by) VALUES($1,$2,'autorizacion.pdf','application/pdf','pdf',100,repeat('b',64),'CLEAN',$3) RETURNING id`,
      [a.tenantId,randomUUID(),a.ownerId])).rows[0]!;
      await db.query(`INSERT INTO compliance_evidence(tenant_id,target_type,target_id,file_id,sha256,title,uploaded_by,idempotency_key)
        VALUES($1,'POLICY_VERSION',$2,$3,repeat('b',64),'Evidencia sintética',$4,$5)`,[a.tenantId,created.versionId,file.id,a.ownerId,randomUUID()]);
    });
    const transition=(action:'APPROVE'|'REVOKE')=>withBranch(a,()=>policies.transitionPolicyVersion(
      req(a,a.officerId,{reason:'Decisión independiente sintética'}, {versionId:created.versionId}),action));
    await transition('APPROVE');
    return {versionId:created.versionId,revoke:()=>transition('REVOKE')};
  }
  await t.test('alta gerencia con política, evidencia y aprobador autorizado; revocación inmediata',async()=>{
    const policy=await approvePolicy('C3-PEP-HIGH-MANAGEMENT','DUE_DILIGENCE',
      {schema:'pep-management-v1',approvers:[a.officerId]});
    const observe=()=>withBranch(a,()=>screening.addPep(req(a,a.ownerId,{
      clientId:ids[0],requestId:randomUUID(),observation:'PEP_RELATED',source:'Registro manual de prueba',reason:'Revisión documental independiente.'
    })));
    const decide=(id:string, actor:string)=>withBranch(a,()=>screening.reviewPep(req(a,actor,{
      decision:'APPROVED',reason:'Revisión formal de la evidencia.'
    },{observationId:id})));
    const item=await observe();
    await assert.rejects(decide(item.id,a.ownerId),{code:'COMPLIANCE_SCREENING_SELF_REVIEW'});
    await decide(item.id,a.officerId);
    const history=await withBranch(a,()=>screening.dashboard(req(a,a.ownerId,{}, {},{clientId:ids[0]})));
    assert.equal(history.pep.find(row=>row.id===item.id)?.policyVersionId,policy.versionId);
    assert.equal(history.pep.find(row=>row.id===item.id)?.decision,'APPROVED');
    const next=await observe();
    await policy.revoke();
    await assert.rejects(decide(next.id,a.officerId),{code:'COMPLIANCE_SCREENING_POLICY_REQUIRED'});
  });
  await t.test('la ejecución periódica exige política aprobada, deduplica y se detiene al revocarla',async()=>{
    const policy=await approvePolicy('C3-SCREENING-SCHEDULE','SANCTIONS',
      {schema:'screening-schedule-v1',intervalDays:14,clientIds:[ids[0]]});
    const previous=process.env.COMPLIANCE_SCREENING_PERIODIC;
    process.env.COMPLIANCE_SCREENING_PERIODIC='1';
    const loop=screening.startPeriodicScreening();
    try {
      const size=()=>tx(a,async client=>(await client.query('SELECT 1 FROM compliance_screening_checks WHERE policy_version_id=$1',
        [policy.versionId])).rowCount);
      await loop.runNow();
      assert.equal(loop.health().failures,0);
      assert.equal(await size(),1);
      await loop.runNow();
      assert.equal(await size(),1);
      await policy.revoke();
      await loop.runNow();
      assert.equal(loop.health().failures,0);
      assert.equal(await size(),1);
    } finally {
      await loop.stop();
      if(previous===undefined) delete process.env.COMPLIANCE_SCREENING_PERIODIC;
      else process.env.COMPLIANCE_SCREENING_PERIODIC=previous;
    }
  });
  await t.test('paginación PEP conserva el expediente y orden estable',async()=>{
    for(let i=0;i<20;i++) await withBranch(a,()=>screening.addPep(req(a,a.ownerId,{
      clientId:ids[0],requestId:randomUUID(),observation:'UNKNOWN',source:'Fuente sintética',reason:'Ejemplo para paginación.'
    })));
    const page=(pepBefore?:string)=>withBranch(a,()=>screening.dashboard(req(a,a.ownerId,{}, {},
      {clientId:ids[0],...(pepBefore && {pepBefore})})));
    const first=await page();
    assert.equal(first.pep.length,20);
    assert.ok(first.nextPep);
    const next=await page(first.nextPep);
    assert.ok(next.pep.length>0);
    assert.equal(next.nextPep,null);
    assert.ok(next.pep.every(item=>!first.pep.some(other=>item.id===other.id)));
  });
  await t.test('sincronización valida, deduplica y conserva la versión anterior ante un fallo',async t=>{
    const {startScreeningSync}=await import('../src/modules/compliance/screening-sync.js');
    const prior=process.env.COMPLIANCE_SCREENING_SYNC;
    process.env.COMPLIANCE_SCREENING_SYNC='1';
    let valid=true;
    const xml=`<sdnList xmlns="https://sanctionslistservice.ofac.treas.gov/api/PublicationPreview/exports/XML">
      <publshInformation><Record_Count>1</Record_Count></publshInformation>
      <sdnEntry><uid>100</uid><firstName>Persona</firstName><lastName>Sintética</lastName></sdnEntry></sdnList>`;
    t.mock.method(globalThis,'fetch',async (url:URL)=>{
      assert.equal(url.origin,'https://sanctionslistservice.ofac.treas.gov');
      return new Response(valid ? xml : '<invalid/>',{headers:{'content-type':'application/xml'}});
    });
    const load=()=>pool.query(`SELECT s.source,s.version_id,s.error,s.failures,
      (SELECT count(*)::int FROM compliance_screening_versions v WHERE v.source=s.source) AS versions
      FROM compliance_screening_sources s WHERE s.source LIKE 'OFAC-%' ORDER BY s.source`);
    const due=()=>pool.query("UPDATE compliance_screening_sources SET next_attempt_at=now()-interval '1 minute' WHERE source LIKE 'OFAC-%'");
    const loop=startScreeningSync();
    try {
      await loop.runNow();
      const first=(await load()).rows;
      assert.equal(first.length,2);
      assert.ok(first.every(source=>source.version_id && !source.error && source.versions===1));
      await due();
      await loop.runNow();
      assert.deepEqual((await load()).rows,first);
      valid=false;
      await due();
      await loop.runNow();
      const last=(await load()).rows;
      assert.deepEqual(last.map(item=>item.version_id),first.map(item=>item.version_id));
      assert.ok(last.every(source=>source.error==='SOURCE_UNAVAILABLE' && source.failures===1 && source.versions===1));
    } finally {
      await loop.stop();
      if(prior===undefined) delete process.env.COMPLIANCE_SCREENING_SYNC;
      else process.env.COMPLIANCE_SCREENING_SYNC=prior;
    }
  });
  await t.test('RLS y alcance rechazan la consulta ajena',async()=>{
    assert.equal(await tx(b,async client=>(await client.query('SELECT 1 FROM compliance_screening_checks WHERE id=$1',[matchId])).rowCount),0);
    await assert.rejects(withBranch(b,()=>screening.dashboard(req(b,b.ownerId,{}, {},{clientId:ids[0]}))),{code:'CLIENT_NOT_FOUND'});
  });
});
