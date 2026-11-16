import assert from 'node:assert/strict';
import test from 'node:test';
import { includesCustomerAccounts } from '../src/shared/entitlements.contract.js';
import { accountLicenseLimit } from '../src/modules/accounts/account-capacity.service.js';
import { isAccountExitRequest } from '../src/modules/accounts/account-license.js';
test('savings: only the canonical Enterprise code; customer limits never set account capacity',()=>{
 for(const planCode of ['ESSENTIAL','PROFESSIONAL','ADVANCED','ENTERPRISE','TRIAL','Empresarial','empresarial','unknown']) {
  const e={source:'ALGOBACK_SUBSCRIPTION' as const,planCode};
  assert.equal(includesCustomerAccounts(e),planCode==='ENTERPRISE');
  assert.equal(accountLicenseLimit(e,true),planCode==='ENTERPRISE'?null:0);
  assert.equal(accountLicenseLimit(e,false),0);
 }
 assert.equal(includesCustomerAccounts({source:'UNAVAILABLE',planCode:'ENTERPRISE'}),false);
 assert.equal(includesCustomerAccounts({source:'ON_PREMISES',planCode:null}),true);
 assert.equal(includesCustomerAccounts({source:'ALGOBACK_SUBSCRIPTION',planCode:'INTERNAL_FULL'}),true);
});
test('exit permits historical reads and fund returns but denies new financial activity',()=>{
 for(const path of ['/accounts/a/withdrawals','/accounts/a/closings','/accounts/closings/a/complete','/accounts/a/statements','/accounts/transfers/a/reversals','/accounts/bank-deposits/a/return','/accounts/autodebit/mandates/a/revoke','/accounts/a/holds/h/release'])assert.equal(isAccountExitRequest('POST',path),true,path);
 for(const path of ['/accounts','/accounts/a/approve','/accounts/a/deposits','/accounts/a/transfers','/accounts/a/loan-payments','/accounts/bank-deposits/a/confirm','/accounts/autodebit/exceptions/a/retry','/accounts/autodebit/mandates/a/reactivate','/accounts/operations/a/execute','/accounts/products']) assert.equal(isAccountExitRequest('POST',path),false,path);
 assert.equal(isAccountExitRequest('GET','/accounts/a/movements'),true);
 assert.equal(isAccountExitRequest('PUT','/accounts/products'),false);
});

test('HTTP license guard: tenant from auth, direct requests blocked and exit controls preserved', async()=>{
 const {repository}=await import('../src/core/database/repository.js');
 const {requireAccountLicense}=await import('../src/modules/accounts/account-license.js');
 const original=repository.withTenant;const seen:string[]=[];
 repository.withTenant=(async(tenant:string,work:any)=>{seen.push(tenant);return work({query:async()=>({rowCount:0,rows:[]})});}) as typeof original;
 try {
  for(const planCode of ['ESSENTIAL','PROFESSIONAL','ADVANCED','ENTERPRISE']){
   for(const path of ['/accounts','/accounts/a/deposits','/accounts/a/transfers','/accounts/autodebit/exceptions/a/retry']){
    let next=false,status=0;
    const req={method:'POST',path,auth:{tenantId:'tenant-A'},body:{tenantId:'tenant-B'}};
    const res={locals:{effectiveEntitlements:{source:'ALGOBACK_SUBSCRIPTION',planCode,canWrite:true,limits:{clients:null}}},status:(s:number)=>{status=s;return res;},json:()=>res};
    await requireAccountLicense(req as any,res as any,()=>{next=true;});
    assert.equal(next,planCode==='ENTERPRISE',path+planCode);assert.equal(status,planCode==='ENTERPRISE'?0:403);
   }
  }
  assert.ok(seen.every(tenant=>tenant==='tenant-A'));
 }finally{repository.withTenant=original;}
});

test('expiry grants only explicit exit purposes, never new activity or unavailable authority',async()=>{
 const {commercialAccess}=await import('../src/modules/accounts/account-gates.js');
 const base={source:'ALGOBACK_SUBSCRIPTION',planCode:'ENTERPRISE',canWrite:false,readOnlyReason:'PERIOD_EXPIRED',limits:{clients:1}} as any;
 assert.equal(commercialAccess(base).available,false);
 for(const purpose of ['RETURN','REVERSAL','CLOSURE','DOCUMENT','RELEASE'] as const)assert.equal(commercialAccess(base,purpose).available,true,purpose);
 assert.equal(commercialAccess({...base,source:'UNAVAILABLE'},'RETURN').available,false);
 assert.equal(commercialAccess({...base,readOnlyReason:'ENTITLEMENT_UNAVAILABLE'},'RETURN').available,false);
 assert.equal(commercialAccess({...base,planCode:'UNKNOWN'},'RETURN').available,false);
 assert.equal(commercialAccess({...base,planCode:'ESSENTIAL',canWrite:true},'MEMBERSHIP').available,true,'afiliación no se confunde con abrir una cuenta');
 assert.equal(commercialAccess({...base,planCode:'ESSENTIAL',canWrite:true}).available,false);
});
test('generic operation exit classification verifies stored kind and tenant, not browser claims',async()=>{
 const {accountExitRequestAllowed}=await import('../src/modules/accounts/account-license.js');
 const id='f87d1f4e-6f1a-4e24-9988-179628e3359b';let sql='';let values:unknown[]=[];
 const c={query:async(q:string,v:unknown[])=>{sql=q;values=v;return {rowCount:1};}} as any;
 assert.equal(await accountExitRequestAllowed(c,'tenant-A',{method:'POST',path:`/accounts/operations/${id}/execute`,body:{tenantId:'tenant-B',kind:'DEPOSIT_REVERSAL'}} as any),true);
 assert.deepEqual(values,['tenant-A',id]);assert.ok(sql.includes("kind IN ('DEPOSIT_REVERSAL','WITHDRAWAL_REVERSAL')"));
 assert.equal(await accountExitRequestAllowed({query:async()=>({rowCount:0})} as any,'tenant-A',{method:'POST',path:`/accounts/operations/${id}/execute`,body:{kind:'DEPOSIT_REVERSAL'}} as any),false);
 for(const path of [`/accounts/${id}/deposits`,`/accounts/${id}/transfers`,`/accounts/${id}/approve`,`/accounts/autodebit/exceptions/${id}/retry`])assert.equal(await accountExitRequestAllowed(c,'tenant-A',{method:'POST',path,body:{}} as any),false,path);
 assert.equal(await accountExitRequestAllowed(c,'tenant-A',{method:'POST',path:`/accounts/${id}/operations`,body:{kind:'DEPOSIT_APPROVAL'}} as any),false);
});
