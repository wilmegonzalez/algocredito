/** Synthetic historical176 fixtures and assertions for the official disposable upgrade. */
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import pg from 'pg';
import type {Request} from 'express';
import {seedCashTenant,fakeRequest,withBranch} from '../helpers/cash-fixture.js';

assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE,'1');
const url=process.env.APP_TEST_DATABASE_URL!;
assert.equal(new URL(url).hostname,'127.0.0.1');assert.equal(new URL(url).pathname,'/algocredito_test');
const statePath=process.env.OPERATOR_UPGRADE_STATE!;assert.ok(statePath.startsWith('/tmp/'));
const client=new pg.Client({connectionString:url});await client.connect();
const context=async(tenant:string)=>client.query("SELECT set_config('app.tenant_id',$1,false),set_config('app.branch_all','true',false)",[tenant]);
type Legacy={tenant:string;source:'DIRECT'|'UNFIXED';tax:string;loan?:string;fixture:Awaited<ReturnType<typeof seedCashTenant>>;linkBody?:Record<string,unknown>};
const legacyPassword='Synthetic-legacy-request-177-only';
try{
 if(process.argv[2]==='before'){
  const state:Legacy[]=[];
  const service=await import('../../src/modules/accounts/account-enablement.service.js');
  for(const [label,person,history,represented] of [
   ['Closed-company177',false,true,false],['Closed-person177',true,true,false],
   ['Approved-empty177',true,false,true],['Approved-incompatible177',true,true,true]
  ] as const){
   const f=await seedCashTenant(client,{label});
   const tax=person?'00113918205':'130862346';
   await client.query('UPDATE organizations SET legal_name=$2,entity_type=$3,tax_id_type=$4,tax_id=$5 WHERE id=$1',
    [f.tenantId,label,person?'PERSON':'COMPANY',person?'CEDULA':'RNC',tax]);
   let loan:string|undefined;
   if(history){
    const customer=randomUUID();loan=randomUUID();
    await client.query(`INSERT INTO clients(id,tenant_id,first_name,last_name,phone,created_by,reviewed_by,reviewed_at,
      approval_status,status,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
     VALUES($1,$2,'Historical','Synthetic','8095550177',$3,$3,now(),'APPROVED','ACTIVE',$4,'{}',$5,$5)`,
     [customer,f.tenantId,f.ownerId,f.policyVersionId,f.branchId]);
    await client.query(`INSERT INTO loans(id,tenant_id,client_id,loan_number,principal,currency,annual_interest_rate,
      installment_count,frequency,planned_first_payment_date,total_interest,total_payable,status,status_reason,
      created_by,policy_version_id,policy_snapshot,origin_branch_id,servicing_branch_id)
     VALUES($1,$2,$3,$4,1000,'DOP',0,2,'MONTHLY',CURRENT_DATE,0,1000,'CANCELED','Cancelación anterior sin desembolso',
      $5,$6,$7::jsonb,$8,$8)`,[loan,f.tenantId,customer,`PRE-HIST-${loan.slice(0,8)}`,f.ownerId,f.policyVersionId,
       JSON.stringify({name:label,legalName:label,taxId:tax}),f.branchId]);
   }
   let linkBody:Record<string,unknown>|undefined;
   if(represented){
    await client.query('UPDATE users SET password_hash=$2 WHERE id=$1',[f.ownerId,await (await import('bcryptjs')).default.hash(legacyPassword,4)]);
    const request=fakeRequest(f,f.ownerId,{role:'OWNER',permissions:['*'],body:Buffer.from('%PDF-1.4\n%%EOF')}) as unknown as Request;
    const headers:Record<string,string>={'X-Document-Kind':'REPRESENTATION','X-Document-Reference':'Synthetic legacy representation',
      'X-Upload-Key':randomUUID(),'X-File-Name':'legacy.pdf','Content-Type':'application/pdf'};
    request.get=((key:string)=>headers[key]) as Request['get'];
    const doc=await withBranch(f,()=>service.uploadEnablementDocument(request));await context(f.tenantId);
    linkBody={legalName:'Synthetic represented177',taxId:'101010632',representativeRole:'Representante histórico',documentIds:[doc.id],ownerConfirmed:true,termsVersion:'INSTITUTION-176-1',idempotencyKey:randomUUID()};
    const fingerprint=createHash('sha256').update(JSON.stringify(linkBody)).digest('hex');
    const link=(await client.query(`INSERT INTO account_institution_links(tenant_id,legal_name,tax_id,representative_role,
      document_ids,terms_version,owner_confirmed,requested_by,idempotency_key,fingerprint)
      VALUES($1,'Synthetic represented177','101010632','Representante histórico',$2::uuid[],'INSTITUTION-176-1',true,$3,$4,$5) RETURNING id`,
      [f.tenantId,[doc.id],f.ownerId,linkBody.idempotencyKey,fingerprint])).rows[0].id;
    await client.query(`UPDATE account_institution_links SET status='APPROVED',reviewed_by_platform=$2,
      review_reason='Revisión independiente anterior176',version=version+1 WHERE id=$1`,[link,randomUUID()]);
   }
   state.push({tenant:f.tenantId,source:represented&&!history?'UNFIXED':'DIRECT',tax,loan,fixture:f,linkBody});
  }
  writeFileSync(statePath,JSON.stringify(state),{mode:0o600});
  await (await import('../../src/core/database/database.js')).pool.end();
  console.log('PASS:176 synthetic closed loans, individual, direct company, clean approved link and incompatible approved link prepared');
 }else{
  const state=JSON.parse(readFileSync(statePath,'utf8')) as Legacy[];
  for(const expected of state){
   await context(expected.tenant);
   const v=(await client.query('SELECT * FROM financial_operator_current_177($1)',[expected.tenant])).rows[0];
   if(expected.source==='UNFIXED'){
    assert.equal(v,undefined,'approval176 is preserved but does not silently expand financial powers');
    await assert.rejects(client.query('SELECT financial_operator_pin_177($1)',[expected.tenant]),/FINANCIAL_OPERATOR_REVIEW_REQUIRED/);
   }else{assert.equal(v.source,expected.source);assert.equal(v.tax_id,expected.tax);assert.equal(v.version,1);}
   if(expected.loan){
    const loan=(await client.query('SELECT status,operator_identity_snapshot FROM loans WHERE id=$1',[expected.loan])).rows[0];
    assert.equal(loan.status,'CANCELED');assert.equal(loan.operator_identity_snapshot,null,'no historical financial row is rewritten');
    assert.equal(v.origin,'HISTORICAL');
   }
   if(expected.source==='UNFIXED'){
    assert.equal((await client.query("SELECT account_class_authorized_161($1,'DEPOSIT_TAKING') AS allowed",[expected.tenant])).rows[0].allowed,false,'approval never enables savings');
   }
  }
  const service=await import('../../src/modules/accounts/account-enablement.service.js');
  for(const old of state.filter(x=>x.linkBody)){
   const request=fakeRequest(old.fixture,old.fixture.ownerId,{role:'OWNER',permissions:['*'],body:{...old.linkBody,password:legacyPassword}}) as unknown as Request;
   const replay=await withBranch(old.fixture,()=>service.requestInstitutionLink(request));assert.equal(replay.replayed,true,'176 idempotency intent survives nullable177 fields and new terms');
  }
  await (await import('../../src/core/database/database.js')).pool.end();
  console.log('PASS:177 preserves closed obligations, requires current operator scope and replays original176 requests without granting new powers');
 }
}finally{await client.end();}
