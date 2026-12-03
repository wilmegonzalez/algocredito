import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import type {Request} from 'express';
import pg from 'pg';
import {seedCashTenant,fakeRequest,withBranch,type CashFixture} from './helpers/cash-fixture.js';
import {purgeAsOwner} from './helpers/owner-cleanup.js';

test('PostgreSQL C4: gobernanza, cálculo auditable y recuperación por lotes', {skip:process.env.RUN_POSTGRES_TESTS!=='1'},async t=>{
  const {pool,withTenant}=await import('../src/core/database/database.js');
  const {setComplianceActor}=await import('../src/modules/compliance/compliance-context.js');
  const aml=await import('../src/modules/compliance/aml.service.js');
  const governance=await import('../src/modules/compliance/compliance-governance.service.js');
  const {submitDeclaration}=await import('../src/modules/identity/identity.service.js');
  const setup=await pool.connect();
  let a:CashFixture,b:CashFixture;
  try {a=await seedCashTenant(setup,{label:'AML A'}); b=await seedCashTenant(setup,{label:'AML B'});}
  finally{setup.release();}
  t.after(async()=>{
    try { await purgeAsOwner(pool,[a.tenantId,b.tenantId],[a,b].flatMap(f=>[f.ownerId,f.officerId,f.cashierId])); }
    finally {await pool.end();}
  });
  const permissions=['branches.view-all','compliance.view','compliance.officer.confirm','compliance.policies.approve'];
  const req=(f:CashFixture,uid:string,body:unknown={},params:Record<string,string>={},query={})=>
    Object.assign(fakeRequest(f,uid,{role:uid===f.ownerId?'OWNER':'CUSTOM',permissions:uid===f.ownerId?['*']:permissions,body,params}),{query}) as Request;
  const tx=<T>(f:CashFixture,work:Parameters<typeof withTenant<T>>[1])=>withBranch(f,()=>withTenant(f.tenantId,work));
  const actorTx=<T>(f:CashFixture,user:string,work:Parameters<typeof withTenant<T>>[1])=>tx(f,async db=>{await setComplianceActor(db,user);return work(db);});
  await tx(a,async db=>{
    await db.query("UPDATE roles SET permissions=permissions||$2::text[] WHERE tenant_id=$1 AND code IN ('CASH_OFFICER','CASHIER')",[a.tenantId,permissions]);
  });
  const list=(f=a,uid=f.ownerId,query={})=>withBranch(f,()=>aml.dashboard(req(f,uid,{}, {},query)));
  const {days}=await tx(a,async db=>(await db.query<{days:string[]}>(`SELECT ARRAY[
    ((now() AT TIME ZONE 'America/Santo_Domingo')::date-3)::text,
    ((now() AT TIME ZONE 'America/Santo_Domingo')::date-2)::text,
    ((now() AT TIME ZONE 'America/Santo_Domingo')::date-1)::text] AS days`)).rows[0]!);
  const [previous,first,last]=days as [string,string,string];

  await t.test('acceso por designación y SoD; el comodín por sí solo no abre el módulo',async()=>{
    await assert.rejects(list(),{code:'COMPLIANCE_CONFIDENTIAL_ACCESS_REQUIRED'});
    for(const [userId,designationRole,confirmer] of [[a.ownerId,'PRINCIPAL',a.officerId],[a.officerId,'ALTERNATE',a.cashierId]]){
      const proposal=await withBranch(a,()=>governance.proposeDesignation(req(a,a.ownerId,{
        userId,designationRole,basis:'Acta sintética de una institución de prueba.',validFrom:previous,idempotencyKey:randomUUID()
      })));
      await withBranch(a,()=>governance.transitionDesignation(req(a,confirmer!,{reason:'Confirmación independiente.'},{designationId:proposal.id}),'CONFIRM'));
    }
    await withBranch(a,()=>submitDeclaration(req(a,a.officerId,{statement:'NO_RELEVANT_RELATIONSHIPS'})));
    await assert.rejects(list(b),{code:'COMPLIANCE_CONFIDENTIAL_ACCESS_REQUIRED'});
    const wrong=req(a,a.ownerId);
    Object.assign(wrong,{branchContext:{...a.branchContext, mode:'BRANCH',branchId:a.branchId}});
    await assert.rejects(aml.dashboard(wrong),{code:'COMPLIANCE_AML_SCOPE'});
    assert.equal((await list()).rules.length,0);
  });

  const {dop,usd,usdBranch}=await tx(a,async db=>{
    const usdBranch=(await db.query<{id:string}>("INSERT INTO branches(tenant_id,name,code,timezone,currency) VALUES($1,'Dólares','DOL','America/Santo_Domingo','USD') RETURNING id",[a.tenantId])).rows[0]!.id;
    const otherRegister=(await db.query<{id:string}>(`INSERT INTO cash_registers(tenant_id,branch_id,code,name,currency,status,created_by)
      VALUES($1,$2,'C4-USD','Dólares C4','USD','ACTIVE',$3) RETURNING id`,[a.tenantId,usdBranch,a.ownerId])).rows[0]!.id;
    async function session(register:string,currency:string) {
      return (await db.query<{id:string}>(`INSERT INTO cash_sessions(tenant_id,branch_id,cash_register_id,opened_by,responsible_user_id,
        currency,operational_date,opening_amount,opened_at,status,last_activity_at,idempotency_key,session_code)
        VALUES($1,$2,$3,$4,$4,$5,$6,0,now(),'OPEN',now(),gen_random_uuid(),$7) RETURNING id`,
      [a.tenantId,currency==='DOP'?a.branchId:usdBranch,register,a.ownerId,currency,last,`C4-${currency}`])).rows[0]!.id;
    }
    const dop=await session(a.registerId,'DOP');
    const usd=await session(otherRegister,'USD');
    return {dop,usd,usdBranch};
  });
  const movement=(date:string,amount:string,currency='DOP',reversed=false)=>tx(a,async db=>(await db.query<{id:string}>(`
    INSERT INTO cash_movements(tenant_id,branch_id,cash_session_id,movement_type,direction,category,amount,currency,operational_date,
      reason,created_by,idempotency_key,status,reversed_at,reversed_by,reversal_reason)
    VALUES($1,$2,$3,'DEPOSIT','INFLOW','Prueba',$4,$5,$6,'C4 operación sintética',$7,gen_random_uuid(),
      CASE WHEN $8::boolean THEN 'REVERSED' ELSE 'POSTED' END,CASE WHEN $8 THEN now() END,
      CASE WHEN $8 THEN $7::uuid END, CASE WHEN $8 THEN 'Prueba de reverso' END) RETURNING id`,
    [a.tenantId,currency==='DOP'?a.branchId:usdBranch,currency==='DOP'?dop:usd,amount,currency,date,a.ownerId,reversed])).rows[0]!.id);
  await movement(previous,'25');
  const validA=await movement(first,'45');
  const validB=await movement(last,'55');
  const reversed=await movement(last,'49','DOP',true);
  await movement(last,'8000','USD');
  const financialFingerprint=async()=>tx(a,async db=>(await db.query<{hash:string}>(`SELECT md5(string_agg(to_jsonb(m)::text,'' ORDER BY id)) AS hash
    FROM cash_movements m WHERE tenant_id=$1`,[a.tenantId])).rows[0]!.hash);
  const fingerprint=await financialFingerprint();

  const context={strategy:'STRUCTURING',currency:'DOP',kinds:['CASH_IN'],windowDays:2,minTotal:'100',
      minCount:2,maxIndividual:'60',periodic:{intervalDays:1,scanDays:2}};
  const draft=await withBranch(a,()=>aml.propose(req(a,a.ownerId,{
    title:'Acumulado sintético de efectivo',code:'SAMPLE-AML',basis:'Política ficticia aprobada solo para datos sintéticos.',
    effectiveFrom:first,requestId:randomUUID(),configuration:context
  })));
  const approve=(actor=a.officerId,action='APPROVE')=>withBranch(a,()=>aml.transition(req(a,actor,{
    action,justification:'Decisión institucional sintética.'},{ruleId:draft.id})));
  const run=(mode:string,requestId=randomUUID())=>withBranch(a,()=>aml.schedule(req(a,a.ownerId,{
    ruleId:draft.id,fromDay:first,toDay:last,mode,requestId
  })));
  const resume=async(periodic=false)=>{for(let i=0;i<12;i++){if(!await aml.runAmlTenant(a.tenantId,{periodic}))break;}};
  const readRuns=()=>actorTx(a,a.ownerId,async db=>(await db.query(`SELECT id,mode,state,processed,failures FROM compliance_aml_runs WHERE tenant_id=$1 ORDER BY cutoff_at,id`,[a.tenantId])).rows);
  await t.test('simulación aislada y acumulación exacta; excluye otra moneda y original revertido',async()=>{
    await assert.rejects(run('RETROSPECTIVE'),{code:'COMPLIANCE_AML_TRANSITION'});
    const preview=await run('SIMULATION');
    await aml.runAmlTenant(a.tenantId);
    assert.equal((await readRuns()).find(r=>r.id===preview.id).state,'PENDING','cursor persistido tras el primer día');
    await resume();
    const snapshot=(await readRuns()).find(r=>r.id===preview.id);
    assert.equal(snapshot.state,'COMPLETE',JSON.stringify(snapshot));
    assert.equal((await list()).items.length,0);
    const simulation=(await list(a,a.ownerId,{runId:preview.id})).items[0];
    assert.equal(simulation.measurements.total,'100.00');
    assert.equal(simulation.currency,'DOP');
    assert.equal(simulation.simulation,true);
    const trace=await withBranch(a,()=>aml.findingDetails(req(a,a.ownerId,{}, {findingId:simulation.id})));
    assert.deepEqual(trace.operations.map((op:{id:string})=>op.id),[validA,validB]);
  });
  await t.test('fallo al persistir no adelanta el cursor y el reintento recupera el hallazgo',async()=>{
    const preview=await run('SIMULATION');
    await aml.runAmlTenant(a.tenantId);
    await actorTx(a,a.ownerId,db=>db.query(`ALTER TABLE compliance_aml_findings
      ADD CONSTRAINT c4_fixture_fail_once CHECK (run_id<>'${preview.id}'::uuid)`));
    try {
      await aml.runAmlTenant(a.tenantId);
      const failed=(await readRuns()).find(row=>row.id===preview.id);
      assert.equal(failed.state,'PENDING');
      assert.equal(failed.failures,1);
      assert.equal((await list(a,a.ownerId,{runId:preview.id})).items.length,0);
    } finally {
      await actorTx(a,a.ownerId,db=>db.query('ALTER TABLE compliance_aml_findings DROP CONSTRAINT c4_fixture_fail_once'));
    }
    await actorTx(a,a.ownerId,db=>db.query('UPDATE compliance_aml_runs SET next_attempt_at=now() WHERE tenant_id=$1 AND id=$2',[a.tenantId,preview.id]));
    await resume();
    assert.equal((await readRuns()).find(row=>row.id===preview.id).state,'COMPLETE');
    assert.equal((await list(a,a.ownerId,{runId:preview.id})).items.length,1);
  });
  await t.test('aprobación independiente, replay concurrente, deduplicación y decisión de falso positivo',async()=>{
    await assert.rejects(approve(a.ownerId),{code:'COMPLIANCE_AML_INDEPENDENT_REVIEW'});
    await approve();
    const key=randomUUID();
    const [one,two]=await Promise.all([run('RETROSPECTIVE',key),run('RETROSPECTIVE',key)]);
    assert.equal(one.id,two.id);
    await Promise.all([aml.runAmlTenant(a.tenantId),aml.runAmlTenant(a.tenantId)]);
    await resume();
    assert.equal((await list()).items.length,1);
    const result=(await list()).items[0];
    const decide=(actor:string)=>withBranch(a,()=>aml.reviewFinding(req(a,actor,{
      decision:'FALSE_POSITIVE',justification:'Movimientos legítimos justificables en la prueba.'
    },{findingId:result.id})));
    await assert.rejects(decide(a.ownerId),{message:'COMPLIANCE_AML_INDEPENDENT_REVIEW'});
    await decide(a.officerId);
    assert.equal((await list()).items[0].decision,'FALSE_POSITIVE');
    await run('RETROSPECTIVE');await resume(true);
    assert.equal((await list()).items.length,1);
    assert.equal((await readRuns()).filter(x=>x.mode==='PERIODIC').length,1);
  });
  await t.test('la desactivación cancela trabajo pendiente sin borrar historia ni cambiar Caja',async()=>{
    const job=await run('RETROSPECTIVE');
    await approve(a.officerId,'DISABLE');
    await resume(true);
    assert.equal((await readRuns()).find(r=>r.id===job.id).state,'CANCELED');
    assert.equal((await list()).items[0].decision,'FALSE_POSITIVE');
    assert.equal(await financialFingerprint(),fingerprint);
    await actorTx(a,a.ownerId,async db=>{
      const findings=await db.query(`SELECT kind,id FROM compliance_aml_operations WHERE id=$1 ORDER BY kind`,[reversed]);
      assert.deepEqual(findings.rows.map(row=>row.kind),['CASH_IN','REVERSAL']);
    });
  });
  await t.test('la programación recupera períodos completos tras una interrupción del worker',async()=>{
    const backlog=await withBranch(a,()=>aml.propose(req(a,a.ownerId,{
      title:'Recuperación periódica',code:'SAMPLE-BACKLOG',basis:'Ejemplo interno para verificar recuperación de períodos.',
      effectiveFrom:'2020-01-01',requestId:randomUUID(),configuration:context
    })));
    await withBranch(a,()=>aml.transition(req(a,a.officerId,{
      action:'APPROVE',justification:'Prueba sintética de revisión independiente.'
    },{ruleId:backlog.id})));
    await actorTx(a,a.ownerId,async db=>{
      const job=(await db.query<{id:string}>(`INSERT INTO compliance_aml_runs(tenant_id,rule_id,request_id,requested_by,mode,from_day,
        to_day,scheduled_day,work_day) VALUES($1,$2,gen_random_uuid(),$3,'PERIODIC',$4::date-2,$4::date-1,$4,$4::date-2) RETURNING id`,
        [a.tenantId,backlog.id,a.ownerId,previous])).rows[0]!;
      await db.query("UPDATE compliance_aml_runs SET state='COMPLETE',finished_at=now() WHERE id=$1",[job.id]);
    });
    await resume(true);
    const days=await actorTx(a,a.ownerId,db=>db.query<{scheduled_day:string;state:string}>(`
      SELECT scheduled_day::text,state FROM compliance_aml_runs WHERE rule_id=$1 ORDER BY scheduled_day`,[backlog.id]));
    assert.equal(days.rows.length,4);
    assert.deepEqual(days.rows.slice(0,3).map(row=>row.scheduled_day),[previous,first,last]);
    assert.ok(days.rows.every(row=>row.state==='COMPLETE'));
  });
  await t.test('un pago con prepago canónico se proyecta una vez y usa el titular del préstamo',async()=>{
    const ids=await tx(a,async db=>{
      const client=(await db.query<{id:string}>(`INSERT INTO clients(tenant_id,first_name,last_name,phone,created_by,
          approval_status,status,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
        VALUES($1,'Crédito','Sintético','8095550174',$2,'APPROVED','ACTIVE',$3,'{}',$4,$4) RETURNING id`,
        [a.tenantId,a.ownerId,a.policyVersionId,a.branchId])).rows[0]!.id;
      const loan=(await db.query<{id:string}>(`INSERT INTO loans(tenant_id,client_id,loan_number,currency,principal,
        annual_interest_rate,installment_count,frequency,planned_first_payment_date,total_interest,total_payable,status,
        created_by,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
        VALUES($1,$2,'AML-SYNTHETIC','DOP',5000,12,2,'MONTHLY',$3,0,5000,'DISBURSED',$4,$5,'{}',$6,$6) RETURNING id`,
        [a.tenantId,client,last,a.ownerId,a.policyVersionId,a.branchId])).rows[0]!.id;
      const payment=(await db.query<{id:string}>(`INSERT INTO payments(tenant_id,loan_id,receipt_number,currency,amount,payment_date,
        method,payment_type,received_by,status,operational_date,balance_before,balance_after,recorded_by,classification,
        collection_branch_id,collection_branch_source,payment_channel,cash_link_status,synchronized_at,cash_session_id,cash_register_id)
        VALUES($1,$2,'P-AML-SYNTH','DOP',250,now(),'CASH','INSTALLMENT',$3,'CONFIRMED',$4,5000,4750,$3,
          'PRINCIPAL_PREPAYMENT',$5,'LOAN_SERVICING_BRANCH','IN_PERSON','SESSION_LINKED',now(),$6,$7) RETURNING id`,
        [a.tenantId,loan,a.ownerId,last,a.branchId,dop,a.registerId])).rows[0]!.id;
      return {payment,client};
    });
    const data=await actorTx(a,a.ownerId,db=>db.query(`SELECT kind,subject_kind,subject_id,amount::text,prepayment,third_party
      FROM compliance_aml_operations WHERE id=$1`,[ids.payment]));
    assert.deepEqual(data.rows,[{kind:'PAYMENT',subject_kind:'CLIENT',subject_id:ids.client,amount:'250.00',prepayment:true,third_party:null}]);
  });
  await t.test('métodos restantes, dos ventanas y paginación de 81 sujetos sintéticos', async()=>{
    const {evaluateAmlSlice}=await import('../src/modules/compliance/aml-evaluation.js');
    const {amlConfiguration}=await import('../src/modules/compliance/aml-rules.js');
    await actorTx(a,a.ownerId,async db=>{
      // Aísla el cálculo del adaptador nativo, comprobado por separado con Caja.
      await db.query(`CREATE TEMP TABLE compliance_aml_operations (tenant_id uuid,kind text,id uuid,client_id uuid,
        branch_id uuid,currency text,amount numeric,day date,recorded_at timestamptz,reversed_at timestamptz,
        channel text,prepayment boolean,third_party boolean,subject_kind text,subject_id uuid,ref_key text) ON COMMIT DROP`);
      const borrower=(await db.query<{id:string}>(`INSERT INTO clients(tenant_id,first_name,last_name,phone,created_by,approval_status,status,
        policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
        VALUES($1,'Persona','Sintética','8095550122',$2,'APPROVED','ACTIVE',$3,'{}',$4,$4) RETURNING id`,[a.tenantId,a.ownerId,a.policyVersionId,a.branchId])).rows[0]!.id;
      const profile=(await db.query<{id:string}>(`INSERT INTO client_compliance_profiles(tenant_id,client_id,version,nationality,residence_country,
        pep_status,economic_activity,source_of_funds,expected_monthly_band,risk_rating,due_diligence_level,next_review_on,prepared_by)
        VALUES($1,$2,1,'DO','DO','NOT_PEP','Comercio','SALARY','UP_TO_25K','LOW','STANDARD',current_date+30,$3) RETURNING id`,
      [a.tenantId,borrower,a.ownerId])).rows[0]!.id;
      await db.query(`INSERT INTO client_compliance_reviews(tenant_id,profile_id,decision,reason,reviewed_by,reviewed_at)
        VALUES ($1,$2,'APPROVED','Aprobación sintética',$3,$4::date+interval '15 hours')`,[a.tenantId,profile,a.officerId,previous]);
      const source=`INSERT INTO pg_temp.compliance_aml_operations SELECT $1,$4,k,$2,$3,'DOP',$5,$6,$6::date+interval '12 hours',null,
        'TRANSFER',$7,$8,'CLIENT',$2,k::text FROM (SELECT gen_random_uuid() AS k) x`;
      for (const entry of [
        ['PAYMENT','27',previous,false,null],['PAYMENT','75',last,true,null],['PAYMENT','30',last,false,null],
        ['BANK_DEPOSIT','900',last,false,true],['BANK_DEPOSIT','900',last,false,null],['BANK_DEPOSIT','900',last,false,false]
      ]) await db.query(source,[a.tenantId,borrower,a.branchId,...entry]);
      const evaluate=(configuration:unknown,after:string|null=null)=>evaluateAmlSlice(db,{
        tenantId:a.tenantId,after,day:last,cutoff:new Date().toISOString(),rule:amlConfiguration.parse(configuration)
      });
      const base={currency:'DOP',kinds:['PAYMENT'],windowDays:1,minTotal:'60'};
      assert.equal((await evaluate({...base,strategy:'PREPAYMENT'})).findings[0]?.measurements.total,'75');
      assert.equal((await evaluate({...base,strategy:'REGULATORY_THRESHOLD',regulatoryAggregation:'SINGLE'})).findings[0]?.evidence.length,1);
      assert.equal((await evaluate({...base,strategy:'REGULATORY_THRESHOLD',regulatoryAggregation:'ACCUMULATED'})).findings[0]?.measurements.total,'105');
      assert.equal((await evaluate({...base,strategy:'THIRD_PARTY',kinds:['BANK_DEPOSIT']})).findings[0]?.evidence.length,1);
      assert.equal((await evaluate({...base,strategy:'PROFILE_DEVIATION',bands:{UP_TO_25K:'80'}})).findings[0]?.measurements.profileId,profile);
      assert.equal((await evaluate({...base,strategy:'ACTIVITY_SPIKE',windowDays:2,multiplier:'3'})).findings[0]?.measurements.previousTotal,'27');
      await db.query(`INSERT INTO pg_temp.compliance_aml_operations
        SELECT $1,'PAYMENT',gen_random_uuid(),s.client,$2,'DOP',100,$3,$3::date+interval '12 hours',null,
         'TRANSFER',false,null,'CLIENT',s.client,s.client::text||':'||sequence.number FROM
         (SELECT gen_random_uuid() AS client FROM generate_series(1,80)) s CROSS JOIN generate_series(1,64) AS sequence(number)`,[a.tenantId,a.branchId,last]);
      const collect={...base,strategy:'ACCUMULATION'};
      const started=performance.now();
      const one=await evaluate(collect),two=await evaluate(collect,one.after_key),three=await evaluate(collect,two.after_key);
      assert.equal(one.subjects,40);assert.equal(two.subjects,40);assert.equal(three.subjects,1);
      assert.equal(new Set([...one.findings,...two.findings,...three.findings].map(item=>item.subject_id)).size,81);
      const witnesses=[...one.findings,...two.findings,...three.findings].reduce((sum,item)=>sum+item.evidence.length,0);
      assert.equal(witnesses,5122);
      t.diagnostic(`81 sujetos, 5122 operaciones elegibles y tres lotes: ${Math.round(performance.now()-started)} ms (clúster local sintético).`);
    });
  });
  await t.test('RLS real deniega filas y la proyección a una sesión sin designación',async()=>{
    if(!process.env.ACCOUNTS_RUNTIME_DATABASE_URL) throw new Error('Falta un rol de aplicación desechable.');
    const db=new pg.Client({connectionString:process.env.ACCOUNTS_RUNTIME_DATABASE_URL});
    await db.connect();
    try {
      await db.query("SELECT set_config('app.tenant_id',$1,false),set_config('app.compliance_actor',$2,false)",[a.tenantId,a.cashierId]);
      for(const relation of ['compliance_aml_rules','compliance_aml_runs','compliance_aml_findings','compliance_aml_reviews','compliance_aml_operations']){
        assert.equal((await db.query(`SELECT count(*)::int AS n FROM ${relation}`)).rows[0].n,0);
      }
      await db.query("SELECT set_config('app.tenant_id',$1,false),set_config('app.compliance_actor',$2,false)",[b.tenantId,a.ownerId]);
      assert.equal((await db.query('SELECT count(*)::int AS n FROM compliance_aml_findings')).rows[0].n,0);
    } finally{await db.end();}
  });
});
