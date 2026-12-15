import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {Request} from 'express';
import {grantPlatformEligibility} from './helpers/platform-eligibility.js';
const enabled=process.env.RUN_POSTGRES_TESTS==='1';
const files=enabled?mkdtempSync(join(tmpdir(),'account-review-files-')):join(tmpdir(),'account-review-files-unused');
process.env.FILE_STORAGE_ROOT=files;
process.env.SUBSCRIPTION_BILLING_AUTHORITY='LOCAL';process.env.DEV_SUBSCRIPTION_SIMULATOR='true';
const ownerUrl=process.env.APP_TEST_DATABASE_URL??process.env.DATABASE_URL;
if(enabled){assert.ok(process.env.ACCOUNTS_RUNTIME_DATABASE_URL,'Restricted runtime required');process.env.DATABASE_URL=process.env.ACCOUNTS_RUNTIME_DATABASE_URL;}

/** Solicitud en revisión: el OWNER no la modifica ni la duplica; subsana solo tras NEEDS_INFO de Admin. */
test('PostgreSQL174/181: a savings request under review is read-only until AlgoCrédito asks for changes',{skip:!enabled},async t=>{
 assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE,'1');
 const {default:pg}=await import('pg');const admin=new pg.Client({connectionString:ownerUrl});await admin.connect();
 const {pool,withTenant}=await import('../src/core/database/database.js');
 const {seedCashTenant,fakeRequest,withBranch}=await import('./helpers/cash-fixture.js');
 const {seedAccountsUi}=await import('./fixtures/accounts-e2e-seed.js');
 const {purgeTenant}=await import('./helpers/purge-tenant.js');
 const {default:bcrypt}=await import('bcryptjs');
 const service=await import('../src/modules/accounts/account-enablement.service.js');
 const gates=await import('../src/modules/accounts/account-gates.js');
 const {ENABLEMENT_TERMS_VERSION}=await import('../src/modules/accounts/account-enablement.rules.js');
 const password='Synthetic-owner-review-00001';
 const f=await seedCashTenant(admin,{label:'Review institution'});let approver:string|undefined;
 t.after(async()=>{try{await purgeTenant(admin,f.tenantId);await admin.query('DELETE FROM users WHERE id=ANY($1::uuid[])',[[f.ownerId,f.officerId,f.cashierId,...(approver?[approver]:[])]]);}finally{await pool.end();await admin.end();rmSync(files,{recursive:true,force:true});}});
 await admin.query(`UPDATE organizations SET legal_name='Review institution' WHERE id=$1`,[f.tenantId]);
 await admin.query(`INSERT INTO subscriptions(tenant_id,plan_id,status,billing_authority) SELECT $1,id,'ACTIVE','LOCAL_LEGACY' FROM plans WHERE code='ADVANCED'`,[f.tenantId]);
 await admin.query('UPDATE tenant_policy_versions SET is_current=false WHERE tenant_id=$1',[f.tenantId]);
 const seed=await withTenant(f.tenantId,c=>seedAccountsUi(c as never,f.tenantId,f.ownerId));
 await admin.query('UPDATE organizations SET current_policy_version_id=(SELECT id FROM tenant_policy_versions WHERE tenant_id=$1 AND is_current) WHERE id=$1',[f.tenantId]);
 await admin.query('UPDATE users SET password_hash=$2 WHERE id=$1',[f.ownerId,await bcrypt.hash(password,4)]);
 approver=(await admin.query('SELECT id FROM users WHERE username=$1',[seed.approver.username])).rows[0].id;
 function req(body:unknown={},params:Record<string,string>={},headers:Record<string,string>={}){const r=fakeRequest(f,f.ownerId,{role:'OWNER',permissions:['*'],body,params}) as unknown as Request;r.get=((key:string)=>headers[key]) as Request['get'];return r;}
 const call=<T>(job:()=>Promise<T>)=>withBranch(f,job);
 const savings=async()=>(await call(()=>service.enablementOverview(req()))).types.find(x=>x.code==='SAVINGS_DEMAND')!;
 const save=(b:unknown)=>call(()=>service.saveEnablement(req(b,{productType:'SAVINGS_DEMAND'})));
 const revisions=async()=>(await admin.query('SELECT version,action FROM account_type_declarations WHERE tenant_id=$1 ORDER BY version',[f.tenantId])).rows;
 const headers={'X-Document-Kind':'LEGAL_BASIS','X-Document-Reference':'Synthetic review evidence','X-Upload-Key':randomUUID(),'X-File-Name':'legal.pdf','Content-Type':'application/pdf'};
 const doc=(await call(()=>service.uploadEnablementDocument(req(Buffer.from('%PDF-1.4\n%%EOF'),{},headers)))).id;
 const v0=await call(()=>service.enablementOverview(req()));
 const body:any={identityFingerprint:v0.identityFingerprint,action:'ENABLED',expectedVersion:0,institutionKind:'SUPERVISED_DEPOSIT',country:'DO',legalReference:'Resolution synthetic review',authority:'Synthetic authority',fiscalMode:'NON_REMUNERATED',validFrom:v0.institution.today,validUntil:null,documentIds:[doc],termsVersion:ENABLEMENT_TERMS_VERSION,accepted:true,identityConfirmed:true,reason:'Synthetic request',idempotencyKey:randomUUID(),password};
 let submitted:{id:string;version:number};

 await t.test('before submitting, the request can be edited; overview reports no submission',async()=>{
  const s=await savings();assert.deepEqual(s.request,{underReview:false,submittedAt:null,submittedVersion:null,canEdit:true});
  assert.equal(v0.institution.timezone!=null,true);
 });
 await t.test('submitting opens a review: overview is read-only and replay returns the same revision',async()=>{
  submitted=await save(body);assert.equal(submitted.version,1);
  assert.equal((await save(body)).id,submitted.id,'idempotent replay of the same submission still answers');
  const s=await savings();assert.equal(s.state,'PLATFORM_REVIEW_PENDING');
  assert.equal(s.request?.underReview,true);assert.equal(s.request?.canEdit,false);assert.equal(s.request?.submittedVersion,1);assert.ok(s.request?.submittedAt);
 });
 await t.test('while under review, resubmitting, editing or drafting is rejected with 409 and nothing is written',async()=>{
  for(const variant of [{action:'ENABLED',legalReference:'Changed while in review'},{action:'DRAFT',accepted:false,identityConfirmed:false},{action:'ENABLED'}])
   await assert.rejects(save({...body,...variant,expectedVersion:1,idempotencyKey:randomUUID()}),(e:any)=>e.status===409&&e.code==='ACCOUNT_DECLARATION_UNDER_REVIEW');
  assert.deepEqual(await revisions(),[{version:1,action:'ENABLED'}]);
  assert.equal(await call(()=>withTenant(f.tenantId,c=>gates.legalClassAuthorized(c,f.tenantId,'DEPOSIT_TAKING'))),false,'the OWNER never grants itself');
 });
 await t.test('concurrent resubmissions during review do not duplicate the request',async()=>{
  const results=await Promise.allSettled([1,2,3].map(i=>save({...body,expectedVersion:1,idempotencyKey:randomUUID(),reason:'Concurrent '+i})));
  assert.ok(results.every(r=>r.status==='rejected'&&(r.reason as any).code==='ACCOUNT_DECLARATION_UNDER_REVIEW'));
  assert.equal((await revisions()).length,1);
 });
 const review=async(state:string,note:string,version:number,request:string)=>{
  await admin.query('BEGIN');
  try{await admin.query(`SELECT set_config('app.tenant_id',$1,true),set_config('app.admin_actor_id',$2,true),set_config('app.admin_actor_roles','["SECURITY_ADMIN"]',true)`,[f.tenantId,randomUUID()]);
   await admin.query('SELECT platform_admin_savings_review_181($1,$2,$3,$4,$5,$6)',[f.tenantId,submitted.id,request,version,state,note]);await admin.query('COMMIT');}
  catch(e){await admin.query('ROLLBACK');throw e;}
 };
 const adminRequest=randomUUID();
 await t.test('an informative IN_REVIEW event keeps the request locked',async()=>{
  await review('IN_REVIEW','Revisando documentos.',2,adminRequest);
  assert.equal((await savings()).request?.canEdit,false);
  await assert.rejects(save({...body,expectedVersion:1,idempotencyKey:randomUUID()}),{code:'ACCOUNT_DECLARATION_UNDER_REVIEW'});
 });
 await t.test('after NEEDS_INFO the OWNER corrects with a new version; history and documents are kept',async()=>{
  await review('NEEDS_INFO','Adjunta la resolución vigente.',3,adminRequest);
  const s=await savings();assert.equal(s.request?.underReview,false);assert.equal(s.request?.canEdit,true);assert.equal(s.review?.state,'NEEDS_INFO');
  const corrected=await save({...body,expectedVersion:1,legalReference:'Resolution corrected',idempotencyKey:randomUUID(),reason:'Correction after NEEDS_INFO'});
  assert.equal(corrected.version,2);assert.deepEqual(await revisions(),[{version:1,action:'ENABLED'},{version:2,action:'ENABLED'}]);
  const after=await savings();assert.equal(after.request?.underReview,true,'the corrected version opens a new review');assert.equal(after.request?.submittedVersion,2);
  assert.equal((await admin.query('SELECT count(*)::int AS n FROM account_savings_review_events WHERE tenant_id=$1',[f.tenantId])).rows[0].n,2,'review history kept');
  assert.equal((await admin.query('SELECT count(*)::int AS n FROM account_enablement_documents WHERE tenant_id=$1',[f.tenantId])).rows[0].n,1);
  await assert.rejects(save({...body,expectedVersion:2,idempotencyKey:randomUUID()}),{code:'ACCOUNT_DECLARATION_UNDER_REVIEW'});
 });
 await t.test('withdrawal is the canonical voluntary suspension and is allowed under review',async()=>{
  const w=await save({...body,action:'SUSPENDED',accepted:false,expectedVersion:2,idempotencyKey:randomUUID(),reason:'Voluntary withdrawal'});
  assert.equal(w.version,3);const s=await savings();assert.equal(s.request?.underReview,false);assert.equal((await revisions()).at(-1)?.action,'SUSPENDED');
 });
 await t.test('only Admin grants: after a new request is granted it is no longer under review',async()=>{
  await save({...body,expectedVersion:3,idempotencyKey:randomUUID(),reason:'New request'});
  assert.equal((await savings()).request?.underReview,true);
  await grantPlatformEligibility(f.tenantId,ownerUrl);
  const s=await savings();assert.equal(s.request?.underReview,false);assert.equal(s.request?.canEdit,true);
  assert.equal(await call(()=>withTenant(f.tenantId,c=>gates.legalClassAuthorized(c,f.tenantId,'DEPOSIT_TAKING'))),true);
  // Renovación (concesión vigente, RENEWAL_REVIEW): conserva el contrato 174 de actualización.
  const renewal=await save({...body,expectedVersion:4,legalReference:'Renewal',idempotencyKey:randomUUID(),reason:'Renewal'});
  assert.equal(renewal.version,5);assert.equal((await savings()).request?.underReview,false);
 });
});
