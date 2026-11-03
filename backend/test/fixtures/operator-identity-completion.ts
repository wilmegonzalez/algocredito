/** Maintenance completion is never a public self-approval or identity substitution. */
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {seedCashTenant,fakeRequest,withBranch} from '../helpers/cash-fixture.js';
import type {Request} from 'express';
assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE,'1');
assert.equal(new URL(process.env.APP_TEST_DATABASE_URL!).pathname,'/algocredito_test');
const owner=new pg.Client({connectionString:process.env.APP_TEST_DATABASE_URL});
const runtime=new pg.Client({connectionString:process.env.ACCOUNTS_RUNTIME_DATABASE_URL});
await owner.connect();await runtime.connect();
const ctx=(c:pg.Client,id:string)=>c.query("SELECT set_config('app.tenant_id',$1,false)",[id]);
function repair(id:string,name:string,apply=true,env=process.env){return new Promise<string>((resolve,reject)=>{
 const child=spawn(process.execPath,['tools/complete-local-synthetic-operator.mjs','--tenant',id,'--confirm-synthetic-company',name,...(apply?['--apply']:[])],{env});let out='';
 child.stdout.on('data',b=>out+=b);child.stderr.on('data',b=>out+=b);child.on('error',reject);child.on('exit',code=>code===0?resolve(out):reject(Error(out)));
});}
try{
 const f=await seedCashTenant(owner,{label:'Completion synthetic'});await ctx(owner,f.tenantId);
 const org=(await owner.query('SELECT name FROM organizations WHERE id=$1',[f.tenantId])).rows[0];
 // The historical name was the display name before a legal name was supplied.
 await owner.query("UPDATE organizations SET entity_type='COMPANY',tax_id_type=NULL,tax_id=NULL,legal_name=name WHERE id=$1",[f.tenantId]);
 await owner.query("INSERT INTO tenant_operator_versions(tenant_id,version,source,entity_type,legal_name,origin,reason) SELECT id,1,'DIRECT','COMPANY',name,'HISTORICAL','Synthetic incomplete legacy identity' FROM organizations WHERE id=$1",[f.tenantId]);
 const first=(await owner.query('SELECT row_to_json(v)::text AS snapshot FROM tenant_operator_versions v WHERE tenant_id=$1',[f.tenantId])).rows[0].snapshot;
 await owner.query("UPDATE organizations SET legal_name='Synthetic legal name',tax_id_type='RNC',tax_id='130862346',identity_declared_at=now() WHERE id=$1",[f.tenantId]);
 assert.equal((await owner.query('SELECT * FROM account_effective_institution_176($1)',[f.tenantId])).rowCount,0,'RED: incomplete pinned identity prevents continuing');
 const {enablementOverview}=await import('../../src/modules/accounts/account-enablement.service.js');
 const overview=()=>withBranch(f,()=>enablementOverview(fakeRequest(f,f.ownerId,{role:'OWNER',permissions:['*']}) as unknown as Request));
 assert.equal((await overview()).institution.identityStatus,'OPERATOR_IDENTITY_INCOMPLETE');
 await assert.rejects(repair(f.tenantId,org.name,true,{...process.env,OPERATOR_REPAIR_DATABASE_URL:process.env.ACCOUNTS_RUNTIME_DATABASE_URL}),/Migration owner role required/);
 await assert.rejects(repair(f.tenantId,'Wrong company'),/confirmation mismatch/);
 assert.match(await repair(f.tenantId,org.name,false),/"preflight":"PASS"/);
 const concurrent=await Promise.all([repair(f.tenantId,org.name),repair(f.tenantId,org.name)]);
 assert.equal(concurrent.filter(x=>x.includes('"completed":true')).length,1);
 assert.equal(concurrent.filter(x=>x.includes('"replayed":true')).length,1);
 assert.equal((await owner.query('SELECT row_to_json(v)::text AS snapshot FROM tenant_operator_versions v WHERE tenant_id=$1 AND version=1',[f.tenantId])).rows[0].snapshot,first);
 assert.equal((await owner.query('SELECT tax_id FROM account_effective_institution_176($1)',[f.tenantId])).rows[0].tax_id,'130862346');
 const view=await overview();assert.equal(view.institution.identityStatus,'VALID');assert.deepEqual(view.institution.identityIssues,[]);assert.equal(view.institution.taxIdType,'RNC');assert.equal(view.canManage,true);
 assert.equal((await owner.query("SELECT account_class_authorized_161($1,'DEPOSIT_TAKING') AS allowed",[f.tenantId])).rows[0].allowed,false,'Completion never grants savings eligibility');
 for(const sql of ['UPDATE tenant_operator_identity_completions SET reason=reason','DELETE FROM tenant_operator_identity_completions','TRUNCATE tenant_operator_identity_completions'])await assert.rejects(owner.query(sql),/IMMUTABLE/);
 await assert.rejects(owner.query("INSERT INTO tenant_operator_versions(tenant_id,version,source,entity_type,tax_id_type,tax_id,legal_name,origin,reason,actor_id) VALUES($1,3,'DIRECT','COMPANY','RNC','101010632','Other legal person','NAME_UPDATE','Substitution attempt',$2)",[f.tenantId,f.ownerId]),/SUBSTITUTION_FORBIDDEN/);
 await ctx(runtime,f.tenantId);
 for(const p of ['INSERT','UPDATE','DELETE','TRUNCATE'])assert.equal((await runtime.query('SELECT has_table_privilege(current_user,$1,$2) AS allowed',['tenant_operator_identity_completions',p])).rows[0].allowed,false,p);
 await assert.rejects(runtime.query("INSERT INTO tenant_operator_versions(tenant_id,version,source,entity_type,tax_id_type,tax_id,legal_name,origin,reason,actor_id) VALUES($1,3,'DIRECT','COMPANY','RNC','130862346','Synthetic legal name','IDENTITY_COMPLETION','Forged authority',$2)",[f.tenantId,f.ownerId]),/AUTHORITY_REQUIRED/);
 await ctx(runtime,'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');assert.equal((await runtime.query('SELECT * FROM tenant_operator_identity_completions')).rowCount,0);
 // An already identified historical company must never use completion to substitute identity.
 const other=await seedCashTenant(owner,{label:'Identified synthetic'});await ctx(owner,other.tenantId);
 await owner.query("UPDATE organizations SET entity_type='COMPANY',tax_id_type='RNC',tax_id='101010632',legal_name=name,identity_declared_at=now() WHERE id=$1",[other.tenantId]);
 await owner.query("INSERT INTO tenant_operator_versions(tenant_id,version,source,entity_type,tax_id_type,tax_id,legal_name,origin,reason) SELECT id,1,'DIRECT','COMPANY','RNC',tax_id,name,'HISTORICAL','Existing identified operator' FROM organizations WHERE id=$1",[other.tenantId]);
 const name=(await owner.query('SELECT name FROM organizations WHERE id=$1',[other.tenantId])).rows[0].name;
 await assert.rejects(repair(other.tenantId,name),/substitution forbidden/);
 const conflict=await seedCashTenant(owner,{label:'Conflicting history synthetic'});await ctx(owner,conflict.tenantId);
 await owner.query("UPDATE organizations SET entity_type='COMPANY',tax_id_type=NULL,tax_id=NULL,legal_name=name WHERE id=$1",[conflict.tenantId]);
 await owner.query("INSERT INTO tenant_operator_versions(tenant_id,version,source,entity_type,legal_name,origin,reason) SELECT id,1,'DIRECT','COMPANY',name,'HISTORICAL','Synthetic missing identity with conflicting document' FROM organizations WHERE id=$1",[conflict.tenantId]);
 await owner.query("UPDATE organizations SET tax_id_type='RNC',tax_id='401007551',identity_declared_at=now() WHERE id=$1",[conflict.tenantId]);
 const customer=randomUUID(),loan=randomUUID();
 await owner.query(`INSERT INTO clients(id,tenant_id,first_name,last_name,phone,created_by,reviewed_by,reviewed_at,approval_status,status,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
 VALUES($1,$2,'Historical','Synthetic','8095550183',$3,$3,now(),'APPROVED','ACTIVE',$4,'{}',$5,$5)`,[customer,conflict.tenantId,conflict.ownerId,conflict.policyVersionId,conflict.branchId]);
 await owner.query(`INSERT INTO loans(id,tenant_id,client_id,loan_number,principal,currency,annual_interest_rate,installment_count,frequency,planned_first_payment_date,total_interest,total_payable,status,status_reason,created_by,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
 VALUES($1,$2,$3,$4,1000,'DOP',0,2,'MONTHLY',CURRENT_DATE,0,1000,'CANCELED','Historical synthetic loan',$5,$6,'{"taxId":"101010632"}',$7,$7)`,[loan,conflict.tenantId,customer,'CONFLICT-'+loan.slice(0,8),conflict.ownerId,conflict.policyVersionId,conflict.branchId]);
 const conflictName=(await owner.query('SELECT name FROM organizations WHERE id=$1',[conflict.tenantId])).rows[0].name;
 await assert.rejects(repair(conflict.tenantId,conflictName),/Historical issuer conflict in loans/);
 assert.equal((await owner.query('SELECT count(*)::int AS n FROM tenant_operator_identity_completions WHERE tenant_id=$1',[conflict.tenantId])).rows[0].n,0);
 assert.equal((await owner.query("SELECT policy_snapshot->>'taxId' AS tax FROM loans WHERE id=$1",[loan])).rows[0].tax,'101010632');
 console.log('PASS: missing identity completed once; historical version intact; no automatic savings grant; owner-only; RLS; immutable receipt; substitution denied; concurrent replay safe; raw migrations repeatable.');
}finally{await owner.end();await runtime.end();await (await import('../../src/core/database/database.js')).pool.end();}
