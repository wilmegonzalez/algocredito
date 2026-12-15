import assert from 'node:assert/strict';
import {grantPlatformEligibility} from './helpers/platform-eligibility.js';
import test from 'node:test';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {Request} from 'express';
/**
 * 176: separación entre la identidad que paga la suscripción y la institución que ofrece las
 * cuentas. El propietario registra la institución que representa con su documento de
 * representación; solo una persona de la plataforma, ajena a la empresa, la aprueba. La
 * habilitación usa la institución efectiva y, mientras los comprobantes y estados de cuenta se
 * emitan a nombre de la empresa, no se habilita ahorro con una institución representada.
 */
const enabled=process.env.RUN_POSTGRES_TESTS==='1';
const files=enabled?mkdtempSync(join(tmpdir(),'account-institution-files-')):join(tmpdir(),'account-institution-files-unused');
process.env.FILE_STORAGE_ROOT=files;
process.env.SUBSCRIPTION_BILLING_AUTHORITY='LOCAL';process.env.DEV_SUBSCRIPTION_SIMULATOR='true';
const ownerUrl=process.env.APP_TEST_DATABASE_URL??process.env.DATABASE_URL;
if(enabled){assert.ok(process.env.ACCOUNTS_RUNTIME_DATABASE_URL,'Restricted runtime required');process.env.DATABASE_URL=process.env.ACCOUNTS_RUNTIME_DATABASE_URL;}

/** RNC sintético con dígito verificador válido, distinto en cada llamada. */
function syntheticRnc(seed:number){
 const weights=[7,9,8,6,5,4,3,2];
 for(let n=seed;;n++){
  const base=String(40000000+(n%9000000)).padStart(8,'0');
  const r=[...base].reduce((sum,d,i)=>sum+Number(d)*weights[i]!,0)%11;
  const check=r===0?2:r===1?1:11-r;
  if(check<10)return base+check;
 }
}

