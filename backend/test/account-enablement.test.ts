import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {declarationState,enablementSchema,ENABLEMENT_TERMS_VERSION} from '../src/modules/accounts/account-enablement.rules.js';
const input={identityFingerprint:'a'.repeat(64),action:'ENABLED',expectedVersion:0,institutionKind:'SUPERVISED_DEPOSIT',country:'DO',legalReference:'Legal scope',authority:'Relevant authority',fiscalMode:'NON_REMUNERATED',validFrom:'2026-10-24',validUntil:null,documentIds:['11111111-1111-4111-8111-111111111111'],termsVersion:ENABLEMENT_TERMS_VERSION,accepted:true,identityConfirmed:true,reason:'Actual legal scope',idempotencyKey:'22222222-2222-4222-8222-222222222222',password:'not-logged'};
test('3D: acceptance, identity, legal evidence and admissible institution are explicit',()=>{
 assert.ok(enablementSchema.safeParse(input).success);
 for(const patch of [{accepted:false},{identityConfirmed:false},{documentIds:[]},{institutionKind:'CREDIT_ONLY'},{institutionKind:'OTHER'},{termsVersion:'old'},{country:'XX'}])assert.equal(enablementSchema.safeParse({...input,...patch}).success,false);
});
test('3D: safe drafts do not silently enable and dates/evidence cannot be malformed',()=>{
 assert.ok(enablementSchema.safeParse({...input,action:'DRAFT',accepted:false,identityConfirmed:false,documentIds:[],institutionKind:'OTHER'}).success);
 for(const patch of [{validFrom:'2026-02-31'},{validUntil:'2026-01-01'},{documentIds:[input.documentIds[0],input.documentIds[0]]}])assert.equal(enablementSchema.safeParse({...input,...patch}).success,false);
});
test('3D: effective states do not claim government approval',()=>{
 assert.equal(declarationState(null,'2026-10-24'),'NOT_ENABLED');
 assert.equal(declarationState({action:'SUSPENDED',valid_from:'2026-01-01',valid_until:null},'2026-10-24'),'SUSPENDED');
 assert.equal(declarationState({action:'ENABLED',valid_from:'2026-01-01',valid_until:'2026-10-23'},'2026-10-24'),'EXPIRED');
 assert.equal(declarationState({action:'ENABLED',valid_from:'2026-01-01',valid_until:null},'2026-10-24'),'DECLARED_ENABLED');
});
test('3D: SQL changes only the expressly authorized withdrawal admission predicate',()=>{
 const read=(name:string)=>readFileSync(new URL('../../database/'+name,import.meta.url),'utf8');
 const before=read('algocredito_upgrade_164_customer_accounts_withdrawals.sql');
 const after=read('algocredito_upgrade_174_account_type_owner_declarations.sql');
 const extract=(sql:string,name:string)=>{
  const start=sql.indexOf('CREATE OR REPLACE FUNCTION '+name+'(');assert.ok(start>=0,name);
  const end=sql.indexOf('$$;',start);assert.ok(end>start);
  return sql.slice(start,end).replace(/--[^\n]*/g,'').replace(/\s+/g,' ').trim();
 };
 const old=extract(before,'customer_account_withdrawal_actor_check_164');
 const current=extract(after,'customer_account_withdrawal_actor_check_164');
 assert.equal(current,old.replace('public.account_class_authorized_161(p_tenant, account.regulatory_class)','public.account_return_allowed_174(p_tenant, p_account)'));
 assert.doesNotMatch(after,/CREATE (?:OR REPLACE )?FUNCTION customer_account_interest_(?:gross|daily)_173/);
 assert.doesNotMatch(after,/(?:UPDATE|DELETE FROM) (?:payments|payment_allocations|installments|loans|customer_account_movements|accounting_journal_entries)\b/i);
});
test('3D: legacy signed authorization predicate remains unchanged under its new name',()=>{
 const read=(name:string)=>readFileSync(new URL('../../database/'+name,import.meta.url),'utf8');
 const body=(source:string,name:string)=>{
  const start=source.indexOf('CREATE OR REPLACE FUNCTION '+name+'(');assert.ok(start>=0);
  const end=source.indexOf('$$;',start);return source.slice(start,end).replace(name,'authorization_predicate').replace(/\s+/g,' ').trim();
 };
 assert.equal(body(read('algocredito_upgrade_174_account_type_owner_declarations.sql'),'account_signed_class_authorized_174'),body(read('algocredito_upgrade_161_customer_accounts_security.sql'),'account_class_authorized_161'));
});
