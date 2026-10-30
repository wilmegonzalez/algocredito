/** Synthetic178 history only; invoked exclusively by disposable-cluster harness. */
import assert from 'node:assert/strict';
import {randomUUID,randomBytes,createCipheriv} from 'node:crypto';
import pg from 'pg';
import {seedCashTenant} from '../helpers/cash-fixture.js';
assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE,'1');
const url=process.env.DATABASE_URL!;assert.equal(new URL(url).hostname,'127.0.0.1');assert.equal(new URL(url).pathname,'/algocredito_transition_test');
const db=new pg.Client({connectionString:url});await db.connect();
try{
 const f=await seedCashTenant(db,{label:'Transition179 synthetic historical finance'});
 const customer=randomUUID(),loan=randomUUID();
 await db.query(`INSERT INTO clients(id,tenant_id,first_name,last_name,phone,created_by,reviewed_by,reviewed_at,approval_status,status,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
 VALUES($1,$2,'Historical','Synthetic','8095550179',$3,$3,now(),'APPROVED','ACTIVE',$4,'{}',$5,$5)`,[customer,f.tenantId,f.ownerId,f.policyVersionId,f.branchId]);
 await db.query(`INSERT INTO loans(id,tenant_id,client_id,loan_number,principal,currency,annual_interest_rate,installment_count,frequency,planned_first_payment_date,total_interest,total_payable,status,status_reason,created_by,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
 VALUES($1,$2,$3,$4,1000,'DOP',0,2,'MONTHLY',CURRENT_DATE,0,1000,'CANCELED','Histórico sin desembolso',$5,$6,'{}',$7,$7)`,[loan,f.tenantId,customer,`PRE-HIST-${loan.slice(0,8)}`,f.ownerId,f.policyVersionId,f.branchId]);
 const ids=[randomUUID(),randomUUID()];
 for(const [index,id] of ids.entries()){
  const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',Buffer.from(process.env.ADMIN_MFA_ENCRYPTION_KEY!,'base64url'),iv);
  const sealed=Buffer.concat([cipher.update('ABCDEFGHIJKLMNOP'),cipher.final()]);
  await db.query(`INSERT INTO platform_admin_users(id,email,display_name,status,password_hash,mfa_secret_ciphertext,mfa_secret_iv,mfa_secret_auth_tag,mfa_key_version,mfa_enabled_at,created_via)
   VALUES($1,$2,'Synthetic Admin','ACTIVE','$2b$04$synthetic',$3,$4,$5,1,now(),'LOCAL_CLI')`,[id,`admin${index}@transition.test`,sealed,iv,cipher.getAuthTag()]);
  await db.query(`INSERT INTO platform_admin_role_grants(admin_user_id,role,granted_via,grant_reason) VALUES($1,'SUPERADMIN','LOCAL_CLI','Synthetic migration fixture')`,[id]);
 }
 await db.query(`INSERT INTO platform_admin_sessions(admin_user_id,token_hash,csrf_token_hash,stage,auth_version,created_at,idle_expires_at,absolute_expires_at,mfa_verified_at)
 VALUES($1,repeat('a',64),repeat('b',64),'ACTIVE',1,now()-interval '1 hour',now()+interval '1 hour',now()+interval '2 hours',now()-interval '1 hour')`,[ids[0]]);
 await db.query(`INSERT INTO platform_admin_audit_log(id,admin_user_id,action,outcome,request_id) OVERRIDING SYSTEM VALUE VALUES(9007199254740997,$1,'HISTORICAL_FIXTURE','SUCCESS',$2)`,[ids[0],randomUUID()]);
 await db.query(`SELECT setval(pg_get_serial_sequence('platform_admin_audit_log','id'),9007199254740997)`);
 await db.query(`INSERT INTO platform_admin_requests(request_type,subject_tenant_id,target_user_id,reason,requested_by,last_actor_id,idempotency_key,request_fingerprint)
 VALUES('USER_MFA_RESET',$1,$2,'Historical pending security request',$3,$3,'transition-history-179',repeat('c',64))`,[f.tenantId,f.ownerId,ids[0]]);
 await db.query(`INSERT INTO password_recovery_tokens(user_id,token_hash,initiated_by,admin_user_id,expires_at) VALUES($1,repeat('d',64),'PLATFORM_ADMIN',$2,now()+interval '1 hour')`,[f.ownerId,ids[1]]);
 console.log('PASS:178 synthetic financial history, public recovery token, encrypted MFA, roles, old session, request events and audit bigint >2^53.');
}finally{await db.end();await (await import('../../src/core/database/database.js')).pool.end();}
