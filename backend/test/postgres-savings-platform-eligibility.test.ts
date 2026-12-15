import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {Request} from 'express';

/*
 * 180: la elegibilidad para captar ahorro la decide solo AlgoCrédito Admin. La
 * declaración del propietario (o una firma importada) es la base jurídica que se
 * solicita revisar; ninguna vía de la empresa, del runtime público ni de la API
 * interna produce la decisión. Suspender o revocar detiene nuevas operaciones y
 * conserva devoluciones, saldos e historia.
 */
const enabled=process.env.RUN_POSTGRES_TESTS==='1';
const files=enabled?mkdtempSync(join(tmpdir(),'savings-eligibility-files-')):join(tmpdir(),'savings-eligibility-unused');
process.env.FILE_STORAGE_ROOT=files;
process.env.SUBSCRIPTION_BILLING_AUTHORITY='LOCAL';process.env.DEV_SUBSCRIPTION_SIMULATOR='true';
const ownerUrl=process.env.APP_TEST_DATABASE_URL??process.env.DATABASE_URL;
if(enabled){assert.ok(process.env.ACCOUNTS_RUNTIME_DATABASE_URL,'Restricted runtime required');process.env.DATABASE_URL=process.env.ACCOUNTS_RUNTIME_DATABASE_URL;}

