import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import type { Request } from 'express';
import pg from 'pg';
import type { CashFixture } from './helpers/cash-fixture.js';

test('C5: flujo confidencial sobre PostgreSQL real con rol runtime', {
  skip: process.env.RUN_POSTGRES_TESTS !== '1'
}, async t => {
  // The broad runner uses the fixture role by default. Compliance negatives need the real runtime role.
  if (process.env.ACCOUNTS_RUNTIME_DATABASE_URL) process.env.DATABASE_URL = process.env.ACCOUNTS_RUNTIME_DATABASE_URL;
  const { fakeRequest, seedCashTenant, withBranch } = await import('./helpers/cash-fixture.js');
  const host = new pg.Pool({connectionString:process.env.COMPLIANCE_TEST_SUPER_URL});
  const client = await host.connect();
  let tenant: CashFixture;
  let other: CashFixture;
  const view = 'compliance.investigations.view';
  const manage = 'compliance.investigations.manage';
  const decide = 'compliance.investigations.decide';
  const c6On=process.env.RUN_C6_POSTGRES_TESTS==='1';
  const reportPermissions=c6On?['compliance.reports.view','compliance.reports.prepare','compliance.reports.approve','compliance.reports.export']:[];
  const permissions = [...reportPermissions,view,manage,decide,'compliance.view','branches.view-all','compliance.officer.confirm',
    'compliance.policies.approve','compliance.policies.manage','compliance.screening.view','compliance.screening.run','compliance.screening.review','clients.compliance.view'];
  const { pool, withTenant } = await import('../src/core/database/database.js');
  const c5 = await import('../src/modules/compliance/investigations.service.js');
  const {setComplianceActor} = await import('../src/modules/compliance/compliance-context.js');
  const governance = await import('../src/modules/compliance/compliance-governance.service.js');
  const {submitDeclaration} = await import('../src/modules/identity/identity.service.js');
  const {listEvidence} = await import('../src/modules/compliance/compliance-evidence.service.js');
  t.after(async()=>{await pool.end();await host.end();});
  try {
    tenant = await seedCashTenant(client,{label:'c5-primary'});
    other = await seedCashTenant(client,{label:'c5-isolated'});
  } finally {client.release();}
  const {tenantId,ownerId,officerId,cashierId} = tenant;
  const run = <T>(work:()=>Promise<T>, f=tenant) => withBranch(f,work);
  const request = (actor=officerId, body:unknown={}, params:Record<string,string>={}, query:Record<string,unknown>={}, f=tenant, keys=permissions) =>
    Object.assign(fakeRequest(f,actor,{role:actor===f.ownerId?'OWNER':'CUSTOM',permissions:keys,body,params}),{query}) as Request;
  const actorTx = <T>(actor:string,work:Parameters<typeof withTenant<T>>[1],f=tenant) => run(()=>withTenant<T>(f.tenantId,async db=>{
    await setComplianceActor(db,actor);
    return work(db);
  }),f);
  await host.query("UPDATE roles SET permissions=permissions||$2 WHERE tenant_id IN ($1,$3) AND code IN ('CASH_OFFICER','CASHIER')",[tenantId,permissions,other.tenantId]);
  const today=(await host.query<{day:string}>("SELECT (now() AT TIME ZONE 'America/Santo_Domingo')::date::text AS day")).rows[0]!.day;
  for (const [officer,designation,confirmer] of [[officerId,'PRINCIPAL',cashierId],[cashierId,'ALTERNATE',officerId]] as const) {
    const p=await run(()=>governance.proposeDesignation(request(ownerId,{
      userId:officer,designationRole:designation,basis:'Designación institucional sintética.',validFrom:today,idempotencyKey:randomUUID()
    },{},{},tenant,['*'])));
    await run(()=>governance.transitionDesignation(request(confirmer,{reason:'Confirmación independiente del nombramiento.'},{designationId:p.id}),'CONFIRM'));
    await run(()=>submitDeclaration(request(officer,{statement:'NO_RELEVANT_RELATIONSHIPS'})));
  }
  const clientId=(await host.query<{id:string}>(`INSERT INTO clients(tenant_id,first_name,last_name,phone,created_by,approval_status,
    status,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
    VALUES($1,'Persona','Sintética','8095550122',$2,'APPROVED','ACTIVE',$3,'{}',$4,$4) RETURNING id`,
    [tenantId,ownerId,tenant.policyVersionId,tenant.branchId])).rows[0]!.id;

  const sourceId = (await actorTx<{id:string}>(officerId,async db=>(await db.query<{id:string}>(`INSERT INTO compliance_screening_checks
    (tenant_id,client_id,actor_id,request_id,request_hash,coverage,candidates,incomplete)
    VALUES($1,$2,$3,gen_random_uuid(),repeat('1',64),'{"versions":["synthetic-v1"]}',
      '[{"name":"Coincidencia sintética","version":"synthetic-v1"},{"name":"Otra coincidencia"},{"name":"Descartada"}]',false)
    RETURNING id`,[tenantId,clientId,officerId])).rows[0]!)).id;
  const ref = {source:'SCREENING',sourceId,candidate:0};
  const opening = { ...ref,id:randomUUID(),revision:0,internalUserId:null,severity:null,assigneeId:officerId,
    title:'Seguimiento bajo evaluación',reason:'Se requiere documentar antecedentes del hallazgo.' };
  const current = () => run(()=>c5.details(request(officerId,{},{investigationId:opening.id})));
  const add = (body:unknown, actor=officerId) => run(()=>c5.addEvent(request(actor,body,{investigationId:opening.id})));

  await t.test('sólo un oficial designado con permiso explícito y alcance institucional',async()=>{
    assert.equal((await run(()=>c5.overview(request()))).canManage,true);
    await assert.rejects(run(()=>c5.overview(request(ownerId,{},{},{},tenant,['*']))),{code:'C5_SCOPE'});
    await assert.rejects(run(()=>c5.overview(request(other.officerId,{},{},{},other)),other),{code:'C5_SCOPE'});
    const branch = Object.assign(request(),{branchContext:{...tenant.branchContext,mode:'BRANCH',branchId:tenant.branchId}});
    await assert.rejects(run(()=>c5.overview(branch)),{code:'C5_SCOPE'});
  });

  await t.test('bandeja sin copia, detalle de fuente y revisión C3 visible',async()=>{
    assert.equal((await run(()=>c5.alerts(request()))).items.length,3);
    assert.equal((await run(()=>c5.sourceDetail(request(officerId,{}, {...ref,candidate:'0'})))).candidate.version,'synthetic-v1');
    await actorTx(cashierId,db=>db.query(`INSERT INTO compliance_screening_reviews
      (tenant_id,check_id,candidate_index,actor_id,decision,reason)
      VALUES($1,$2,2,$3,'FALSE_POSITIVE','Falso positivo documentado en el origen.')`,[tenantId,sourceId,cashierId]));
    assert.equal((await run(()=>c5.alerts(request(officerId,{},{},{state:'FALSE_POSITIVE'})))).items.length,1);
  });

  await t.test('apertura idempotente, concurrencia y agrupación sin duplicar la alerta',async()=>{
    const create = (body=opening) => run(()=>c5.openCase(request(officerId,body)));
    const [first, second]=await Promise.all([create(),create()]);
    assert.deepEqual(first,second);
    await assert.rejects(create({...opening,id:randomUUID()}),{code:'C5_STALE'});
    const related=await run(()=>c5.cases(request(officerId,{},{},{...ref,candidate:1,status:'INVESTIGATING'})));
    assert.equal(related.items[0].id,opening.id);
    await run(()=>c5.updateAlert(request(officerId,{...ref,candidate:1,id:randomUUID(),revision:0,
      reason:'Coincidencia del mismo cliente.',investigationId:opening.id,assigneeId:null,severity:null})));
    assert.equal((await run(()=>c5.alerts(request(officerId,{},{},{investigationId:opening.id})))).items.length,2);
    await add({id:randomUUID(),action:'NOTE',revision:0,reason:'Se revisaron los antecedentes.'});
    await assert.rejects(add({id:randomUUID(),action:'NOTE',revision:0,reason:'Se intentó guardar una edición obsoleta.'}),{code:'C5_STALE'});
  });

  await t.test('sin política no hay plazos ni disposición; con política se exige otro revisor',async lifecycle=>{
    const propose={id:randomUUID(),action:'PROPOSE',revision:1,decision:'ESCALATE',reason:'Escalamiento para revisión independiente.'};
    await assert.rejects(add(propose),{code:'C5_POLICY_REQUIRED'});
    await assert.rejects(add({id:randomUUID(),action:'DEADLINE',revision:1,dueOn:today,reason:'No existe un procedimiento aprobado.'}),{code:'C5_POLICY_REQUIRED'});
    const policy=await actorTx<{id:string}>(ownerId,async db=>{
      const {id}= (await db.query<{id:string}>(`INSERT INTO compliance_policies (tenant_id,code,category,created_by)
        VALUES($1,'C5-INVESTIGATION-PROCEDURE','GOVERNANCE',$2) RETURNING id`,[tenantId,ownerId])).rows[0]!;
      return (await db.query<{id:string}>(`INSERT INTO compliance_policy_versions(tenant_id,policy_id,version,title,summary,content,
        effective_from,prepared_by,idempotency_key,request_hash)
        VALUES($1,$2,1,'Procedimiento sintético','Política de prueba',$3,$4,$5,gen_random_uuid(),repeat('1',64)) RETURNING id`,
        [tenantId,id,JSON.stringify({schema:'investigation-procedure-v1',actions:['ESCALATE','DISMISS','CLOSE','REOPEN'],
          severities:{LOCAL:'Prioridad interna de prueba'},allowDeadline:true}),today,ownerId])).rows[0]!;
    });
    await actorTx(ownerId,async db=>{
      const {id}=(await db.query<{id:string}>(`INSERT INTO stored_files(tenant_id,storage_key,original_name,mime_type,extension,byte_size,sha256,
        malware_scan_status,created_by) VALUES($1,$2,'acta.pdf','application/pdf','pdf',5,repeat('2',64),'CLEAN',$3) RETURNING id`,
        [tenantId,`${tenantId}/aa/${randomUUID()}.pdf`,ownerId])).rows[0]!;
      await db.query(`INSERT INTO compliance_evidence(tenant_id,target_type,target_id,file_id,sha256,title,uploaded_by,idempotency_key)
       VALUES($1,'POLICY_VERSION',$2,$3,repeat('2',64),'Acta sintética',$4,gen_random_uuid())`,[tenantId,policy.id,id,ownerId]);
    });
    await actorTx(cashierId,db=>db.query(`UPDATE compliance_policy_versions SET status='APPROVED',decided_by=$3,
      decision_reason='Se aprobó en el acta independiente.' WHERE (tenant_id,id)=($1,$2)`,[tenantId,policy.id,cashierId]));
    assert.equal((await run(()=>c5.overview(request()))).policy?.id,policy.id);
    await add(propose);
    const confirm={id:randomUUID(),action:'CONFIRM',revision:2,proposalId:propose.id,reason:'Confirmación con evidencia independiente.'};
    await assert.rejects(add(confirm),{code:'C5_INDEPENDENT_REVIEW'});
    await add(confirm,cashierId);
    assert.equal((await current()).status,'ESCALATED');
    assert.equal((await run(()=>c5.history(request(officerId,{},{investigationId:opening.id})))).items[0].policyVersionId,policy.id);
    if(c6On) await lifecycle.test('C6 ROS: origen escalado, revisión, exportación interna, recibo y aislamiento',async()=>{
      const reports=await import('../src/modules/compliance/regulatory-reporting.service.js');
      assert.equal((await run(()=>reports.origins(request(officerId,{},{},{kind:'ROS'}))))[0].id,opening.id);
      const doc={id:randomUUID(),kind:'ROS',investigationId:opening.id,reason:'Preparación confidencial de prueba.',
        content:{operationDay:today,conclusion:'Conclusión sintética de investigación.',operationReferences:'Referencia sintética de una operación intentada.'}};
      const create=()=>run(()=>reports.create(request(officerId,doc)));
      assert.deepEqual(await Promise.all([create(),create()]),[{id:doc.id},{id:doc.id}]);
      const step=(actor:string,event:string,revision:number,extra:Record<string,unknown>={},requestId=randomUUID())=>run(()=>reports.transition(
        request(actor,{id:requestId,event,revision,reason:'Justificación sintética de la transición.',...extra},{reportId:doc.id})));
      await assert.rejects(step(officerId,'EXPORT',1),{code:'C6_TRANSITION'});
      await step(officerId,'SUBMIT',1);
      await assert.rejects(step(officerId,'APPROVE',2),{code:'C6_INDEPENDENT_REVIEW'});
      await step(cashierId,'APPROVE',2);
      const key=randomUUID();
      const artifact=await step(cashierId,'EXPORT',3,{},key);
      assert.deepEqual(await step(cashierId,'EXPORT',3,{},key),artifact);
      assert.equal(artifact.officialSubmissionReady,false);
      assert.equal(createHash('sha256').update(artifact.snapshot).digest('hex'),artifact.sha256);
      await step(cashierId,'RECORD',4,{receipt:{reference:'acuse-sintético',sha256:'1'.repeat(64),filedOn:today}});
      await step(officerId,'CORRECT',5,{content:{...doc.content,conclusion:'Conclusión corregida de investigación.'}});
      const dossier=await run(()=>reports.details(request(officerId,{},{reportId:doc.id},{version:1})));
      assert.equal(dossier.report.status,'DRAFT');
      assert.equal(dossier.history.find(e=>e.revision===1).snapshot.conclusion,doc.content.conclusion);
      assert.equal(dossier.history.find(e=>e.revision===5).receipt.reference,'acuse-sintético');
      assert.equal((await run(()=>reports.list(request()))).items.length,1);
      await assert.rejects(run(()=>reports.list(request(ownerId,{},{},{},tenant,['*']))),{code:'C6_SCOPE'});
      await assert.rejects(run(()=>reports.details(request(other.officerId,{},{reportId:doc.id},{},other)),other),{code:'C6_SCOPE'});
      await actorTx(ownerId,async db=>{
        assert.equal((await db.query('SELECT 1 FROM compliance_regulatory_reports')).rowCount,0);
        assert.equal((await db.query('SELECT 1 FROM compliance_regulatory_report_events')).rowCount,0);
      });
      await assert.rejects(actorTx(officerId,db=>db.query('DELETE FROM compliance_regulatory_report_events WHERE report_id=$1',[doc.id])),{code:'42501'});
      const{ id:linkedSource }=await actorTx<{id:string}>(officerId,async db=>(await db.query<{id:string}>(`
        INSERT INTO compliance_screening_checks (tenant_id,client_id,actor_id,request_id,request_hash,coverage,candidates,incomplete)
        VALUES($1,$2,$3,gen_random_uuid(),repeat('4',64),'{}','[{"name":"Otro hallazgo protegido"}]',false)
        RETURNING id`,[tenantId,clientId,officerId])).rows[0]!);
      const secondCase={...opening,id:randomUUID(),sourceId:linkedSource};
      await run(()=>c5.openCase(request(officerId,secondCase)));
      const escalationId=randomUUID();
      await run(()=>c5.addEvent(request(officerId,{...propose,id:escalationId,revision:0},{investigationId:secondCase.id})));
      await run(()=>c5.addEvent(request(cashierId,{...confirm,id:randomUUID(),proposalId:escalationId,revision:1},{investigationId:secondCase.id})));
      const protectedDoc={...doc,id:randomUUID(),investigationId:secondCase.id,relatedUsers:[cashierId]};
      await run(()=>reports.create(request(officerId,protectedDoc)));
      assert.equal((await run(()=>c5.details(request(cashierId,{},{investigationId:secondCase.id})))).status,'ESCALATED');
      await assert.rejects(run(()=>reports.details(request(cashierId,{},{reportId:protectedDoc.id}))),{code:'C6_NOT_FOUND'});
      assert.equal((await run(()=>reports.list(request(cashierId)))).items.length,1);
      if(process.env.RUN_C7_PRIVACY_REGRESSION==='1'){
        const program=await import('../src/modules/compliance/program.service.js');
        const summary=await run(()=>program.managementReport(reqForProgram()));
        assert.deepEqual(summary.totals,[]);
        assert.deepEqual(Object.keys(summary).sort(),['policyCounts','totals','year']);
        function reqForProgram(){return request(ownerId,{},{},{year:Number(today.slice(0,4))},tenant,['*']);}
      }


    });
    const close={id:randomUUID(),action:'PROPOSE',revision:3,decision:'CLOSE',reason:'Se documentó la conclusión del caso.'};
    await add(close);
    await add({...confirm,id:randomUUID(),revision:4,proposalId:close.id},cashierId);
    assert.equal((await current()).status,'CLOSED');
    await assert.rejects(add({id:randomUUID(),action:'NOTE',revision:5,reason:'Un caso cerrado no admite notas.'}),{code:'C5_TRANSITION'});
    const reopen={id:randomUUID(),action:'PROPOSE',revision:5,decision:'REOPEN',reason:'Hay antecedentes nuevos que requieren revisión.'};
    await add(reopen);
    await add({...confirm,id:randomUUID(),revision:6,proposalId:reopen.id},cashierId);
    assert.equal((await current()).status,'INVESTIGATING');
    const dismiss={id:randomUUID(),action:'PROPOSE',revision:7,decision:'DISMISS',reason:'Se plantea descartar con una justificación.'};
    await add(dismiss);
    await actorTx(cashierId,db=>db.query(`UPDATE compliance_policy_versions SET status='REVOKED',ended_by=$3,
      end_reason='El procedimiento fue retirado.' WHERE (tenant_id,id)=($1,$2)`,[tenantId,policy.id,cashierId]));
    await assert.rejects(add({...confirm,id:randomUUID(),revision:8,proposalId:dismiss.id},cashierId),{code:'C5_POLICY_REQUIRED'});
    await add({id:randomUUID(),action:'WITHDRAW',revision:8,proposalId:dismiss.id,reason:'Se retiró la propuesta al revocar la política.'});
    assert.equal((await current()).pendingId,null);

  });

  await t.test('evidencias y cronología separadas de SQL directo del Owner y del sujeto interno',async()=>{
    const privateCase = {...opening, id:randomUUID(), candidate:1, revision:1,internalUserId:cashierId};
    await assert.rejects(run(()=>c5.openCase(request(officerId,privateCase))),{code:'C5_ALERT_UNAVAILABLE'});
    const fileId = await actorTx<string>(officerId,async db=>{
      const {id}=(await db.query<{id:string}>(`INSERT INTO stored_files(tenant_id,storage_key,original_name,mime_type,extension,byte_size,sha256,
        malware_scan_status,created_by) VALUES($1,$2,'caso.pdf','application/pdf','pdf',5,repeat('3',64),'CLEAN',$3) RETURNING id`,
        [tenantId,`${tenantId}/compliance-cases/${opening.id}/aa/${randomUUID()}.pdf`,officerId])).rows[0]!;
      await db.query(`INSERT INTO compliance_evidence(tenant_id,target_type,target_id,file_id,sha256,title,uploaded_by,idempotency_key)
        VALUES($1,'INVESTIGATION',$2,$3,repeat('3',64),'Adjunto de prueba',$4,gen_random_uuid())`,[tenantId,opening.id,id,officerId]);
      return id;
    });
    assert.equal((await run(()=>listEvidence(request(officerId,{},{targetType:'INVESTIGATION',targetId:opening.id})))).items[0].fileName,'caso.pdf');
    await actorTx(ownerId,async db=>{
      for(const table of ['compliance_investigations','compliance_investigation_events','compliance_investigation_sources']){
        assert.equal((await db.query(`SELECT 1 FROM ${table} WHERE tenant_id=$1`,[tenantId])).rowCount,0);
      }
      assert.equal((await db.query('SELECT 1 FROM stored_files WHERE id=$1',[fileId])).rowCount,0);
      assert.equal((await db.query("SELECT 1 FROM compliance_evidence WHERE target_type='INVESTIGATION'")).rowCount,0);
    });
    await assert.rejects(actorTx(officerId,db=>db.query('DELETE FROM compliance_investigation_events WHERE tenant_id=$1',[tenantId])),{code:'42501'});
  });
  await t.test('el sujeto interno queda excluido aunque esté designado; páginas sin duplicados', async()=>{
    const sources = await actorTx<{id:string}[]>(officerId,async db=>(await db.query<{id:string}>(`INSERT INTO compliance_screening_checks
      (tenant_id,client_id,actor_id,request_id,request_hash,coverage,candidates,incomplete)
      SELECT $1,$2,$3,gen_random_uuid(),repeat('1',64),'{}','[{"name":"Caso de volumen"}]',false
      FROM generate_series(1,30) RETURNING id`,[tenantId,clientId,officerId])).rows);
    const hidden = {...opening,id:randomUUID(),sourceId:sources[0]!.id,internalUserId:cashierId};
    await run(()=>c5.openCase(request(officerId,hidden)));
    await assert.rejects(run(()=>c5.details(request(cashierId,{},{investigationId:hidden.id}))),{code:'C5_NOT_FOUND'});
    await assert.rejects(run(()=>listEvidence(request(cashierId,{},{targetType:'INVESTIGATION',targetId:hidden.id}))),
      {code:'COMPLIANCE_EVIDENCE_TARGET_NOT_FOUND'});
    const p1 = await run(()=>c5.alerts(request()));
    const p2 = await run(()=>c5.alerts(request(officerId,{},{},{before:p1.next})));
    assert.equal(p1.items.length,25);
    assert.equal(p2.items.length,c6On?9:8);
    assert.equal(new Set([...p1.items,...p2.items].map(a=>`${a.sourceId}:${a.candidate}`)).size,c6On?34:33);
  });

  await t.test('C4: mantiene regla, versión, moneda y operaciones; excluye simulaciones', async()=>{
    const aml = await import('../src/modules/compliance/aml.service.js');
    const day = (await host.query<{day:string}>("SELECT ((now() AT TIME ZONE 'America/Santo_Domingo')::date-2)::text AS day")).rows[0]!.day;
    const {id:session} = (await host.query<{id:string}>(`INSERT INTO cash_sessions(tenant_id,branch_id,cash_register_id,opened_by,
      responsible_user_id,currency,operational_date,opening_amount,opened_at,status,last_activity_at,idempotency_key,session_code)
      VALUES($1,$2,$3,$4,$4,'DOP',$5,0,now(),'OPEN',now(),gen_random_uuid(),'C5-AML') RETURNING id`,
      [tenantId,tenant.branchId,tenant.registerId,officerId,day])).rows[0]!;
    const origin = (await actorTx<{id:string}>(officerId,async db=>(await db.query<{id:string}>(`INSERT INTO cash_movements(tenant_id,branch_id,cash_session_id,movement_type,
      direction,category,amount,currency,operational_date,reason,created_by,idempotency_key,status)
      VALUES($1,$2,$3,'DEPOSIT','INFLOW','Prueba',100,'DOP',$4,'Movimiento de prueba',$5,gen_random_uuid(),'POSTED') RETURNING id`,
      [tenantId,tenant.branchId,session,day,officerId])).rows[0]!)).id;
    const rule = await run(()=>aml.propose(request(officerId,{
      title:'Origen AML sintético',code:'C5-SYNTH',basis:'Documento de prueba para validar la procedencia de alertas.',
      effectiveFrom:day,requestId:randomUUID(),
      configuration:{strategy:'REGULATORY_THRESHOLD',currency:'DOP',kinds:['CASH_IN'],windowDays:1,minTotal:'90',regulatoryAggregation:'SINGLE'}
    })));
    await run(()=>aml.transition(request(cashierId,{action:'APPROVE',justification:'Decisión independiente de una regla sintética.'},{ruleId:rule.id})));
    for (const mode of ['SIMULATION','RETROSPECTIVE']) {
      await run(()=>aml.schedule(request(officerId,{ruleId:rule.id,fromDay:day,toDay:day,mode,requestId:randomUUID()})));
      for(let i=0;i<4 && await aml.runAmlTenant(tenantId);i++) { /* Resume until no eligible batch. */ }
    }
    const alerts = await run(()=>c5.alerts(request(officerId,{},{},{source:'AML'})));
    assert.equal(alerts.items.length,1);
    const source = await run(()=>c5.sourceDetail(request(officerId,{},{
      source:'AML',sourceId:alerts.items[0].sourceId,candidate:'-1'
    })));
    assert.equal(source.version,1);
    assert.equal(source.currency,'DOP');
    assert.equal(source.ruleId,rule.id);
    assert.equal(source.operations[0].id,origin);
  });

  if(c6On) await t.test('C6 RTE: proyección canónica, perfil, política aprobada y dos pagos en 24 h',async()=>{
    const reports=await import('../src/modules/compliance/regulatory-reporting.service.js');
    const {period,cashDay}=(await host.query<{period:string;cashDay:string}>(`SELECT
      to_char(current_date - interval '1 month','YYYY-MM') period,
      (date_trunc('month',current_date - interval '1 month')+interval '10 days')::date::text AS "cashDay"`)).rows[0]!;
    const opening={id:randomUUID(),kind:'RTE',beneficiaryId:clientId,month:period,
      reason:'Evaluación de un período sintético.',content:{conclusion:'Conclusión de efectivo sintética.',limitationsAcknowledged:true}};
    const create=(body=opening)=>run(()=>reports.create(request(officerId,body)));
    await assert.rejects(create(),{code:'C6_POLICY_REQUIRED'});
    const setup=await actorTx<{profile:string;policy:string}>(ownerId,async db=>{
      const {id:profile}=(await db.query<{id:string}>(`INSERT INTO compliance_regulatory_profiles(tenant_id,version,jurisdiction,
        institution_type,supervisor_code,obligated_status,legal_basis,effective_from,proposed_by,idempotency_key,request_hash)
        VALUES($1,1,'DO','FINANCIAL_INTERMEDIARY','SB','OBLIGATED','Perfil institucional de prueba',$2::date-50,$3,
          gen_random_uuid(),repeat('a',64)) RETURNING id`,[tenantId,cashDay,ownerId])).rows[0]!;
      const policyId=(await db.query<{id:string}>(`INSERT INTO compliance_policies(tenant_id,code,category,created_by)
        VALUES($1,'C6-REGULATORY-REPORTING','REPORTING',$2) RETURNING id`,[tenantId,ownerId])).rows[0]!.id;
      const policy=(await db.query<{id:string}>(`INSERT INTO compliance_policy_versions(tenant_id,policy_id,version,title,summary,content,
        effective_from,prepared_by,idempotency_key,request_hash) VALUES($1,$2,1,'Procedimiento RTE sintético','Prueba de efectivo',$3,$4::date-50,$5,
        gen_random_uuid(),repeat('b',64)) RETURNING id`,[tenantId,policyId,JSON.stringify({schema:'regulatory-reporting-do-v1',
          applicability:'DO_GENERAL_155_17',rates:[{day:cashDay,currency:'DOP',usdPerUnit:'0.02',source:'BCRD',reference:'Tasa exclusivamente sintética'}]}),
          cashDay,ownerId])).rows[0]!.id;
      for (const [target,id,sha] of [['PROFILE',profile,'c'.repeat(64)],['POLICY_VERSION',policy,'d'.repeat(64)]]) {
        const file=(await db.query<{id:string}>(`INSERT INTO stored_files(tenant_id,storage_key,original_name,mime_type,extension,byte_size,sha256,
          malware_scan_status,created_by) VALUES($1,$2,'sintetico.pdf','application/pdf','pdf',5,$3,'CLEAN',$4) RETURNING id`,
          [tenantId,`${tenantId}/aa/${randomUUID()}.pdf`,sha,ownerId])).rows[0]!.id;
        await db.query(`INSERT INTO compliance_evidence(tenant_id,target_type,target_id,file_id,sha256,title,uploaded_by,idempotency_key)
          VALUES($1,$2,$3,$4,$5,'Respaldo de prueba',$6,gen_random_uuid())`,[tenantId,target,id,file,sha,ownerId]);
      }
      return {profile,policy};
    });
    await actorTx(cashierId,async db=>{
      await db.query(`UPDATE compliance_regulatory_profiles SET status='APPROVED',decided_by=$3,
        decision_reason='Se validó el perfil sintético.' WHERE (tenant_id,id)=($1,$2)`,[tenantId,setup.profile,cashierId]);
      await db.query(`UPDATE compliance_policy_versions SET status='APPROVED',decided_by=$3,
        decision_reason='Se validó la política sintética.' WHERE (tenant_id,id)=($1,$2)`,[tenantId,setup.policy,cashierId]);
    });
    await actorTx(ownerId,async db=>{
      const register=(await db.query<{id:string}>(`INSERT INTO cash_registers(tenant_id,branch_id,code,name,currency,status,created_by)
        VALUES($1,$2,'C6-TEST','Caja sintética C6','DOP','ACTIVE',$3) RETURNING id`,[tenantId,tenant.branchId,ownerId])).rows[0]!.id;
      const {id:session}=(await db.query<{id:string}>(`INSERT INTO cash_sessions(tenant_id,branch_id,cash_register_id,opened_by,responsible_user_id,
        currency,operational_date,opening_amount,opened_at,status,last_activity_at,idempotency_key,session_code)
        VALUES($1,$2,$3,$4,$4,'DOP',$5,0,$5::date+interval '12 hours','OPEN',now(),gen_random_uuid(),'C6-RTE') RETURNING id`,
        [tenantId,tenant.branchId,register,ownerId,cashDay])).rows[0]!;
      const loan=(await db.query<{id:string}>(`INSERT INTO loans(tenant_id,client_id,loan_number,currency,principal,
        annual_interest_rate,installment_count,frequency,planned_first_payment_date,total_interest,total_payable,status,created_by,
        policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
        VALUES($1,$2,'C6-SYNTH','DOP',1500000,12,2,'MONTHLY',$3,0,1500000,'DISBURSED',$4,$5,'{}',$6,$6) RETURNING id`,
        [tenantId,clientId,cashDay,ownerId,tenant.policyVersionId,tenant.branchId])).rows[0]!.id;
      for(const n of [1,2]){
        await db.query(`INSERT INTO payments(tenant_id,loan_id,receipt_number,currency,amount,payment_date,method,payment_type,received_by,status,
          operational_date,balance_before,balance_after,recorded_by,classification,collection_branch_id,collection_branch_source,payment_channel,
          cash_link_status,synchronized_at,cash_session_id,cash_register_id,created_at)
          VALUES($1,$2,$3,'DOP',400000,$4::date+interval '14 hours','CASH','INSTALLMENT',$5,'CONFIRMED',$4,1500000,1100000,$5,
            'PRINCIPAL_PREPAYMENT',$6,'LOAN_SERVICING_BRANCH','IN_PERSON','SESSION_LINKED',now(),$7,$8,$4::date+interval '14 hours'+$9::int*interval '1 minute')`,
          [tenantId,loan,`P-C6-${n}`,cashDay,ownerId,tenant.branchId,session,register,n]);
      }
    });
    await create();
    const {report}=await run(()=>reports.details(request(officerId,{},{reportId:opening.id})));
    assert.deepEqual(report.snapshot.cash, {...report.snapshot.cash,complete:true,
      windows:[{fromIndex:0,throughIndex:1,usdTotal:'16000'}]});
    assert.equal(report.snapshot.procedureId,setup.policy);
    const step=(actor:string,event:string,revision:number)=>run(()=>reports.transition(request(actor,{
      event,revision,id:randomUUID(),reason:'Justificación sintética de la disposición.'},{reportId:opening.id})));
    await step(officerId,'SUBMIT',1);
    await step(cashierId,'APPROVE',2);
    assert.equal((await run(()=>reports.details(request(officerId,{},{reportId:opening.id})))).report.status,'APPROVED');
  });

});