test('PostgreSQL176: institución operadora representada, revisión independiente y habilitación',{skip:!enabled},async t=>{
 assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE,'1');
 const {default:pg}=await import('pg');const admin=new pg.Client({connectionString:ownerUrl});await admin.connect();
 const {pool,withTenant}=await import('../src/core/database/database.js');
 const {seedCashTenant,fakeRequest,withBranch}=await import('./helpers/cash-fixture.js');
 const {seedAccountsUi}=await import('./fixtures/accounts-e2e-seed.js');
 const {purgeTenant}=await import('./helpers/purge-tenant.js');
 const {default:bcrypt}=await import('bcryptjs');
 const service=await import('../src/modules/accounts/account-enablement.service.js');
 const {readStoredFile}=await import('../src/shared/secure-file-storage.js');
 const gates=await import('../src/modules/accounts/account-gates.js');
 const {ENABLEMENT_TERMS_VERSION,INSTITUTION_LINK_TERMS_VERSION}=await import('../src/modules/accounts/account-enablement.rules.js');
 const fixtures:Array<Awaited<ReturnType<typeof seedCashTenant>>>=[];const extraActors:string[]=[];
 const password='Synthetic-owner-only-176-00001';
 t.after(async()=>{try{for(const f of fixtures)await purgeTenant(admin,f.tenantId);await admin.query('DELETE FROM users WHERE id=ANY($1::uuid[])',[[...fixtures.flatMap(f=>[f.ownerId,f.officerId,f.cashierId]),...extraActors]]);}finally{await pool.end();await admin.end();rmSync(files,{recursive:true,force:true});}});
 async function fixture(label:string){const f=await seedCashTenant(admin,{label});fixtures.push(f);await admin.query(`UPDATE organizations SET legal_name=$2 WHERE id=$1`,[f.tenantId,label]);await admin.query(`INSERT INTO subscriptions(tenant_id,plan_id,status,billing_authority) SELECT $1,id,'ACTIVE','LOCAL_LEGACY' FROM plans WHERE code='ENTERPRISE'`,[f.tenantId]);
  await admin.query('UPDATE tenant_policy_versions SET is_current=false WHERE tenant_id=$1',[f.tenantId]);
  const seed=await withTenant(f.tenantId,c=>seedAccountsUi(c as never,f.tenantId,f.ownerId,{prepareCash:false}));
  await admin.query('UPDATE organizations SET current_policy_version_id=(SELECT id FROM tenant_policy_versions WHERE tenant_id=$1 AND is_current) WHERE id=$1',[f.tenantId]);
  await admin.query('UPDATE users SET password_hash=$2 WHERE id=$1',[f.ownerId,await bcrypt.hash(password,4)]);
  const approver=(await admin.query('SELECT id FROM users WHERE username=$1',[seed.approver.username])).rows[0].id;
  extraActors.push(approver);return {f,approver,seed};}
 const {f,approver,seed}=await fixture('Persona suscriptora 176');const other=await fixture('Empresa directa 176');
 // Suscriptor persona física: no puede operar directamente.
 await admin.query(`UPDATE organizations SET entity_type='PERSON',tax_id_type='CEDULA',tax_id='00113918205' WHERE id=$1`,[f.tenantId]);
 const institutionRnc=syntheticRnc(1176);
 // El dueño también está sujeto a FORCE RLS: cada lectura directa fija la empresa.
 const adminQ=async(tenantId:string,sql:string,params:unknown[]=[])=>{await admin.query("SELECT set_config('app.tenant_id',$1,false),set_config('app.branch_all','true',false)",[tenantId]);return admin.query(sql,params);};
 function req(target:typeof f,body:unknown={},params:Record<string,string>={},actor=target.ownerId,headers:Record<string,string>={}){const r=fakeRequest(target,actor,{role:'OWNER',permissions:['*'],body,params}) as unknown as Request;r.get=((key:string)=>headers[key]) as Request['get'];return r;}
 const call=<T>(target:typeof f,job:()=>Promise<T>)=>withBranch(target,job);
 const serve=async(target:typeof f,handler:import('express').RequestHandler,request:Request)=>{
  let status=200;let body:unknown;
  const response={status(code:number){status=code;return response;},json(value:unknown){body=value;return response;}};
  await call(target,async()=>{await handler(request,response as never,(error?:unknown)=>{if(error)throw error;});});
  return {status,body:body as {id:string}};
 };
 const overview=(target=f)=>call(target,()=>service.enablementOverview(req(target)));
 const upload=(target:typeof f,kind:string)=>call(target,()=>service.uploadEnablementDocument(req(target,Buffer.from('%PDF-1.4\n%%EOF'),{},target.ownerId,{'X-Document-Kind':kind,'X-Document-Reference':`Synthetic ${kind}`,'X-Upload-Key':randomUUID(),'X-File-Name':'doc.pdf','Content-Type':'application/pdf'})));
 const linkBody=(documentIds:string[],extra:Record<string,unknown>={})=>({legalName:'Cooperativa Sintética 176',taxId:institutionRnc,representativeRole:'Presidente del consejo',documentIds,ownerConfirmed:true,termsVersion:INSTITUTION_LINK_TERMS_VERSION,idempotencyKey:randomUUID(),password,...extra});
 // Auditoría 2026-10-31: la decisión de plataforma ya no existe en la API interna del proceso
 // público. Se reproduce el camino de AlgoCrédito Admin: el custodio comprueba la integridad del
 // respaldo y el puente invoca el contrato definer179 con la identidad y roles administrativos.
 const decide=async(tenantId:string,linkId:string,decision:'APPROVE'|'REJECT'|'REVOKE',expectedVersion:number,actorId:string=randomUUID())=>{
  await admin.query('BEGIN');
  try{
   await admin.query("SELECT set_config('app.tenant_id',$1,true),set_config('app.admin_actor_id',$2,true),set_config('app.admin_actor_roles','[\"SECURITY_ADMIN\"]',true)",[tenantId,actorId]);
   if(decision==='APPROVE'){
    const documents=(await admin.query(`SELECT d.sha256,f.storage_key FROM account_institution_links l
      JOIN account_enablement_documents d ON d.tenant_id=l.tenant_id AND d.id=ANY(l.document_ids)
      JOIN stored_files f ON f.tenant_id=d.tenant_id AND f.id=d.file_id AND f.sha256=d.sha256
      WHERE l.tenant_id=$1 AND l.id=$2`,[tenantId,linkId])).rows;
    for(const file of documents){
     const bytes=await readStoredFile(file.storage_key).catch(()=>Buffer.alloc(0));
     if(createHash('sha256').update(bytes).digest('hex')!==file.sha256)throw Object.assign(new Error('DOCUMENT_INTEGRITY_FAILED'),{code:'DOCUMENT_INTEGRITY_FAILED'});
    }
   }
   await admin.query('SELECT platform_admin_institution_decision_179($1,$2,$3,$4,$5,$6)',[tenantId,linkId,decision,expectedVersion,actorId,'Revisión sintética de representación']);
   await admin.query('COMMIT');return {status:200};
  }catch(error){
   await admin.query('ROLLBACK');const message=(error as Error).message;
   throw Object.assign(new Error(message),{code:message});
  }
 };
 const classAuthorized=(target=f)=>call(target,()=>withTenant(target.tenantId,c=>gates.classAuthorized(c,target.tenantId,'DEPOSIT_TAKING')));
 const legalClassAuthorized=(target=f)=>call(target,()=>withTenant(target.tenantId,c=>gates.legalClassAuthorized(c,target.tenantId,'DEPOSIT_TAKING')));
 const declaration=(v:Awaited<ReturnType<typeof overview>>,documentIds:string[],extra:Record<string,unknown>={})=>({identityFingerprint:v.identityFingerprint,action:'ENABLED',expectedVersion:v.types.find(x=>x.code==='SAVINGS_DEMAND')!.version,institutionKind:'COOPERATIVE',country:'DO',legalReference:'Resolución sintética 176',authority:'Autoridad sintética',fiscalMode:'NON_REMUNERATED',validFrom:v.institution.today,validUntil:null,documentIds,termsVersion:ENABLEMENT_TERMS_VERSION,accepted:true,identityConfirmed:true,reason:'Declaración sintética 176',idempotencyKey:randomUUID(),password,...extra});

 let legalDoc:string,representationDoc:string,firstLink:{id:string;version:number};
 await t.test('persona suscriptora sin institución: no hay operadora y habilitar se bloquea',async()=>{
  const v=await overview();
  assert.equal(v.institution.operator,null);assert.equal(v.institution.identityStatus,'SUBSCRIBER_IS_PERSON');
  assert.equal(v.institution.billing.taxId,'00113918205');assert.equal(v.institutionLinks.canRequest,true);
  legalDoc=(await upload(f,'LEGAL_BASIS')).id;
  await assert.rejects(call(f,()=>service.saveEnablement(req(f,declaration(v,[legalDoc]),{productType:'SAVINGS_DEMAND'}))),{code:'ACCOUNT_INSTITUTION_IDENTITY_REQUIRED'});
  assert.equal(await legalClassAuthorized(),false);
 });
 await t.test('vinculación exige RNC válido, documento de representación y propietario',async()=>{
  await assert.rejects(call(f,()=>service.requestInstitutionLink(req(f,linkBody([legalDoc],{taxId:'123456789'})))));
  await assert.rejects(call(f,()=>service.requestInstitutionLink(req(f,linkBody([legalDoc])))),{message:/ACCOUNT_INSTITUTION_REPRESENTATION_EVIDENCE_REQUIRED/});
  representationDoc=(await upload(f,'REPRESENTATION')).id;
  await assert.rejects(call(f,()=>service.requestInstitutionLink(req(f,linkBody([representationDoc]),{},f.cashierId))),{code:'ACCOUNT_DECLARATION_OWNER_REQUIRED'});
  await assert.rejects(call(f,()=>service.requestInstitutionLink(req(f,linkBody([representationDoc],{ownerConfirmed:false})))));
  await assert.rejects(call(f,()=>service.requestInstitutionLink(req(f,linkBody([representationDoc],{password:'incorrecta-176'})))));
  assert.equal((await adminQ(f.tenantId,'SELECT count(*)::int AS n FROM account_institution_links WHERE tenant_id=$1',[f.tenantId])).rows[0].n,0);
 });
 await t.test('solicitud idempotente queda en revisión y no habilita nada',async()=>{
  const body=linkBody([representationDoc,legalDoc]);
  firstLink=await call(f,()=>service.requestInstitutionLink(req(f,body)));
  assert.equal((await call(f,()=>service.requestInstitutionLink(req(f,body)))).id,firstLink.id);
  await assert.rejects(call(f,()=>service.requestInstitutionLink(req(f,{...body,representativeRole:'Otro cargo'}))),{code:'IDEMPOTENCY_CONFLICT'});
  await assert.rejects(call(f,()=>service.requestInstitutionLink(req(f,linkBody([representationDoc])))),{code:'ACCOUNT_INSTITUTION_LINK_EXISTS'});
  const v=await overview();
  assert.equal(v.institutionLinks.current?.status,'PENDING_REVIEW');assert.equal(v.institution.operator,null);
  assert.equal(v.institution.identityStatus,'INSTITUTION_LINK_PENDING');assert.equal(await legalClassAuthorized(),false);
  const {readOnboarding}=await import('../src/modules/onboarding/onboarding.repository.js');assert.equal((await call(f,()=>withTenant(f.tenantId,c=>readOnboarding(c,f.tenantId)))).operatorSetupReady,false);
 });
 await t.test('el RNC tecleado no basta: un miembro de la empresa no puede aprobar ni vía SQL',async()=>{
  for(const actor of [f.ownerId,approver])await assert.rejects(decide(f.tenantId,firstLink.id,'APPROVE',1,actor),{code:'ACCOUNT_INSTITUTION_SELF_REVIEW'});
  // El runtime público ni siquiera tiene privilegio sobre las columnas de revisión de plataforma ni de identidad.
  await assert.rejects(withTenant(f.tenantId,c=>c.query(`UPDATE account_institution_links SET status='APPROVED',reviewed_by_platform=$2,review_reason='self',version=version+1 WHERE id=$1`,[firstLink.id,randomUUID()])),{message:/permission denied for table account_institution_links/});
  await assert.rejects(withTenant(f.tenantId,c=>c.query(`UPDATE account_institution_links SET tax_id=$2,version=version+1 WHERE id=$1`,[firstLink.id,syntheticRnc(2176)])),{message:/permission denied for table account_institution_links/});
  // Y la guarda de la base sigue rechazando a un miembro aunque escriba con más privilegios.
  await assert.rejects(adminQ(f.tenantId,`UPDATE account_institution_links SET status='APPROVED',reviewed_by_platform=$2,review_reason='self',version=version+1 WHERE id=$1`,[firstLink.id,f.ownerId]),{message:/ACCOUNT_INSTITUTION_SELF_REVIEW/});
  await assert.rejects(adminQ(f.tenantId,`UPDATE account_institution_links SET tax_id=$2,version=version+1 WHERE id=$1`,[firstLink.id,syntheticRnc(2176)]),{message:/ACCOUNT_INSTITUTION_LINK_IMMUTABLE/});
  await assert.rejects(withTenant(f.tenantId,c=>c.query('DELETE FROM account_institution_links WHERE id=$1',[firstLink.id])));
  await assert.rejects(decide(f.tenantId,firstLink.id,'APPROVE',7),{code:'ACCOUNT_INSTITUTION_LINK_STALE'});
 });
 await t.test('otra empresa no ve ni decide la vinculación',async()=>{
  assert.equal((await overview(other.f)).institutionLinks.current,null);
  await assert.rejects(decide(other.f.tenantId,firstLink.id,'APPROVE',1),{code:'ACCOUNT_INSTITUTION_LINK_NOT_FOUND'});
  assert.equal((await withTenant(other.f.tenantId,c=>c.query('SELECT count(*)::int AS n FROM account_institution_links'))).rows[0].n,0);
 });
 await t.test('rechazo conserva historia y permite una solicitud nueva',async()=>{
  await decide(f.tenantId,firstLink.id,'REJECT',1);
  const v=await overview();assert.equal(v.institutionLinks.current,null);assert.equal(v.institutionLinks.history[0].status,'REJECTED');
  assert.equal(v.institutionLinks.canRequest,true);
 });
 let link:{id:string;version:number};
 await t.test('177: no se aprueba representación vencida ni evidencia alterada',async()=>{
  const expired=await call(f,()=>service.requestInstitutionLink(req(f,linkBody([representationDoc],{representationValidUntil:'2000-01-01'}))));
  await assert.rejects(decide(f.tenantId,expired.id,'APPROVE',1),{code:'FINANCIAL_OPERATOR_REPRESENTATION_EXPIRED'});
  await call(f,()=>service.endInstitutionLink(req(f,{reason:'Se requiere poder vigente',expectedVersion:1,password},{linkId:expired.id}),'WITHDRAWN'));
  const doc=await upload(f,'REPRESENTATION');const key=(await adminQ(f.tenantId,'SELECT f.storage_key FROM account_enablement_documents d JOIN stored_files f ON f.tenant_id=d.tenant_id AND f.id=d.file_id WHERE d.id=$1',[doc.id])).rows[0].storage_key;
  const path=join(files,key),bytes=readFileSync(path);
  const pending=await call(f,()=>service.requestInstitutionLink(req(f,linkBody([doc.id]))));
  try{writeFileSync(path,Buffer.concat([bytes,Buffer.from('modified')]));await assert.rejects(decide(f.tenantId,pending.id,'APPROVE',1),{code:'DOCUMENT_INTEGRITY_FAILED'});}
  finally{writeFileSync(path,bytes);}
  assert.equal((await overview()).institution.financialOperator.current,null);
  await call(f,()=>service.endInstitutionLink(req(f,{reason:'Sustituir evidencia alterada',expectedVersion:1,password},{linkId:pending.id}),'WITHDRAWN'));
 });
 await t.test('retiro por el propietario y aprobación por la plataforma',async()=>{
  const withdrawn=await call(f,()=>service.requestInstitutionLink(req(f,linkBody([representationDoc]))));
  await call(f,()=>service.endInstitutionLink(req(f,{reason:'Datos incorrectos',expectedVersion:1,password},{linkId:withdrawn.id}),'WITHDRAWN'));
  link=await call(f,()=>service.requestInstitutionLink(req(f,linkBody([representationDoc]))));
  const result=await decide(f.tenantId,link.id,'APPROVE',1);assert.equal(result.status,200);
  const v=await overview();
  assert.equal(v.institution.operator?.source,'REPRESENTED');assert.equal(v.institution.operator?.taxId,institutionRnc);
  assert.equal(v.institution.billing.taxId,'00113918205','la identidad de facturación no cambia');
  assert.equal(v.institution.identityStatus,'VALID');
  assert.deepEqual((await adminQ(f.tenantId,'SELECT status FROM account_institution_link_events WHERE link_id=$1 ORDER BY version',[link.id])).rows.map(r=>r.status),['PENDING_REVIEW','APPROVED']);
  assert.equal(await classAuthorized(),false,'aprobar la vinculación no habilita ningún tipo de cuenta');
  const {readOnboarding}=await import('../src/modules/onboarding/onboarding.repository.js');assert.equal((await call(f,()=>withTenant(f.tenantId,c=>readOnboarding(c,f.tenantId)))).operatorSetupReady,true,'la operadora lista no exige habilitar ahorro para usar préstamos');
  const org=(await adminQ(f.tenantId,'SELECT legal_name,tax_id,entity_type FROM organizations WHERE id=$1',[f.tenantId])).rows[0];
  assert.deepEqual(org,{legal_name:'Persona suscriptora 176',tax_id:'00113918205',entity_type:'PERSON'});
 });
 await t.test('177: habilitar exige perfil fiscal del operador; el borrador se conserva',async()=>{
  const v=await overview();
  await assert.rejects(call(f,()=>service.saveEnablement(req(f,declaration(v,[legalDoc]),{productType:'SAVINGS_DEMAND'}))),{code:'ACCOUNT_OPERATOR_FISCAL_PROFILE_REQUIRED'});
  assert.equal(await classAuthorized(),false);
  const draft=await call(f,()=>service.saveEnablement(req(f,declaration(v,[legalDoc],{action:'DRAFT',accepted:false,identityConfirmed:false}),{productType:'SAVINGS_DEMAND'})));
  const row=(await adminQ(f.tenantId,'SELECT institution_source,institution_link_id,tax_id,legal_name FROM account_type_declarations WHERE id=$1',[draft.id])).rows[0];
  assert.deepEqual(row,{institution_source:'REPRESENTED',institution_link_id:link.id,tax_id:institutionRnc,legal_name:'Cooperativa Sintética 176'});
 });
 await t.test('la base acepta la declaración de la institución vinculada y la revocación la invalida',async()=>{
  //177: fiscalidad y habilitación real antes de probar Caja/Mayor. No se omiten guardas.
  const fiscal=await import('../src/modules/fiscal/fiscal.service.js');
  const today=(await overview()).institution.today;
  const profile=await call(f,()=>fiscal.publishTaxProfile(req(f,{effectiveFrom:today,economicActivity:'Intermediación sintética',sector:'FINANCIAL_NON_BANK',taxRegime:'ORDINARY',fiscalIssuerMode:'NONE',itbisRegistered:false,fiscalYearEndMonth:12,changeReason:'Perfil de la operadora revisada'})));
  assert.equal(profile.taxpayerId,institutionRnc);assert.equal(profile.taxpayerKind,'COMPANY');
  const beforeEnable=await overview();
  const enabled=await call(f,()=>service.saveEnablement(req(f,declaration(beforeEnable,[legalDoc]),{productType:'SAVINGS_DEMAND'})));
  assert.equal(enabled.action,'ENABLED');
  assert.equal((await overview()).institution.financialOperator.current?.accountsReady,true);
  // Conservar además la comprobación SQL independiente de la declaración versionada.
  const v=await overview();const version=v.types.find(x=>x.code==='SAVINGS_DEMAND')!.version;
  await withTenant(f.tenantId,c=>c.query(`INSERT INTO account_type_declarations(tenant_id,product_type,version,action,institution_kind,country,legal_name,tax_id,legal_reference,authority,fiscal_mode,valid_from,valid_until,document_ids,terms_version,accepted,identity_confirmed,reason,actor_id,idempotency_key,fingerprint)
   SELECT $1,'SAVINGS_DEMAND',$2,'ENABLED','COOPERATIVE','DO',e.legal_name,e.tax_id,'Resolución sintética','Autoridad sintética','NON_REMUNERATED',$3::date,NULL,$4::uuid[],$5,true,true,'Guarda SQL',$6,$7,$8 FROM account_effective_institution_176($1) e`,
   [f.tenantId,version+1,v.institution.today,[legalDoc],ENABLEMENT_TERMS_VERSION,f.ownerId,randomUUID(),randomUUID().replace(/-/g,'').repeat(2)]));
  assert.equal(await legalClassAuthorized(),false,'180: la declaración solicita; AlgoCrédito Admin decide');
  assert.equal((await overview()).types.find(x=>x.code==='SAVINGS_DEMAND')!.state,'PLATFORM_REVIEW_PENDING');
  await grantPlatformEligibility(f.tenantId,ownerUrl);
  assert.equal(await classAuthorized(),true);
  assert.equal((await overview()).types.find(x=>x.code==='SAVINGS_DEMAND')!.state,'DECLARED_ENABLED');
  const accounts=await import('../src/modules/accounts/accounts.service.js');
  const identity=await import('../src/modules/identity/identity.service.js');
  const deposits=await import('../src/modules/accounts/account-deposit.service.js');
  const transfers=await import('../src/modules/accounts/account-transfer.service.js');
  const loanPayments=await import('../src/modules/accounts/account-loan-payment.service.js');
  const withdrawals=await import('../src/modules/accounts/account-withdrawal.service.js');
  const statements=await import('../src/modules/accounts/account-statement.service.js');
  const ledger=await import('../src/modules/accounts/account-ledger.service.js');
  const {previewPayment}=await import('../src/modules/payments/payment-preview.service.js');
  const {seedCashForDeposits,seedAccountsUiLoan}=await import('./fixtures/accounts-e2e-seed.js');
  await call(f,()=>withTenant(f.tenantId,c=>seedCashForDeposits(c as never,f.tenantId,f.ownerId,f.branchId)));
  for(const actor of [f.ownerId,approver])await call(f,()=>identity.submitDeclaration(req(f,{statement:'NO_RELEVANT_RELATIONSHIPS'},{},actor)));
  await adminQ(f.tenantId,`INSERT INTO party_affiliations(tenant_id,client_id,affiliation_type,started_on,created_by) VALUES($1,$2,'MEMBER',$3::date,$4)`,[f.tenantId,seed.clientId,today,f.ownerId]);
  const product=await call(f,()=>accounts.createProduct(req(f,{code:'REP177',productType:'SAVINGS_DEMAND',version:{name:'Ahorro operadora177',changeReason:'Producto representado',requiresIdentityDocument:false,transfersEnabled:true,loanPaymentsEnabled:true}}))) as {id:string};
  const openAccount=async()=>{
   const pending=await call(f,()=>accounts.requestAccount(req(f,{productId:product.id,clientId:seed.clientId,idempotencyKey:randomUUID()}))) as unknown as {body:{id:string;version:number}};
   return await call(f,()=>accounts.approveAccount(req(f,{version:pending.body.version,reason:'Aprobación independiente'},{accountId:pending.body.id},approver))) as {id:string};
  };
  const source=await openAccount(),destination=await openAccount();
  const noteId=(await adminQ(f.tenantId,"SELECT id FROM currency_denominations WHERE currency='DOP' AND face_value=100")).rows[0].id;
  const depositBody={depositorClientId:seed.clientId,amount:'600.00',idempotencyKey:randomUUID(),receivedLines:[{denominationId:noteId,quantity:6}]};
  const deposited=await call(f,()=>deposits.createDeposit(req(f,depositBody,{accountId:source.id}))) as {id:string};
  const replay=await call(f,()=>deposits.createDeposit(req(f,depositBody,{accountId:source.id}))) as {id:string};assert.equal(replay.id,deposited.id);
  await call(f,()=>transfers.createTransfer(req(f,{holderClientId:seed.clientId,destinationAccountId:destination.id,amount:'100.00',concept:'Transferencia del mismo operador',idempotencyKey:randomUUID()},{accountId:source.id})));
  const contracts=await import('../src/modules/contracts/contracts.service.js');
  await serve(f,contracts.postContractTemplate,req(f,{name:'Contrato operadora177',templateBody:'La institución {{companyName}} presta a {{clientName}} en el préstamo {{loanNumber}}.',reason:'Plantilla de verificación jurídica'}));
  const documentLoan=await seedAccountsUiLoan(f.tenantId,f.ownerId,seed.clientId,'NEXT_MONTH',{disburse:false});
  const contract=await serve(f,contracts.postLoanContract,req(f,{}, {loanId:documentLoan.loanId}));assert.equal(contract.status,201);
  const historicalContract=(await adminQ(f.tenantId,'SELECT terms_snapshot,pdf_sha256 FROM loan_contracts WHERE id=$1',[contract.body.id])).rows[0];
  assert.equal(historicalContract.terms_snapshot.company.taxId,institutionRnc);assert.equal(historicalContract.terms_snapshot.company.legalName,'Cooperativa Sintética 176');
  const loan=await seedAccountsUiLoan(f.tenantId,f.ownerId,seed.clientId);
  const loanSnapshot=(await adminQ(f.tenantId,'SELECT operator_identity_snapshot FROM loans WHERE id=$1',[loan.loanId])).rows[0].operator_identity_snapshot;
  assert.equal(loanSnapshot.taxId,institutionRnc);
  const preview=await call(f,()=>previewPayment(req(f,{loanId:loan.loanId,amount:100,paymentType:'INSTALLMENT'}))) as {intentToken:string};
  await call(f,()=>loanPayments.createLoanPayment(req(f,{loanId:loan.loanId,amount:'100.00',paymentType:'INSTALLMENT',expectedIntent:preview.intentToken,idempotencyKey:randomUUID(),authorization:{identityVerified:true,method:'IN_PERSON_CONFIRMATION',reference:'Presencia titular177'}},{accountId:source.id})));
  await call(f,()=>withdrawals.createWithdrawal(req(f,{holderClientId:seed.clientId,amount:'100.00',deliveredLines:[{denominationId:noteId,quantity:1}],idempotencyKey:randomUUID()},{accountId:source.id})));
  await call(f,()=>statements.issueStatement(req(f,{from:today,to:today,idempotencyKey:randomUUID()},{accountId:source.id})));
  const historic=(await adminQ(f.tenantId,`SELECT snapshot,snapshot_sha256 FROM customer_account_vouchers WHERE tenant_id=$1 UNION ALL SELECT snapshot,snapshot_sha256 FROM customer_account_statements WHERE tenant_id=$1 UNION ALL SELECT snapshot,snapshot_sha256 FROM customer_account_withdrawal_vouchers WHERE tenant_id=$1 UNION ALL SELECT snapshot,snapshot_sha256 FROM customer_account_transfer_vouchers WHERE tenant_id=$1 UNION ALL SELECT snapshot,snapshot_sha256 FROM customer_account_loan_payment_vouchers WHERE tenant_id=$1`,[f.tenantId])).rows;
  assert.ok(historic.length>=5);for(const doc of historic)assert.equal(doc.snapshot.company.taxId,institutionRnc);
  assert.equal((await call(f,()=>ledger.ledgerReconciliation(req(f)))).status,'RECONCILED');
  await assert.rejects(call(f,()=>service.requestInstitutionLink(req(f,linkBody([representationDoc],{taxId:syntheticRnc(9977)})))),{code:'ACCOUNT_INSTITUTION_LINK_EXISTS'});
  const current=(await overview()).institutionLinks.current!;
  await call(f,()=>service.endInstitutionLink(req(f,{reason:'Fin de la representación',expectedVersion:current.version,password},{linkId:link.id}),'REVOKED'));
  assert.equal(await classAuthorized(),false,'revocar la vinculación detiene nuevas operaciones');
  const after=await overview();
  assert.equal(after.institution.operator,null);assert.equal(after.types.find(x=>x.code==='SAVINGS_DEMAND')!.state,'REPRESENTATION_REQUIRED');
  assert.equal(after.institution.financialOperator.current?.taxId,institutionRnc);
  assert.equal(after.institution.financialOperator.current?.active,false,'no regresa a la persona suscriptora');
  const historicalAfter=(await adminQ(f.tenantId,`SELECT snapshot,snapshot_sha256 FROM customer_account_vouchers WHERE tenant_id=$1 UNION ALL SELECT snapshot,snapshot_sha256 FROM customer_account_statements WHERE tenant_id=$1 UNION ALL SELECT snapshot,snapshot_sha256 FROM customer_account_withdrawal_vouchers WHERE tenant_id=$1 UNION ALL SELECT snapshot,snapshot_sha256 FROM customer_account_transfer_vouchers WHERE tenant_id=$1 UNION ALL SELECT snapshot,snapshot_sha256 FROM customer_account_loan_payment_vouchers WHERE tenant_id=$1`,[f.tenantId])).rows;
  assert.deepEqual(historicalAfter,historic);
  assert.deepEqual((await adminQ(f.tenantId,'SELECT terms_snapshot,pdf_sha256 FROM loan_contracts WHERE id=$1',[contract.body.id])).rows[0],historicalContract);
  await assert.rejects(call(f,()=>deposits.createDeposit(req(f,{...depositBody,idempotencyKey:randomUUID()},{accountId:source.id}))),{code:'ACCOUNT_AUTHORIZATION_REQUIRED'});
  await assert.rejects(seedAccountsUiLoan(f.tenantId,f.ownerId,seed.clientId),/FINANCIAL_OPERATOR_REPRESENTATION_REQUIRED/);
  await call(f,()=>withdrawals.createWithdrawal(req(f,{holderClientId:seed.clientId,amount:'100.00',deliveredLines:[{denominationId:noteId,quantity:1}],idempotencyKey:randomUUID()},{accountId:source.id})));
  assert.equal((await call(f,()=>ledger.ledgerReconciliation(req(f)))).status,'RECONCILED','devolución legítima y mayor coherentes');
  await assert.rejects(call(f,()=>service.requestInstitutionLink(req(f,linkBody([representationDoc],{taxId:syntheticRnc(9977)})))),/FINANCIAL_OPERATOR_SUBSTITUTION_FORBIDDEN/);
  // La suspensión sigue disponible a nombre de la institución de la declaración.
  const suspended=await call(f,()=>service.saveEnablement(req(f,declaration(after,[legalDoc],{action:'SUSPENDED',accepted:false,reason:'Representación terminada'}),{productType:'SAVINGS_DEMAND'})));
  const row=(await adminQ(f.tenantId,'SELECT action,institution_source,tax_id FROM account_type_declarations WHERE id=$1',[suspended.id])).rows[0];
  assert.deepEqual(row,{action:'SUSPENDED',institution_source:'REPRESENTED',tax_id:institutionRnc});
  await assert.rejects(decide(f.tenantId,link.id,'REVOKE',99),{code:'ACCOUNT_INSTITUTION_LINK_STALE'});
  const renewal=await call(f,()=>service.requestInstitutionLink(req(f,linkBody([representationDoc],{legalName:'Cooperativa Sintética nombre actualizado',representativeRole:'Apoderado del nuevo consejo'}))));
  await decide(f.tenantId,renewal.id,'APPROVE',1);
  const renewed=await overview();assert.equal(renewed.institution.financialOperator.current?.taxId,institutionRnc);
  assert.equal(renewed.institution.financialOperator.current?.version,2);assert.equal(renewed.institution.financialOperator.current?.active,true);
  assert.equal(renewed.institution.financialOperator.current?.accountsReady,false,'el perfil tributario necesita su propia nueva versión');
  assert.equal(await classAuthorized(),false,'la nueva representación no habilita ahorro automáticamente');
  const previousTerms=(await adminQ(f.tenantId,'SELECT terms_snapshot,pdf_sha256 FROM loan_contracts WHERE id=$1',[contract.body.id])).rows[0];assert.deepEqual(previousTerms,historicalContract);
  await call(f,()=>fiscal.publishTaxProfile(req(f,{effectiveFrom:today,economicActivity:'Intermediación sintética',sector:'FINANCIAL_NON_BANK',taxRegime:'ORDINARY',fiscalIssuerMode:'NONE',itbisRegistered:false,fiscalYearEndMonth:12,changeReason:'Actualización del nombre de la misma entidad'})));
  const renewedFiscal=await overview();await call(f,()=>service.saveEnablement(req(f,declaration(renewedFiscal,[legalDoc]),{productType:'SAVINGS_DEMAND'})));
  assert.equal(await legalClassAuthorized(),false,'180: la renovación necesita otra revisión de Admin');
  await grantPlatformEligibility(f.tenantId,ownerUrl);
  assert.equal(await classAuthorized(),true);
  const loanAfter=await seedAccountsUiLoan(f.tenantId,f.ownerId,seed.clientId,'NEXT_MONTH',{disburse:false});
  const newSnapshot=(await adminQ(f.tenantId,'SELECT operator_identity_snapshot FROM loans WHERE id=$1',[loanAfter.loanId])).rows[0].operator_identity_snapshot;
  assert.equal(newSnapshot.legalName,'Cooperativa Sintética nombre actualizado');assert.equal(newSnapshot.taxId,institutionRnc);

 });
 await t.test('empresa que opera directamente conserva su camino y no puede vincularse a sí misma',async()=>{
  const v=await overview(other.f);
  assert.equal(v.institution.operator?.source,'DIRECT');
  const ownRnc=(await adminQ(other.f.tenantId,'SELECT tax_id FROM organizations WHERE id=$1',[other.f.tenantId])).rows[0].tax_id;
  const doc=(await upload(other.f,'REPRESENTATION')).id;
  await assert.rejects(call(other.f,()=>service.requestInstitutionLink(req(other.f,{...linkBody([doc]),taxId:ownRnc}))),{message:/ACCOUNT_INSTITUTION_ALREADY_DIRECT/});
  const legal=(await upload(other.f,'LEGAL_BASIS')).id;
  const saved=await call(other.f,()=>service.saveEnablement(req(other.f,declaration(v,[legal],{institutionKind:'SUPERVISED_DEPOSIT'}),{productType:'SAVINGS_DEMAND'})));
  assert.equal((await adminQ(other.f.tenantId,'SELECT institution_source FROM account_type_declarations WHERE id=$1',[saved.id])).rows[0].institution_source,'DIRECT');
  assert.equal(await legalClassAuthorized(other.f),false);
  await grantPlatformEligibility(other.f.tenantId,ownerUrl);
  assert.equal(await classAuthorized(other.f),true);
 });
 await t.test('177: nombre directo documentado y versionado, sin cambiar suscripción ni acreedores anteriores',async()=>{
  const target=other.f;const before=await overview(target);const current=before.institution.financialOperator.current!;
  const {seedAccountsUiLoan}=await import('./fixtures/accounts-e2e-seed.js');
  const contracts=await import('../src/modules/contracts/contracts.service.js');
  await serve(target,contracts.postContractTemplate,req(target,{name:'Contrato directo177',templateBody:'La institución {{companyName}} presta a {{clientName}} en el préstamo {{loanNumber}}.',reason:'Plantilla jurídica de prueba'}));
  const loan=await seedAccountsUiLoan(target.tenantId,target.ownerId,other.seed.clientId,'NEXT_MONTH',{disburse:false});
  const contract=await serve(target,contracts.postLoanContract,req(target,{}, {loanId:loan.loanId}));assert.equal(contract.status,201);
  const oldDocument=(await adminQ(target.tenantId,'SELECT terms_snapshot,pdf_sha256 FROM loan_contracts WHERE id=$1',[contract.body.id])).rows[0];
  const doc=await upload(target,'LEGAL_BASIS');
  const body={legalName:'Empresa directa nuevo nombre177',expectedVersion:current.version,documentIds:[doc.id],reason:'Cambio de nombre de la misma persona jurídica',idempotencyKey:randomUUID(),password};
  const updated=await call(target,()=>service.updateOperatorName(req(target,body)));assert.equal(updated.version,current.version+1);
  const replay=await call(target,()=>service.updateOperatorName(req(target,body)));assert.equal(replay.replayed,true);
  await assert.rejects(call(target,()=>service.updateOperatorName(req(target,{...body,legalName:'Otra razón social'}))),{code:'IDEMPOTENCY_CONFLICT'});
  const restricted=fakeRequest(target,target.officerId,{role:'CUSTOM',permissions:['accounts.view']}) as unknown as Request;
  const limited=await call(target,()=>service.enablementOverview(restricted));assert.equal(limited.institution.financialOperator.history.length,0);assert.equal(limited.institution.financialOperator.current?.taxId,current.taxId);
  await assert.rejects(call(target,()=>service.updateOperatorName(req(target,{...body,idempotencyKey:randomUUID()}, {},target.officerId))),{code:'ACCOUNT_DECLARATION_OWNER_REQUIRED'});
  const after=await overview(target);assert.equal(after.institution.financialOperator.current?.taxId,current.taxId);assert.equal(after.institution.billing.legalName,before.institution.billing.legalName);
  assert.deepEqual((await adminQ(target.tenantId,'SELECT terms_snapshot,pdf_sha256 FROM loan_contracts WHERE id=$1',[contract.body.id])).rows[0],oldDocument);
  const original=(await adminQ(target.tenantId,'SELECT financial_loan_issuer_177($1,$2) AS issuer',[target.tenantId,loan.loanId])).rows[0].issuer;assert.equal(original.legalName,current.legalName);
  const newLoan=await seedAccountsUiLoan(target.tenantId,target.ownerId,other.seed.clientId,'NEXT_MONTH',{disburse:false});
  const newContract=await serve(target,contracts.postLoanContract,req(target,{}, {loanId:newLoan.loanId}));assert.equal(newContract.status,201);
  const newDocument=(await adminQ(target.tenantId,'SELECT terms_snapshot FROM loan_contracts WHERE id=$1',[newContract.body.id])).rows[0];assert.equal(newDocument.terms_snapshot.company.legalName,body.legalName);
  const evidence=await upload(target,'REPRESENTATION');
  await assert.rejects(call(target,()=>service.requestInstitutionLink(req(target,linkBody([evidence.id])))),/FINANCIAL_OPERATOR_SUBSTITUTION_FORBIDDEN/);
 });
 await t.test('177: cambio jurídico exige TOTP fresco cuando MFA está activo',async()=>{
  const target=other.f;const {encryptMfaSecret}=await import('../src/modules/mfa/mfa-crypto.service.js');const OTPAuth=await import('otpauth');
  const secret='JBSWY3DPEHPK3PXP',encrypted=encryptMfaSecret(secret);const legal=await upload(target,'LEGAL_BASIS');
  await adminQ(target.tenantId,`UPDATE memberships SET mfa_enabled=true,mfa_enabled_at=now(),mfa_secret_ciphertext=$3,mfa_secret_iv=$4,
   mfa_secret_auth_tag=$5,mfa_key_version=$6,mfa_last_totp_counter=NULL,mfa_failed_attempts=0 WHERE tenant_id=$1 AND user_id=$2`,
   [target.tenantId,target.ownerId,encrypted.ciphertext,encrypted.iv,encrypted.authTag,encrypted.keyVersion]);
  const version=(await overview(target)).institution.financialOperator.current!.version;
  const body={legalName:'Empresa directa con revisión MFA177',expectedVersion:version,documentIds:[legal.id],reason:'Cambio documentado protegido con MFA',idempotencyKey:randomUUID(),password};
  await assert.rejects(call(target,()=>service.updateOperatorName(req(target,body))),{code:'REAUTHENTICATION_FAILED'});
  assert.equal((await overview(target)).institution.financialOperator.current?.version,version);
  const totpCode=new OTPAuth.TOTP({secret:OTPAuth.Secret.fromBase32(secret),algorithm:'SHA1',digits:6,period:30}).generate();
  const saved=await call(target,()=>service.updateOperatorName(req(target,{...body,totpCode})));assert.equal(saved.version,version+1);
  await assert.rejects(call(target,()=>service.updateOperatorName(req(target,{...body,totpCode}))),{code:'REAUTHENTICATION_FAILED'});
  assert.equal((await overview(target)).institution.financialOperator.current?.version,version+1,'reutilizar el TOTP no crea otra revisión');
 });
 await t.test('runtime sin privilegios de borrado; historia de solo añadir; RLS forzada',async()=>{
  const rls=(await admin.query(`SELECT relname,relrowsecurity,relforcerowsecurity FROM pg_class WHERE relname IN ('account_institution_links','account_institution_link_events') ORDER BY relname`)).rows;
  assert.ok(rls.length===2&&rls.every(r=>r.relrowsecurity&&r.relforcerowsecurity));
  await assert.rejects(withTenant(f.tenantId,c=>c.query('UPDATE account_institution_link_events SET reason=$1',['x'])));
  await assert.rejects(withTenant(f.tenantId,c=>c.query('DELETE FROM account_institution_link_events')));
  const {rows}=await pool.query('SELECT count(*)::int AS n FROM account_institution_links');assert.equal(rows[0].n,0,'sin contexto de empresa no se ve ninguna vinculación');
 });
});