test('PostgreSQL180: elegibilidad de ahorro exclusiva de AlgoCrédito Admin',{skip:!enabled},async t=>{
 assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE,'1');
 const {default:pg}=await import('pg');const admin=new pg.Client({connectionString:ownerUrl});await admin.connect();
 const runtime=new pg.Client({connectionString:process.env.ACCOUNTS_RUNTIME_DATABASE_URL});await runtime.connect();
 const {pool,withTenant}=await import('../src/core/database/database.js');
 const {seedCashTenant,fakeRequest,withBranch}=await import('./helpers/cash-fixture.js');
 const {seedAccountsUi}=await import('./fixtures/accounts-e2e-seed.js');
 const {purgeTenant}=await import('./helpers/purge-tenant.js');
 const {grantPlatformEligibility}=await import('./helpers/platform-eligibility.js');
 const {default:bcrypt}=await import('bcryptjs');
 const service=await import('../src/modules/accounts/account-enablement.service.js');
 const accounts=await import('../src/modules/accounts/accounts.service.js');
 const identity=await import('../src/modules/identity/identity.service.js');
 const gates=await import('../src/modules/accounts/account-gates.js');
 const {ENABLEMENT_TERMS_VERSION}=await import('../src/modules/accounts/account-enablement.rules.js');
 const {createDeposit}=await import('../src/modules/accounts/account-deposit.service.js');
 const {createWithdrawal}=await import('../src/modules/accounts/account-withdrawal.service.js');
 const password='Synthetic-owner-only-180-00001';
 const fixtures:Array<Awaited<ReturnType<typeof seedCashTenant>>>=[];const extraActors:string[]=[];
 t.after(async()=>{try{for(const f of fixtures)await purgeTenant(admin,f.tenantId);
  await admin.query('DELETE FROM users WHERE id=ANY($1::uuid[])',[[...fixtures.flatMap(f=>[f.ownerId,f.officerId,f.cashierId]),...extraActors]]);}
  finally{await pool.end();await runtime.end();await admin.end();rmSync(files,{recursive:true,force:true});}});

 async function fixture(label:string){
  const f=await seedCashTenant(admin,{label});fixtures.push(f);
  await admin.query('UPDATE organizations SET legal_name=$2 WHERE id=$1',[f.tenantId,label]);
  await admin.query(`INSERT INTO subscriptions(tenant_id,plan_id,status,billing_authority) SELECT $1,id,'ACTIVE','LOCAL_LEGACY' FROM plans WHERE code='ENTERPRISE'`,[f.tenantId]);
  await admin.query('UPDATE tenant_policy_versions SET is_current=false WHERE tenant_id=$1',[f.tenantId]);
  const seed=await withTenant(f.tenantId,c=>seedAccountsUi(c as never,f.tenantId,f.ownerId));
  await admin.query('UPDATE organizations SET current_policy_version_id=(SELECT id FROM tenant_policy_versions WHERE tenant_id=$1 AND is_current) WHERE id=$1',[f.tenantId]);
  await admin.query('UPDATE users SET password_hash=$2 WHERE id=$1',[f.ownerId,await bcrypt.hash(password,4)]);
  const approver=(await admin.query('SELECT id FROM users WHERE username=$1',[seed.approver.username])).rows[0].id;extraActors.push(approver);
  const req=(body:unknown={},params:Record<string,string>={},actor=f.ownerId,headers:Record<string,string>={})=>{
   const r=fakeRequest(f,actor,{role:'OWNER',permissions:['*'],body,params}) as unknown as Request;r.get=((key:string)=>headers[key]) as Request['get'];return r;};
  const call=<T>(job:()=>Promise<T>)=>withBranch(f,job);
  return {f,seed,approver,req,call};
 }
 type Fx=Awaited<ReturnType<typeof fixture>>;
 async function declare(x:Fx,extra:Record<string,unknown>={}){
  const v=await x.call(()=>service.enablementOverview(x.req()));
  const headers={'X-Document-Kind':'LEGAL_BASIS','X-Document-Reference':'Synthetic legal evidence 180','X-Upload-Key':randomUUID(),'X-File-Name':'legal.pdf','Content-Type':'application/pdf'};
  const doc=await x.call(()=>service.uploadEnablementDocument(x.req(Buffer.from('%PDF-1.4\n%%EOF'),{},x.f.ownerId,headers)));
  const type=v.types.find(y=>y.code==='SAVINGS_DEMAND')!;
  return x.call(()=>service.saveEnablement(x.req({identityFingerprint:v.identityFingerprint,action:'ENABLED',expectedVersion:type.version,
   institutionKind:'SUPERVISED_DEPOSIT',country:'DO',legalReference:'Resolution synthetic 180',authority:'Synthetic authority',fiscalMode:'NON_REMUNERATED',
   validFrom:v.institution.today,validUntil:null,documentIds:[doc.id],termsVersion:ENABLEMENT_TERMS_VERSION,accepted:true,identityConfirmed:true,
   reason:'Synthetic legal declaration 180',idempotencyKey:randomUUID(),password,...extra},{productType:'SAVINGS_DEMAND'})));
 }
 const authorized=(x:Fx)=>x.call(()=>withTenant(x.f.tenantId,c=>gates.legalClassAuthorized(c,x.f.tenantId,'DEPOSIT_TAKING')));
 const stateOf=async(x:Fx)=>(await x.call(()=>service.enablementOverview(x.req()))).types.find(y=>y.code==='SAVINGS_DEMAND')!;
 async function asAdmin<T>(tenantId:string,work:(c:typeof admin)=>Promise<T>,roles='["SUPERADMIN"]',actor:string=randomUUID()){
  await admin.query('BEGIN');
  try{await admin.query(`SELECT set_config('app.tenant_id',$1,true),set_config('app.admin_actor_id',$2,true),set_config('app.admin_actor_roles',$3,true)`,[tenantId,actor,roles]);
   const r=await work(admin);await admin.query('COMMIT');return r;}catch(e){await admin.query('ROLLBACK');throw e;}
 }
 const decide=(tenantId:string,action:string,args:{declaration?:string|null;signed?:string|null;sequence:number;validUntil?:string|null;request?:string;requestedBy?:string;approvedBy?:string},roles?:string,actor?:string)=>
  asAdmin(tenantId,c=>c.query(`SELECT platform_admin_savings_eligibility_decision_180($1,'DEPOSIT_TAKING',$2,$3,$4,$5,$6,'Decisión sintética de la plataforma 180',$7,$8,$9,'{}'::jsonb) AS s`,
   [tenantId,action,args.declaration??null,args.signed??null,args.sequence,args.validUntil??null,args.requestedBy??randomUUID(),args.approvedBy??randomUUID(),args.request??randomUUID()]),roles,actor);
 const ownerQ=async(tenantId:string,statement:string,values:unknown[]=[])=>{
  await admin.query("SELECT set_config('app.tenant_id',$1,false),set_config('app.branch_all','true',false)",[tenantId]);return admin.query(statement,values);};
 const lastSequence=async(tenantId:string)=>(await ownerQ(tenantId,'SELECT coalesce(max(sequence),0)::int AS s FROM account_platform_eligibility_decisions WHERE tenant_id=$1',[tenantId])).rows[0].s as number;
 const asRuntime=async(tenantId:string,statement:string,values:unknown[]=[])=>{
  await runtime.query('BEGIN');
  try{await runtime.query(`SELECT set_config('app.tenant_id',$1,true),set_config('app.admin_actor_id',$2,true),set_config('app.admin_actor_roles','["SUPERADMIN"]',true)`,[tenantId,randomUUID()]);
   return await runtime.query(statement,values);}finally{await runtime.query('ROLLBACK');}
 };

 const a=await fixture('Elegibilidad A');const b=await fixture('Elegibilidad B');
 for(const x of [a,b])for(const actor of [x.f.ownerId,x.approver])await x.call(()=>identity.submitDeclaration(x.req({statement:'NO_RELEVANT_RELATIONSHIPS'},{},actor)));
 let declaration:{id:string};

 await t.test('1-3: el propietario solicita; ni él ni un administrador de la empresa se conceden la elegibilidad',async()=>{
  await assert.rejects(declare({...a,req:(body:unknown={},params:Record<string,string>={},_actor=a.f.ownerId,headers:Record<string,string>={})=>a.req(body,params,a.f.cashierId,headers)}),{code:'ACCOUNT_DECLARATION_OWNER_REQUIRED'});
  declaration=await declare(a) as {id:string};
  assert.equal(await authorized(a),false);
  const type=await stateOf(a);assert.equal(type.state,'PLATFORM_REVIEW_PENDING');assert.equal(type.eligibility?.state,'PENDING_REVIEW');
  assert.equal(type.eligibility?.legalBasisValid,true);
  assert.equal(await a.call(()=>withTenant(a.f.tenantId,c=>gates.interestClassAuthorized(c,a.f.tenantId,'DEPOSIT_TAKING'))),false);
  const unremunerated=await a.call(()=>accounts.createProduct(a.req({code:'AHO-SUSCRIPCION',productType:'SAVINGS_DEMAND',version:{name:'Ahorro sin intereses',changeReason:'Admisión por suscripción'}})));
  assert.ok(unremunerated.id);
 });

 await t.test('4: no hay campo de API que conceda elegibilidad',async()=>{
  const v=await a.call(()=>service.enablementOverview(a.req()));const type=v.types.find(y=>y.code==='SAVINGS_DEMAND')!;
  await assert.rejects(a.call(()=>service.saveEnablement(a.req({identityFingerprint:v.identityFingerprint,action:'ENABLED',expectedVersion:type.version,
   institutionKind:'SUPERVISED_DEPOSIT',country:'DO',legalReference:'Resolution',authority:'Authority',fiscalMode:'NON_REMUNERATED',validFrom:v.institution.today,
   validUntil:null,documentIds:[],termsVersion:ENABLEMENT_TERMS_VERSION,accepted:true,identityConfirmed:true,reason:'Intento con bandera',
   idempotencyKey:randomUUID(),password,platformEligible:true,eligibility:'GRANTED'},{productType:'SAVINGS_DEMAND'}))),/Unrecognized|unrecognized|ZodError|platformEligible/);
  assert.equal(await authorized(a),false);
 });

 await t.test('5, 19: el runtime público no escribe ni ejecuta la decisión aunque falsifique el contexto Admin',async()=>{
  await assert.rejects(asRuntime(a.f.tenantId,`INSERT INTO account_platform_eligibility_decisions(tenant_id,regulatory_class,sequence,action,declaration_id,reason,requested_by,approved_by,executed_by,admin_request_id)
   VALUES($1,'DEPOSIT_TAKING',1,'GRANTED',$2,'Autoconcesión directa',gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid())`,[a.f.tenantId,declaration.id]),{code:'42501'});
  await assert.rejects(asRuntime(a.f.tenantId,`SELECT platform_admin_savings_eligibility_decision_180($1,'DEPOSIT_TAKING','GRANTED',$2,NULL,0,NULL,'Autoconcesión por función',gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),'{}')`,[a.f.tenantId,declaration.id]),{code:'42501'});
  await assert.rejects(asRuntime(a.f.tenantId,'SELECT platform_admin_savings_overview_180($1)',[a.f.tenantId]),{code:'42501'});
  await assert.rejects(asRuntime(a.f.tenantId,'SELECT * FROM platform_admin_savings_queue_180(10,0)'),{code:'42501'});
  await assert.rejects(asRuntime(a.f.tenantId,'TRUNCATE account_platform_eligibility_decisions'),{code:'42501'});
  const privileges=(await admin.query(`SELECT has_table_privilege($1,'account_platform_eligibility_decisions','INSERT') i,has_table_privilege($1,'account_platform_eligibility_decisions','UPDATE') u,
   has_table_privilege($1,'account_platform_eligibility_decisions','DELETE') d,has_table_privilege($1,'account_platform_eligibility_decisions','SELECT') s,
   has_function_privilege('public','platform_admin_savings_eligibility_decision_180(uuid,character varying,text,uuid,uuid,integer,date,text,uuid,uuid,uuid,jsonb)','EXECUTE') pub`,[new URL(process.env.ACCOUNTS_RUNTIME_DATABASE_URL!).username])).rows[0];
  assert.deepEqual(privileges,{i:false,u:false,d:false,s:true,pub:false});
  assert.equal(await authorized(a),false);
 });

 await t.test('7: un rol de plataforma sin autoridad de seguridad no ejecuta el contrato',async()=>{
  await assert.rejects(decide(a.f.tenantId,'GRANTED',{declaration:declaration.id,sequence:0},'["COMMERCIAL_ADMIN","AUDITOR"]'),/PLATFORM_ADMIN_ACTOR_INVALID/);
  await assert.rejects(decide(a.f.tenantId,'GRANTED',{declaration:declaration.id,sequence:0},'[]'),/PLATFORM_ADMIN_ACTOR_INVALID/);
  const actor=randomUUID();
  await assert.rejects(decide(a.f.tenantId,'GRANTED',{declaration:declaration.id,sequence:0,requestedBy:actor},undefined,actor),/PLATFORM_ADMIN_DECISION_INVALID/,'el solicitante no ejecuta');
  const same=randomUUID();
  await assert.rejects(decide(a.f.tenantId,'GRANTED',{declaration:declaration.id,sequence:0,requestedBy:same,approvedBy:same}),/PLATFORM_ADMIN_DECISION_INVALID/,'el solicitante no aprueba');
 });

 await t.test('15-16: contexto de otra empresa, bases ajenas y secuencias obsoletas se rechazan',async()=>{
  const declB=await declare(b) as {id:string};
  await assert.rejects(asAdmin(a.f.tenantId,c=>c.query(`SELECT platform_admin_savings_eligibility_decision_180($1,'DEPOSIT_TAKING','GRANTED',$2,NULL,0,NULL,'Contexto cruzado de empresa',gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),'{}')`,[b.f.tenantId,declB.id])),/PLATFORM_ADMIN_TENANT_CONTEXT/);
  await assert.rejects(decide(a.f.tenantId,'GRANTED',{declaration:declB.id,sequence:0}),/ACCOUNT_ELIGIBILITY_BASIS_STALE/);
  await assert.rejects(decide(a.f.tenantId,'GRANTED',{declaration:declaration.id,sequence:3}),/ACCOUNT_ELIGIBILITY_STALE/);
  await assert.rejects(decide(a.f.tenantId,'GRANTED',{declaration:declaration.id,signed:randomUUID(),sequence:0}),/PLATFORM_ADMIN_DECISION_INVALID/);
  await assert.rejects(decide(a.f.tenantId,'SUSPENDED',{sequence:0}),/ACCOUNT_ELIGIBILITY_TRANSITION_INVALID/);
  assert.equal(await authorized(a),false);assert.equal(await authorized(b),false);
 });

 let product:{id:string},account:{id:string};let note:string;
 await t.test('9-12: decisión de plataforma válida habilita configurar y operar conforme a los permisos',async()=>{
  const request=randomUUID();
  assert.equal((await decide(a.f.tenantId,'GRANTED',{declaration:declaration.id,sequence:0,request})).rows[0].s,1);
  await assert.rejects(decide(a.f.tenantId,'SUSPENDED',{sequence:1,request}),{code:'23505'},'17: una solicitud produce un solo efecto');
  await assert.rejects(decide(a.f.tenantId,'GRANTED',{declaration:declaration.id,sequence:null as unknown as number}),/ACCOUNT_ELIGIBILITY_STALE/);
  await assert.rejects(decide(a.f.tenantId,'GRANTED',{declaration:declaration.id,sequence:1}),/ACCOUNT_ELIGIBILITY_ALREADY_GRANTED/);
  assert.equal(await authorized(a),true);assert.equal(await authorized(b),false,'la decisión de A no habilita a B');
  assert.equal((await stateOf(a)).state,'DECLARED_ENABLED');
  product=await a.call(()=>accounts.createProduct(a.req({code:'AHO-180',productType:'SAVINGS_DEMAND',version:{name:'Ahorro 180',changeReason:'Producto sintético',requiresIdentityDocument:false,dualControlThreshold:'1000.00'}}))) as {id:string};
  const requested=await a.call(()=>accounts.requestAccount(a.req({productId:product.id,clientId:a.seed.clientId,idempotencyKey:randomUUID()}))) as any;
  account=await a.call(()=>accounts.approveAccount(a.req({version:requested.body.version,reason:'Aprobación independiente'},{accountId:requested.body.id},a.approver))) as unknown as {id:string};
  note=(await admin.query("SELECT id FROM currency_denominations WHERE currency='DOP' AND face_value=100")).rows[0].id;
  await a.call(()=>createDeposit(a.req({amount:'300.00',depositorClientId:a.seed.clientId,receivedLines:[{denominationId:note,quantity:3}],idempotencyKey:randomUUID()},{accountId:account.id})));
 });

 const ledger=async()=>(await ownerQ(a.f.tenantId,`SELECT md5(coalesce(string_agg(to_jsonb(m)::text,'|' ORDER BY m.sequence),'')) AS h,
   coalesce(sum(CASE m.direction WHEN 'CREDIT' THEN m.amount ELSE -m.amount END),0)::text AS balance FROM customer_account_movements m WHERE m.tenant_id=$1 AND m.account_id=$2`,[a.f.tenantId,account.id])).rows[0];

 await t.test('13-14: suspensión de plataforma impide nuevas operaciones y conserva devoluciones e historia',async()=>{
  const before=await ledger();assert.equal(before.balance,'300.00');
  await decide(a.f.tenantId,'SUSPENDED',{sequence:1});
  assert.equal(await authorized(a),false);assert.equal((await stateOf(a)).state,'PLATFORM_SUSPENDED');
  assert.deepEqual(await ledger(),before,'la suspensión no toca movimientos ni saldo');
  await assert.rejects(a.call(()=>accounts.requestAccount(a.req({productId:product.id,clientId:a.seed.clientId,idempotencyKey:randomUUID()}))),{code:'ACCOUNT_AUTHORIZATION_REQUIRED'});
  await assert.rejects(a.call(()=>createDeposit(a.req({amount:'100.00',depositorClientId:a.seed.clientId,receivedLines:[{denominationId:note,quantity:1}],idempotencyKey:randomUUID()},{accountId:account.id}))));
  // Intereses, transferencias, pagos desde cuentas y débitos automáticos comparten la admisión SQL.
  assert.equal((await admin.query("SELECT account_interest_authorized_174($1,'DEPOSIT_TAKING') AS ok",[a.f.tenantId])).rows[0].ok,false);
  for(const fn of ['account_interest_authorized_174','customer_account_transfer_actor_check_169','customer_account_loan_payment_actor_check_170',
   'customer_account_autodebit_account_operable_171','customer_account_deposit_guard_163']){
   const def=(await admin.query(`SELECT string_agg(pg_get_functiondef(oid),'') AS d FROM pg_proc WHERE proname=$1`,[fn])).rows[0].d;
   assert.match(def??'',fn==='account_interest_authorized_174' ? /account_class_authorized_161/ : /account_operational_class_authorized_234/,fn);
  }
  assert.equal(await a.call(()=>withTenant(a.f.tenantId,c=>gates.accountReturnAllowed(c,a.f.tenantId,account.id,'DEPOSIT_TAKING'))),true);
  await a.call(()=>createWithdrawal(a.req({amount:'100.00',holderClientId:a.seed.clientId,deliveredLines:[{denominationId:note,quantity:1}],idempotencyKey:randomUUID()},{accountId:account.id})));
  assert.equal((await ledger()).balance,'200.00','la devolución autorizada se ejecuta con sus controles');
  assert.equal((await ownerQ(a.f.tenantId,"SELECT count(*)::int AS n FROM customer_accounts WHERE tenant_id=$1 AND id=$2 AND status='ACTIVE'",[a.f.tenantId,account.id])).rows[0].n,1);
 });

 await t.test('8 (reactivación) y renovación: otra decisión de plataforma, nunca la propia empresa',async()=>{
  await decide(a.f.tenantId,'GRANTED',{declaration:declaration.id,sequence:2});
  assert.equal(await authorized(a),true);
  // Una declaración nueva del propietario (renovación) vuelve a exigir revisión.
  await declare(a,{reason:'Renovación sintética de la declaración'});
  assert.equal(await authorized(a),false);assert.equal((await stateOf(a)).eligibility?.state,'RENEWAL_REVIEW');
  await grantPlatformEligibility(a.f.tenantId,ownerUrl);assert.equal(await authorized(a),true);
 });

 await t.test('revocación: conserva historia; solo una base jurídica posterior puede revisarse otra vez',async()=>{
  const before=await ledger();const current=(await stateOf(a)).current!;
  const sequence=await lastSequence(a.f.tenantId);
  await decide(a.f.tenantId,'REVOKED',{sequence});
  assert.equal((await stateOf(a)).state,'PLATFORM_REVOKED');assert.equal(await authorized(a),false);assert.deepEqual(await ledger(),before);
  await assert.rejects(decide(a.f.tenantId,'GRANTED',{declaration:current.id,sequence:sequence+1}),/ACCOUNT_ELIGIBILITY_NEW_BASIS_REQUIRED/);
  await assert.rejects(decide(a.f.tenantId,'REVOKED',{sequence:sequence+1}),/ACCOUNT_ELIGIBILITY_TRANSITION_INVALID/);
  const renewed=await declare(a,{reason:'Nueva base jurídica tras revocación'}) as {id:string};
  await decide(a.f.tenantId,'GRANTED',{declaration:renewed.id,sequence:sequence+1});assert.equal(await authorized(a),true);
  const history=(await ownerQ(a.f.tenantId,"SELECT action FROM account_platform_eligibility_decisions WHERE tenant_id=$1 ORDER BY sequence",[a.f.tenantId])).rows.map(r=>r.action);
  assert.deepEqual(history,['GRANTED','SUSPENDED','GRANTED','GRANTED','REVOKED','GRANTED']);
 });

 await t.test('vencimiento de la elegibilidad documental sin borrar la decisión',async()=>{
  const expiry=await fixture('Expiry independent legal chronology');
  await admin.query("UPDATE organizations SET timezone='Etc/GMT+12' WHERE id=$1",[expiry.f.tenantId]);
  await declare(expiry);
  const sequence=await lastSequence(expiry.f.tenantId);
  // Dos zonas IANA reales (UTC-12 y UTC+14): el día civil siempre avanza, sin reloj simulado.
  await admin.query("UPDATE organizations SET timezone='Etc/GMT+12' WHERE id=$1",[expiry.f.tenantId]);
  const today=(await admin.query("SELECT (now() AT TIME ZONE timezone)::date::text AS d FROM organizations WHERE id=$1",[expiry.f.tenantId])).rows[0].d;
  const current=(await stateOf(expiry)).current!;
  await decide(expiry.f.tenantId,'GRANTED',{declaration:current.id,sequence,validUntil:today});
  assert.equal(await authorized(expiry),true);
  await admin.query("UPDATE organizations SET timezone='Etc/GMT-14' WHERE id=$1",[expiry.f.tenantId]);
  try{
   const day=(await admin.query("SELECT (now() AT TIME ZONE timezone)::date::text AS d FROM organizations WHERE id=$1",[expiry.f.tenantId])).rows[0].d;
   assert.ok(day>today);assert.equal(await authorized(expiry),false);assert.equal((await stateOf(expiry)).state,'PLATFORM_EXPIRED');
  }finally{await admin.query("UPDATE organizations SET timezone='America/Santo_Domingo' WHERE id=$1",[expiry.f.tenantId]);}
 });

 await t.test('inmutabilidad: ni siquiera el dueño reescribe o borra decisiones, ni reabre la transición histórica',async()=>{
  await admin.query("SELECT set_config('app.tenant_id',$1,false)",[a.f.tenantId]);
  await assert.rejects(admin.query("UPDATE account_platform_eligibility_decisions SET action='GRANTED' WHERE tenant_id=$1",[a.f.tenantId]),/ACCOUNT_ELIGIBILITY_DECISION_IMMUTABLE/);
  await assert.rejects(admin.query('DELETE FROM account_platform_eligibility_decisions WHERE tenant_id=$1',[a.f.tenantId]),/ACCOUNT_ELIGIBILITY_DECISION_IMMUTABLE/);
  await assert.rejects(admin.query('TRUNCATE account_platform_eligibility_decisions'),/ACCOUNT_ELIGIBILITY_DECISION_IMMUTABLE/);
  const legacySequence=await lastSequence(b.f.tenantId)+1;
  await assert.rejects(ownerQ(b.f.tenantId,`INSERT INTO account_platform_eligibility_decisions(tenant_id,regulatory_class,sequence,action,declaration_id,reason)
   VALUES($1,'DEPOSIT_TAKING',$2,'LEGACY_TRANSITION',$3,'Transición posterior a 180 rechazada')`,[b.f.tenantId,legacySequence,(await stateOf(b)).current!.id]),/ACCOUNT_ELIGIBILITY_LEGACY_CLOSED/);
  await admin.query("SELECT set_config('app.tenant_id','',false)");
  // RLS: el runtime no ve las decisiones de otra empresa.
  assert.equal((await asRuntime(b.f.tenantId,'SELECT count(*)::int AS n FROM account_platform_eligibility_decisions WHERE tenant_id=$1',[a.f.tenantId])).rows[0].n,0);
 });

 await t.test('6: una firma importada por la API interna o la herramienta regulatoria no concede elegibilidad',async()=>{
  const status=await b.call(()=>withTenant(b.f.tenantId,c=>gates.classAuthorizationStatus(c,b.f.tenantId,'DEPOSIT_TAKING')));
  assert.equal(status.authorized,false);assert.equal(status.platformEligibility?.state,'PENDING_REVIEW');
  const sources=(await import('node:fs')).readFileSync(new URL('../src/modules/internal-platform/internal-platform.service.ts',import.meta.url),'utf8');
  assert.doesNotMatch(sources,/account_platform_eligibility_decisions|platform_admin_savings_eligibility_decision_180/);
 });
});
