import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {Request} from 'express';
import {grantPlatformEligibility} from './helpers/platform-eligibility.js';
const enabled=process.env.RUN_POSTGRES_TESTS==='1';
const files=enabled?mkdtempSync(join(tmpdir(),'account-enable-files-')):join(tmpdir(),'account-enable-files-unused');
process.env.FILE_STORAGE_ROOT=files;
process.env.SUBSCRIPTION_BILLING_AUTHORITY='LOCAL';process.env.DEV_SUBSCRIPTION_SIMULATOR='true';
const ownerUrl=process.env.APP_TEST_DATABASE_URL??process.env.DATABASE_URL;
if(enabled){assert.ok(process.env.ACCOUNTS_RUNTIME_DATABASE_URL,'Restricted runtime required');process.env.DATABASE_URL=process.env.ACCOUNTS_RUNTIME_DATABASE_URL;}
test('PostgreSQL174: owner declarations, immutable evidence, admission and existing-funds returns',{skip:!enabled},async t=>{
 assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE,'1');
 const {default:pg}=await import('pg');const admin=new pg.Client({connectionString:ownerUrl});await admin.connect();
 const signing=await import('./helpers/regulatory-signing.js');const signer=signing.testSigner('enablement-legacy-test');
 process.env.REGULATORY_TRUST_FILE=join(files,'trust.json');writeFileSync(process.env.REGULATORY_TRUST_FILE,JSON.stringify(signing.trustFor([{signer}])));
 const {pool,withTenant}=await import('../src/core/database/database.js');
 const {seedCashTenant,fakeRequest,withBranch}=await import('./helpers/cash-fixture.js');
 const {seedAccountsUi}=await import('./fixtures/accounts-e2e-seed.js');
 const {purgeTenant}=await import('./helpers/purge-tenant.js');
 const {default:bcrypt}=await import('bcryptjs');
 const service=await import('../src/modules/accounts/account-enablement.service.js');
 const accounts=await import('../src/modules/accounts/accounts.service.js');
 const identity=await import('../src/modules/identity/identity.service.js');
 const gates=await import('../src/modules/accounts/account-gates.js');
 const {ENABLEMENT_TERMS_VERSION}=await import('../src/modules/accounts/account-enablement.rules.js');
 const fixtures:Array<Awaited<ReturnType<typeof seedCashTenant>>>=[];const extraActors:string[]=[];
 const password='Synthetic-owner-only-3D-00001';
 t.after(async()=>{try{for(const f of fixtures)await purgeTenant(admin,f.tenantId);await admin.query('DELETE FROM users WHERE id=ANY($1::uuid[])',[[...fixtures.flatMap(f=>[f.ownerId,f.officerId,f.cashierId]),...extraActors]]);}finally{await pool.end();await admin.end();rmSync(files,{recursive:true,force:true});}});
 async function fixture(label:string){const f=await seedCashTenant(admin,{label});fixtures.push(f);await admin.query(`UPDATE organizations SET legal_name=$2 WHERE id=$1`,[f.tenantId,label]);await admin.query(`INSERT INTO subscriptions(tenant_id,plan_id,status,billing_authority) SELECT $1,id,'ACTIVE','LOCAL_LEGACY' FROM plans WHERE code='ENTERPRISE'`,[f.tenantId]);
  await admin.query('UPDATE tenant_policy_versions SET is_current=false WHERE tenant_id=$1',[f.tenantId]);
  const seed=await withTenant(f.tenantId,c=>seedAccountsUi(c as never,f.tenantId,f.ownerId));
  await admin.query('UPDATE organizations SET current_policy_version_id=(SELECT id FROM tenant_policy_versions WHERE tenant_id=$1 AND is_current) WHERE id=$1',[f.tenantId]);
  await admin.query('UPDATE users SET password_hash=$2 WHERE id=$1',[f.ownerId,await bcrypt.hash(password,4)]);
  const approver=(await admin.query('SELECT id FROM users WHERE username=$1',[seed.approver.username])).rows[0].id;
  extraActors.push(approver);return {f,seed,approver};}
 const {f,seed,approver}=await fixture('Declared institution');const second=await fixture('Other institution');
 await admin.query("SELECT set_config('app.tenant_id',$1,false),set_config('app.branch_all','true',false)",[f.tenantId]);
 function req(body:unknown={},params:Record<string,string>={},actor=f.ownerId,headers:Record<string,string>={}){const r=fakeRequest(f,actor,{role:'OWNER',permissions:['*'],body,params}) as unknown as Request;r.get=((key:string)=>headers[key]) as Request['get'];return r;}
 const call=<T>(job:()=>Promise<T>)=>withBranch(f,job);
 const overview=()=>call(()=>service.enablementOverview(req()));
 let v=await overview();
 let body:any={identityFingerprint:v.identityFingerprint,action:'ENABLED',expectedVersion:0,institutionKind:'SUPERVISED_DEPOSIT',country:'DO',legalReference:'Resolution synthetic 3D',authority:'Synthetic authority',fiscalMode:'NON_REMUNERATED',validFrom:v.institution.today,validUntil:null,documentIds:[],termsVersion:ENABLEMENT_TERMS_VERSION,accepted:true,identityConfirmed:true,reason:'Synthetic legal declaration',idempotencyKey:randomUUID(),password};
 await t.test('non-owner cannot manage or upload even with wildcard permissions',async()=>{
  await assert.rejects(call(()=>service.saveEnablement(req(body,{productType:'SAVINGS_DEMAND'},f.cashierId))),{code:'ACCOUNT_DECLARATION_OWNER_REQUIRED'});
  assert.equal((await call(()=>service.enablementOverview(req({}, {}, f.cashierId)))).canManage,false);
 });
 await t.test('missing declaration and missing evidence are rejected',async()=>{
  await assert.rejects(call(()=>service.saveEnablement(req({...body,accepted:false},{productType:'SAVINGS_DEMAND'}))));
  await assert.rejects(call(()=>service.saveEnablement(req(body,{productType:'SAVINGS_DEMAND'}))));
  assert.equal(await call(()=>withTenant(f.tenantId,c=>gates.legalClassAuthorized(c,f.tenantId,'DEPOSIT_TAKING'))),false);
 });
 let docId:string;
 await t.test('secure evidence upload is idempotent and content/MIME are validated',async()=>{
  const headers={'X-Document-Kind':'LEGAL_BASIS','X-Document-Reference':'Synthetic legal evidence','X-Upload-Key':randomUUID(),'X-File-Name':'legal.pdf','Content-Type':'application/pdf'};
  const upload=()=>call(()=>service.uploadEnablementDocument(req(Buffer.from('%PDF-1.4\n%%EOF'),{},f.ownerId,headers)));
  docId=(await upload()).id;assert.equal((await upload()).id,docId);
  await assert.rejects(call(()=>service.uploadEnablementDocument(req(Buffer.from('not a pdf'),{},f.ownerId,{...headers,'X-Upload-Key':randomUUID()}))));
  body.documentIds=[docId];
 });
 await t.test('OWNER requests savings without any platform envelope; Admin decides; replay has one revision',async()=>{
  const result=await call(()=>service.saveEnablement(req(body,{productType:'SAVINGS_DEMAND'})));assert.equal(result.version,1);
  assert.equal((await call(()=>service.saveEnablement(req(body,{productType:'SAVINGS_DEMAND'})))).id,result.id);
  assert.equal((await admin.query('SELECT count(*)::int AS n FROM account_signed_authorizations WHERE tenant_id=$1',[f.tenantId])).rows[0].n,0);
  // 180: la declaración es una solicitud; sin la decisión de AlgoCrédito Admin no habilita.
  assert.equal(await call(()=>withTenant(f.tenantId,c=>gates.legalClassAuthorized(c,f.tenantId,'DEPOSIT_TAKING'))),false);
  assert.equal((await overview()).types.find(x=>x.code==='SAVINGS_DEMAND')?.state,'PLATFORM_REVIEW_PENDING');
  await grantPlatformEligibility(f.tenantId,ownerUrl);
  assert.equal(await call(()=>withTenant(f.tenantId,c=>gates.legalClassAuthorized(c,f.tenantId,'DEPOSIT_TAKING'))),true);
 });
 await t.test('reserved current/term/internal products never become available',async()=>{
  for(const type of ['CURRENT_ACCOUNT','TERM_DEPOSIT','INTERNAL_ACCOUNT','CUSTOMER_BALANCE'])await assert.rejects(call(()=>service.saveEnablement(req({...body,expectedVersion:0,idempotencyKey:randomUUID()},{productType:type}))));
 });
 await t.test('declared no-interest profile blocks fiscal bypass in backend',async()=>{
  assert.equal(await call(()=>withTenant(f.tenantId,c=>gates.interestClassAuthorized(c,f.tenantId,'DEPOSIT_TAKING'))),false);
  await assert.rejects(call(()=>service.saveEnablement(req({...body,expectedVersion:1,fiscalMode:'NO_WITHHOLDING_DOCUMENTED',idempotencyKey:randomUUID()},{productType:'SAVINGS_DEMAND'}))));
 });
 let product:any,account:any;
 await t.test('opening requires another approver; opening itself creates no money',async()=>{
  for(const actor of [f.ownerId,approver])await call(()=>identity.submitDeclaration(req({statement:'NO_RELEVANT_RELATIONSHIPS'}, {},actor)));
  const before=(await admin.query('SELECT count(*) FROM customer_account_movements WHERE tenant_id=$1',[f.tenantId])).rows[0].count;
  product=await call(()=>accounts.createProduct(req({code:'OWN-3D',productType:'SAVINGS_DEMAND',version:{name:'Owner declared savings',changeReason:'Synthetic product',requiresIdentityDocument:false,dualControlThreshold:'1000.00'}})));
  const requested=await call(()=>accounts.requestAccount(req({productId:product.id,clientId:seed.clientId,idempotencyKey:randomUUID()}))) as any;
  await assert.rejects(call(()=>accounts.approveAccount(req({version:requested.body.version,reason:'Not independent'},{accountId:requested.body.id}))));
  account=await call(()=>accounts.approveAccount(req({version:requested.body.version,reason:'Independent approval'},{accountId:requested.body.id},approver)));
  assert.equal((await admin.query('SELECT count(*) FROM customer_account_movements WHERE tenant_id=$1',[f.tenantId])).rows[0].count,before);
 });
 await t.test('RLS, immutable revisions and immutable evidence protect the restricted runtime',async()=>{
  await assert.rejects(withTenant(f.tenantId,c=>c.query('UPDATE account_type_declarations SET reason=$2 WHERE tenant_id=$1',[f.tenantId,'Forged'])));
  await assert.rejects(withTenant(f.tenantId,c=>c.query('DELETE FROM account_enablement_documents WHERE tenant_id=$1',[f.tenantId])));
  assert.equal((await withTenant(second.f.tenantId,c=>c.query('SELECT count(*)::int AS n FROM account_type_declarations WHERE tenant_id=$1',[f.tenantId]))).rows[0].n,0);
  await assert.rejects(call(()=>service.saveEnablement(req({...body,expectedVersion:1,documentIds:[randomUUID()],idempotencyKey:randomUUID()},{productType:'SAVINGS_DEMAND'}))));
 });
 await t.test('suspension blocks new deposits/openings but canonical return retains cash and ledger guards',async()=>{
  const {createDeposit}=await import('../src/modules/accounts/account-deposit.service.js');const {createWithdrawal}=await import('../src/modules/accounts/account-withdrawal.service.js');
  const note=(await admin.query("SELECT id FROM currency_denominations WHERE currency='DOP' AND face_value=100")).rows[0].id;
  await call(()=>createDeposit(req({amount:'100.00',depositorClientId:seed.clientId,receivedLines:[{denominationId:note,quantity:1}],idempotencyKey:randomUUID()},{accountId:account.id})));
  await call(()=>service.saveEnablement(req({...body,action:'SUSPENDED',accepted:false,expectedVersion:1,idempotencyKey:randomUUID(),reason:'Voluntary suspension'},{productType:'SAVINGS_DEMAND'})));
  assert.equal(await call(()=>withTenant(f.tenantId,c=>gates.legalClassAuthorized(c,f.tenantId,'DEPOSIT_TAKING'))),false);
  assert.equal(await call(()=>withTenant(f.tenantId,c=>gates.accountReturnAllowed(c,f.tenantId,account.id,'DEPOSIT_TAKING'))),true);
  await assert.rejects(call(()=>accounts.requestAccount(req({productId:product.id,clientId:seed.clientId,idempotencyKey:randomUUID()}))));
  await assert.rejects(call(()=>createDeposit(req({amount:'100.00',depositorClientId:seed.clientId,receivedLines:[{denominationId:note,quantity:1}],idempotencyKey:randomUUID()},{accountId:account.id}))));
  await assert.rejects(call(()=>createWithdrawal(req({amount:'200.00',holderClientId:seed.clientId,deliveredLines:[{denominationId:note,quantity:2}],idempotencyKey:randomUUID()},{accountId:account.id}))));
  await call(()=>createWithdrawal(req({amount:'100.00',holderClientId:seed.clientId,deliveredLines:[{denominationId:note,quantity:1}],idempotencyKey:randomUUID()},{accountId:account.id})));
  const {depositsReconciliation}=await import('../src/modules/accounts/account-deposit-reconciliation.js');const r=await call(()=>withTenant(f.tenantId,c=>depositsReconciliation(c,f.tenantId)));assert.ok(r.lines.every(x=>x.status!=='DIFFERENCE'));assert.equal(r.unlinkedWithdrawals,0);
 });
 await t.test('expiration blocks the legal and fiscal authorization while preserving regular savings and returns',async()=>{
  // Civil-day transition uses two real IANA zones; no financial clock override.
  await admin.query("UPDATE organizations SET timezone='Etc/GMT+12' WHERE id=$1",[f.tenantId]);
  const day=(await admin.query("SELECT (now() AT TIME ZONE timezone)::date::text AS d FROM organizations WHERE id=$1",[f.tenantId])).rows[0].d;
  await call(()=>service.saveEnablement(req({...body,expectedVersion:2,validFrom:day,validUntil:day,idempotencyKey:randomUUID(),reason:'Synthetic time-limited renewal'},{productType:'SAVINGS_DEMAND'})));
  await grantPlatformEligibility(f.tenantId,ownerUrl);
  await admin.query("UPDATE organizations SET timezone='Etc/GMT-14' WHERE id=$1",[f.tenantId]);
  assert.equal((await overview()).types.find(x=>x.code==='SAVINGS_DEMAND')?.state,'EXPIRED');
  assert.equal(await call(()=>withTenant(f.tenantId,c=>gates.classAuthorized(c,f.tenantId,'DEPOSIT_TAKING'))),true);
  assert.equal(await call(()=>withTenant(f.tenantId,c=>gates.legalClassAuthorized(c,f.tenantId,'DEPOSIT_TAKING'))),false);
  assert.equal(await call(()=>withTenant(f.tenantId,c=>gates.accountReturnAllowed(c,f.tenantId,account.id,'DEPOSIT_TAKING'))),true);
  await admin.query("UPDATE organizations SET timezone='America/Santo_Domingo' WHERE id=$1",[f.tenantId]);
 });
 await t.test('full legal history and audit survive suspension; stale updates cannot overwrite it',async()=>{
  v=await overview();assert.equal(v.types.find(x=>x.code==='SAVINGS_DEMAND')?.history.length,3);
  assert.equal(v.types.find(x=>x.code==='SAVINGS_DEMAND')?.history.filter(x=>x.action==='SUSPENDED').length,1);assert.equal(v.documents.length,1);
  await assert.rejects(call(()=>service.saveEnablement(req({...body,expectedVersion:0,idempotencyKey:randomUUID()},{productType:'SAVINGS_DEMAND'}))),{code:'ACCOUNT_DECLARATION_STALE'});
  assert.equal((await admin.query("SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id=$1 AND action LIKE 'ACCOUNT_TYPE_DECLARATION_%'",[f.tenantId])).rows[0].n,3);
 });
 await t.test('other tenant evidence and content cannot be adopted or read',async()=>{
  const headers={'X-Document-Kind':'LEGAL_BASIS','X-Document-Reference':'Other institution evidence','X-Upload-Key':randomUUID(),'X-File-Name':'legal.pdf','Content-Type':'application/pdf'};
  const other=fakeRequest(second.f,second.f.ownerId,{role:'OWNER',permissions:['*'],body:Buffer.from('%PDF-1.4\n%%EOF')}) as unknown as Request;other.get=((key:string)=>headers[key as keyof typeof headers]) as Request['get'];
  const foreign=await withBranch(second.f,()=>service.uploadEnablementDocument(other));
  await assert.rejects(call(()=>service.saveEnablement(req({...body,expectedVersion:3,documentIds:[foreign.id],idempotencyKey:randomUUID()},{productType:'SAVINGS_DEMAND'}))));
  other.params={documentId:docId};await assert.rejects(withBranch(second.f,()=>service.enablementDocumentContent(other,{} as never)),{code:'DOCUMENT_NOT_FOUND'});
 });
 await t.test('document tampering is detected before content delivery or a new activation',async()=>{
  const file=(await admin.query('SELECT f.storage_key FROM stored_files f JOIN account_enablement_documents d ON d.file_id=f.id AND d.tenant_id=f.tenant_id WHERE d.tenant_id=$1 AND d.id=$2',[f.tenantId,docId])).rows[0].storage_key;
  writeFileSync(join(files,file),'corrupted synthetic fixture');
  try{await assert.rejects(call(()=>service.saveEnablement(req({...body,expectedVersion:3,idempotencyKey:randomUUID()},{productType:'SAVINGS_DEMAND'}))),{code:'DOCUMENT_INTEGRITY_FAILED'});}finally{writeFileSync(join(files,file),'%PDF-1.4\n%%EOF');}
 });
 await t.test('concurrent owner decisions cannot overwrite the same version',async()=>{
  const results=await Promise.allSettled([1,2].map(i=>call(()=>service.saveEnablement(req({...body,expectedVersion:3,idempotencyKey:randomUUID(),reason:'Concurrent renewal '+i},{productType:'SAVINGS_DEMAND'})))));
  assert.equal(results.filter(x=>x.status==='fulfilled').length,1);const failed=results.find(x=>x.status==='rejected') as PromiseRejectedResult;assert.equal(failed.reason.code,'ACCOUNT_DECLARATION_STALE');
 });
 await t.test('cooperative admission requires membership even when the product does not request it',async()=>{
  await call(()=>service.saveEnablement(req({...body,expectedVersion:4,institutionKind:'COOPERATIVE',idempotencyKey:randomUUID()},{productType:'SAVINGS_DEMAND'})));
  await grantPlatformEligibility(f.tenantId,ownerUrl);
  await assert.rejects(call(()=>accounts.requestAccount(req({productId:product.id,clientId:seed.clientId,idempotencyKey:randomUUID()}))),{code:'ACCOUNT_AFFILIATION_REQUIRED'});
  await call(()=>accounts.createAffiliation(req({memberReference:'SYNTHETIC-MEMBER',startedOn:v.institution.today},{clientId:seed.clientId})));
  const request=await call(()=>accounts.requestAccount(req({productId:product.id,clientId:seed.clientId,idempotencyKey:randomUUID()}))) as any;
  const opened=await call(()=>accounts.approveAccount(req({version:request.body.version,reason:'Independent membership review'},{accountId:request.body.id},approver)));
  assert.notEqual(opened.id,account.id);
 });
 await t.test('tax evidence admits the existing supported fiscal contract without inventing withholding',async()=>{
  const interest=await import('../src/modules/accounts/account-interest.service.js');
  const terms={remunerated:true,annualRate:'4.5',dayCount:'ACT_365F',balanceBasis:'LEDGER',minBalance:'0.00',postingFrequency:'MONTHLY',suspendedPolicy:'PAUSE',taxTreatment:'NO_WITHHOLDING_DECLARED',taxBasis:'Synthetic individual fiscal basis',effectiveFrom:v.institution.today,reason:'Synthetic interest conditions',idempotencyKey:randomUUID()};
  await assert.rejects(call(()=>interest.requestInterestTerms(req(terms,{productId:product.id}))),/ACCOUNT_INTEREST_FISCAL_OR_AUTHORIZATION_REQUIRED/);
  const headers={'X-Document-Kind':'TAX_BASIS','X-Document-Reference':'Synthetic individual fiscal basis','X-Upload-Key':randomUUID(),'X-File-Name':'tax.pdf','Content-Type':'application/pdf'};
  const tax=await call(()=>service.uploadEnablementDocument(req(Buffer.from('%PDF-1.4\n%%EOF'),{},f.ownerId,headers)));
  await call(()=>service.saveEnablement(req({...body,expectedVersion:5,fiscalMode:'NO_WITHHOLDING_DOCUMENTED',documentIds:[docId,tax.id],idempotencyKey:randomUUID()},{productType:'SAVINGS_DEMAND'})));
  assert.equal(await call(()=>withTenant(f.tenantId,c=>gates.interestClassAuthorized(c,f.tenantId,'DEPOSIT_TAKING'))),false,'180: renovación pendiente de Admin');
  await grantPlatformEligibility(f.tenantId,ownerUrl);
  assert.equal(await call(()=>withTenant(f.tenantId,c=>gates.interestClassAuthorized(c,f.tenantId,'DEPOSIT_TAKING'))),true);
  const pending=await call(()=>interest.requestInterestTerms(req({...terms,idempotencyKey:randomUUID()},{productId:product.id})));
  await assert.rejects(call(()=>interest.decideInterestTerms(req({version:1},{termsId:pending.id}),'APPROVED')),{code:'ACCOUNT_INTEREST_SELF_DECISION'});
  await call(()=>interest.decideInterestTerms(req({version:1},{termsId:pending.id},approver),'APPROVED'));
  const h=(await overview()).types.find(x=>x.code==='SAVINGS_DEMAND')!.history;
  assert.ok(h.every(x=>x.terms_text&&x.actor_name));
  assert.equal(h[0].document_snapshot.length,2);
 });
 await t.test('legacy signatures remain verifiable and platform prohibition overrides OWNER and returns',async()=>{
  const {verifyEnvelope}=await import('../src/modules/accounts/regulatory-authorization.js');
  const {importVerifiedAuthorization,closeRegulatoryPool}=await import('../src/modules/accounts/regulatory-import.repository.js');
  try{
   const installationId=(await admin.query('SELECT platform_installation_id_161() AS id')).rows[0].id;
   const tax=(await admin.query('SELECT tax_id FROM organizations WHERE id=$1',[f.tenantId])).rows[0].tax_id;
   const grant=signing.authorizationDocument({tenantId:f.tenantId,installationId,legalId:{type:'RNC',number:tax},signer});
   await importVerifiedAuthorization({tenantId:f.tenantId,verified:verifyEnvelope(signing.signEnvelope(grant,signer)),via:'ON_PREMISES_IMPORT',importedBy:'synthetic-test',url:ownerUrl});
   assert.equal((await call(()=>withTenant(f.tenantId,c=>gates.classAuthorizationStatus(c,f.tenantId,'DEPOSIT_TAKING')))).signatureVerified,true);
   const blocked=signing.authorizationDocument({tenantId:f.tenantId,installationId,legalId:{type:'RNC',number:tax},signer,action:'SUSPENDED',sequence:2,previousAuthorizationId:grant.authorizationId});
   await importVerifiedAuthorization({tenantId:f.tenantId,verified:verifyEnvelope(signing.signEnvelope(blocked,signer)),via:'ON_PREMISES_IMPORT',importedBy:'synthetic-test',url:ownerUrl});
   assert.equal((await overview()).types.find(x=>x.code==='SAVINGS_DEMAND')?.state,'PLATFORM_BLOCKED');
   assert.equal(await call(()=>withTenant(f.tenantId,c=>gates.accountReturnAllowed(c,f.tenantId,account.id,'DEPOSIT_TAKING'))),false);
   await assert.rejects(call(()=>service.saveEnablement(req({...body,expectedVersion:6,idempotencyKey:randomUUID()},{productType:'SAVINGS_DEMAND'}))),{code:'ACCOUNT_PLATFORM_PROHIBITION'});
  }finally{await closeRegulatoryPool();}
 });

});
