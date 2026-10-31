/*
 * Siembra un estado 179 real para el upgrade 179→180 (elegibilidad de ahorro).
 * Se ejecuta con el código del commit 179 fijado por
 * deployment/tests/upgrade-179-180-savings-eligibility.test.sh, nunca con el código
 * actual ni contra una base persistente. Usa los servicios reales de habilitación,
 * apertura y depósito; escribe en argv[2] los tenants sembrados.
 */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {writeFileSync} from 'node:fs';
import type {Request} from 'express';

assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE,'1','Solo bases desechables');
const output=process.argv[2];assert.ok(output,'Falta el archivo de salida');
const {default:pg}=await import('pg');
const admin=new pg.Client({connectionString:process.env.DATABASE_URL});await admin.connect();
const {pool,withTenant}=await import('../../src/core/database/database.js');
const {seedCashTenant,fakeRequest,withBranch}=await import('./cash-fixture.js');
const {seedAccountsUi}=await import('../fixtures/accounts-e2e-seed.js');
const {default:bcrypt}=await import('bcryptjs');
const service=await import('../../src/modules/accounts/account-enablement.service.js');
const accounts=await import('../../src/modules/accounts/accounts.service.js');
const identity=await import('../../src/modules/identity/identity.service.js');
const {ENABLEMENT_TERMS_VERSION}=await import('../../src/modules/accounts/account-enablement.rules.js');
const {createDeposit}=await import('../../src/modules/accounts/account-deposit.service.js');
const password='Synthetic-owner-only-179-00001';

async function fixture(label:string){
 const f=await seedCashTenant(admin,{label});
 await admin.query('UPDATE organizations SET legal_name=$2 WHERE id=$1',[f.tenantId,label]);
 await admin.query(`INSERT INTO subscriptions(tenant_id,plan_id,status,billing_authority) SELECT $1,id,'ACTIVE','LOCAL_LEGACY' FROM plans WHERE code='ADVANCED'`,[f.tenantId]);
 await admin.query('UPDATE tenant_policy_versions SET is_current=false WHERE tenant_id=$1',[f.tenantId]);
 const seed=await withTenant(f.tenantId,c=>seedAccountsUi(c as never,f.tenantId,f.ownerId));
 await admin.query('UPDATE organizations SET current_policy_version_id=(SELECT id FROM tenant_policy_versions WHERE tenant_id=$1 AND is_current) WHERE id=$1',[f.tenantId]);
 await admin.query('UPDATE users SET password_hash=$2 WHERE id=$1',[f.ownerId,await bcrypt.hash(password,4)]);
 const approver=(await admin.query('SELECT id FROM users WHERE username=$1',[seed.approver.username])).rows[0].id as string;
 const req=(body:unknown={},params:Record<string,string>={},actor=f.ownerId,headers:Record<string,string>={})=>{
  const r=fakeRequest(f,actor,{role:'OWNER',permissions:['*'],body,params}) as unknown as Request;r.get=((key:string)=>headers[key]) as Request['get'];return r;};
 const call=<T>(job:()=>Promise<T>)=>withBranch(f,job);
 for(const actor of [f.ownerId,approver])await call(()=>identity.submitDeclaration(req({statement:'NO_RELEVANT_RELATIONSHIPS'},{},actor)));
 return {f,seed,approver,req,call};
}
type Fx=Awaited<ReturnType<typeof fixture>>;
async function declare(x:Fx){
 const v=await x.call(()=>service.enablementOverview(x.req()));
 const headers={'X-Document-Kind':'LEGAL_BASIS','X-Document-Reference':'Synthetic legal evidence 179','X-Upload-Key':randomUUID(),'X-File-Name':'legal.pdf','Content-Type':'application/pdf'};
 const doc=await x.call(()=>service.uploadEnablementDocument(x.req(Buffer.from('%PDF-1.4\n%%EOF'),{},x.f.ownerId,headers)));
 const type=v.types.find(y=>y.code==='SAVINGS_DEMAND')!;
 return x.call(()=>service.saveEnablement(x.req({identityFingerprint:v.identityFingerprint,action:'ENABLED',expectedVersion:type.version,
  institutionKind:'SUPERVISED_DEPOSIT',country:'DO',legalReference:'Resolution synthetic 179',authority:'Synthetic authority',fiscalMode:'NON_REMUNERATED',
  validFrom:v.institution.today,validUntil:null,documentIds:[doc.id],termsVersion:ENABLEMENT_TERMS_VERSION,accepted:true,identityConfirmed:true,
  reason:'Synthetic legal declaration 179',idempotencyKey:randomUUID(),password},{productType:'SAVINGS_DEMAND'}))) as Promise<{id:string}>;
}

try{
 // A: declarada y con una cuenta viva con saldo → transición histórica.
 const a=await fixture('Upgrade legacy A');const declA=await declare(a);
 const product=await a.call(()=>accounts.createProduct(a.req({code:'AHO-179',productType:'SAVINGS_DEMAND',version:{name:'Ahorro 179',changeReason:'Producto sintético',requiresIdentityDocument:false,dualControlThreshold:'1000.00'}}))) as {id:string};
 const requested=await a.call(()=>accounts.requestAccount(a.req({productId:product.id,clientId:a.seed.clientId,idempotencyKey:randomUUID()}))) as {body:{id:string;version:number}};
 const account=await a.call(()=>accounts.approveAccount(a.req({version:requested.body.version,reason:'Aprobación independiente'},{accountId:requested.body.id},a.approver))) as unknown as {id:string};
 const note=(await admin.query("SELECT id FROM currency_denominations WHERE currency='DOP' AND face_value=100")).rows[0].id;
 await a.call(()=>createDeposit(a.req({amount:'300.00',depositorClientId:a.seed.clientId,receivedLines:[{denominationId:note,quantity:3}],idempotencyKey:randomUUID()},{accountId:account.id})));
 // B: declarada, sin cuentas → debe solicitar revisión de AlgoCrédito Admin.
 const b=await fixture('Upgrade legacy B');const declB=await declare(b);
 // C: sin base jurídica.
 const c=await fixture('Upgrade legacy C');
 for(const [x,label] of [[a,'A'],[b,'B']] as const)
  assert.equal((await withTenant(x.f.tenantId,s=>s.query("SELECT account_class_authorized_161($1,'DEPOSIT_TAKING') AS ok",[x.f.tenantId]))).rows[0].ok,true,`179 autoriza ${label}`);
 writeFileSync(output,JSON.stringify({a:a.f.tenantId,b:b.f.tenantId,c:c.f.tenantId,declarationA:declA.id,declarationB:declB.id,accountA:account.id}));
 console.log('SEED179 PASS: A con cuenta, B sin cuentas, C sin base');
}finally{await pool.end();await admin.end();}
