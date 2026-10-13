import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import express from 'express';
import { config } from '../src/core/config/environment.js';
import { pool,withTenant } from '../src/core/database/database.js';
import { AlgoBackProvisioningService } from '../src/modules/subscriptions/algoback/algoback-provisioning.service.js';
import { refreshSubscriptionAccess } from '../src/modules/subscriptions/subscription-policy.service.js';
import { evaluatePlanResource } from '../src/modules/subscriptions/plan-limits.repository.js';
import { recommendedExternalPlan } from '../src/modules/subscriptions/algoback/algoback-catalog.repository.js';
import { getEffectiveEntitlements } from '../src/modules/subscriptions/effective-entitlements.service.js';
import { assertFeature, assertLimit } from '../src/modules/subscriptions/effective-entitlements.policy.js';
import { FEATURE_KEYS } from '../src/shared/entitlements.contract.js';
import { blockModulesOutsidePlan } from '../src/modules/subscriptions/plan-modules.middleware.js';
import { internalPlatformRouter } from '../src/modules/internal-platform/internal-platform.routes.js';
import { hashInternalBody,signInternalRequest } from '../src/modules/internal-platform/internal-platform.signature.js';
import type { InternalPlatformRequest } from '../src/modules/internal-platform/internal-platform.types.js';
import { algoBackInternalFullCatalogFixture } from './fixtures/algoback-plans-contract.fixture.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import { approvedBillingPayment } from './helpers/approved-billing-payment.js';

test('plan interno: HTTP administrativo, suscripción real proyectada, guards, RLS y revocación',
  {skip:process.env.RUN_POSTGRES_TESTS!=='1'},async t=>{
  const tenant=randomUUID(),otherTenant=randomUUID(),actor=randomUUID();
  const externalTenant=Date.now(),externalSubscription=externalTenant+1;
  const originalFetch=globalThis.fetch;
  const secret=Buffer.alloc(32,7).toString('base64url');
  Object.assign(config,{SUBSCRIPTION_BILLING_AUTHORITY:'ALGOBACK',
    ALGOBACK_BILLING_API_BASE_URL:'https://never-contact.invalid',ALGOBACK_BILLING_API_KEY:'synthetic_test_key_145',
    ALGOBACK_BILLING_HMAC_SECRET:'synthetic_hmac_secret_for_tests_only_145',
    INTERNAL_PLATFORM_API_ENABLED:true,INTERNAL_PLATFORM_CLIENT_ID:'internal-full-test',
    INTERNAL_PLATFORM_CURRENT_KEY_ID:'test-key',INTERNAL_PLATFORM_CURRENT_SECRET:secret,
    INTERNAL_PLATFORM_CURRENT_SECRET_EXPIRES_AT:'2099-01-01T00:00:00Z'});
  let plan='internal_full',state='activa',remoteTenant=externalTenant,includePayments=true;
  const commands:string[]=[];
  globalThis.fetch=async(url,init)=>{
    const parsed=new URL(String(url));
    if(parsed.hostname!=='never-contact.invalid') return originalFetch(url,init);
    if(init?.method==='POST') {commands.push(parsed.pathname);throw new Error('unexpected remote mutation');}
    if(parsed.pathname==='/api/w/planes') return Response.json(algoBackInternalFullCatalogFixture());
    if(parsed.pathname===`/api/w/suscripciones/${externalSubscription}/pagos`) return Response.json({success:true,data:[],paginacion:{page:1,limit:25,total:0}});
    if(parsed.pathname===`/api/w/suscripciones/${externalSubscription}`) return Response.json({success:true,data:{
      suscripcion_id:externalSubscription,tenant_id:remoteTenant,plan,estado:state,ciclo:'mensual',
      monto:plan==='internal_full'?0:12,moneda:'USD',proximo_cobro:plan==='internal_full'?null:'2099-01-01',
      ...(includePayments?{pagos_recientes:[]}: {})}});
    throw new Error(`unexpected remote read ${parsed.pathname}`);
  };
  const app=express();
  app.use((req,res,next)=>{res.locals.requestId=randomUUID();next();});
  app.use(express.json({verify:(req,_res,buffer)=>{(req as InternalPlatformRequest).rawBody=Buffer.from(buffer);}}));
  app.use('/internal/platform',internalPlatformRouter);
  app.use((error:any,_req:any,res:express.Response,_next:any)=>res.status(error.status??500).json({code:error.code,message:error.message}));
  const server=app.listen(0,'127.0.0.1');
  await new Promise<void>(resolve=>server.once('listening',resolve));
  const address=server.address() as {port:number};const origin=`http://127.0.0.1:${address.port}`;
  t.after(async()=>{
    globalThis.fetch=originalFetch;
    await new Promise<void>(resolve=>server.close(()=>resolve()));
    if(process.env.APP_TEST_DISPOSABLE_DATABASE!=='1') {
      const sql=await pool.connect();
      try {await purgeTenant(sql,tenant);} finally {sql.release();}
    }
    await pool.end();
  });
  assert.deepEqual((await pool.query('SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user')).rows,
    [{rolsuper:false,rolbypassrls:false}]);
  await withTenant(tenant,async sql=>{
    await sql.query(`INSERT INTO organizations(id,name,slug,currency,timezone)
      VALUES($1,'Internal plan test',$2,'DOP','America/Santo_Domingo')`,[tenant,`internal-${tenant}`]);
    await sql.query(`INSERT INTO subscriptions(tenant_id,plan_id,status,billing_authority,trial_ends_at)
      SELECT $1,id,'TRIALING','ALGOBACK',now()+interval '7 days' FROM plans WHERE code='TRIAL'`,[tenant]);
    await sql.query(`INSERT INTO algoback_tenant_links(tenant_id,algoback_tenant_id,external_reference,provisioning_status)
      VALUES($1,$2,$1,'TENANT_CREATED')`,[tenant,externalTenant]);
  });
  const service=new AlgoBackProvisioningService();
  const internalId=(await pool.query("SELECT id FROM plans WHERE code='INTERNAL_FULL'")).rows[0].id;
  const essentialId=(await pool.query("SELECT id FROM plans WHERE code='ESSENTIAL'")).rows[0].id;
  const path=`/internal/platform/tenants/${tenant}/subscription/algoback-link`;
  const body=JSON.stringify({externalSubscriptionId:externalSubscription,reason:'Prueba interna autorizada'});
  const key=`internal-${randomUUID()}`;
  function signedHeaders() {
    const timestamp=String(Math.floor(Date.now()/1000)),nonce=randomUUID(),correlationId=randomUUID();
    const bodyHash=hashInternalBody(body);
    return {'Content-Type':'application/json','X-Internal-Client-Id':'internal-full-test','X-Internal-Key-Id':'test-key',
      'X-Internal-Timestamp':timestamp,'X-Internal-Nonce':nonce,'X-Correlation-Id':correlationId,
      'X-Platform-Actor-Id':actor,'Idempotency-Key':key,'X-Content-SHA256':bodyHash,
      'X-Internal-Signature':signInternalRequest(secret,{method:'POST',path,clientId:'internal-full-test',
        keyId:'test-key',timestamp,nonce,correlationId,actorId:actor,idempotencyKey:key,bodyHash})};
  }
  await t.test('cliente no puede contratar INTERNAL_FULL por ID ni crea un vínculo',async()=>{
    await assert.rejects(service.changePlan({tenantId:tenant,localPlanId:internalId,cycle:'MONTHLY',apply:'inmediato'}),
      (error:any)=>error.status===403&&error.code==='ALGOBACK_PLAN_ADMIN_ONLY');
    assert.equal((await withTenant(tenant,sql=>sql.query('SELECT id FROM algoback_subscription_links WHERE tenant_id=$1',[tenant]))).rowCount,0);
    assert.deepEqual(commands,[]);
  });
  await t.test('API interna rechaza credenciales de usuario y solicitudes sin firma',async()=>{
    const result=await originalFetch(origin+path,{method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer synthetic-user'},body});
    assert.equal(result.status,401);
  });
  await t.test('firma válida no autoriza vincular una suscripción de otro cliente',async()=>{
    remoteTenant=externalTenant+10;
    const result=await originalFetch(origin+path,{method:'POST',headers:signedHeaders(),body});
    assert.equal(result.status,409);assert.equal((await result.json() as any).code,'ALGOBACK_TENANT_IDENTITY_MISMATCH');
    remoteTenant=externalTenant;
  });
  await t.test('administrador firmado vincula sin tarjeta ni cargo y conserva idempotencia',async()=>{
    const result=await originalFetch(origin+path,{method:'POST',headers:signedHeaders(),body});
    const response=await result.json();assert.equal(result.status,200,JSON.stringify(response));
    const repeated=await originalFetch(origin+path,{method:'POST',headers:signedHeaders(),body});
    assert.equal(repeated.status,200);assert.equal(repeated.headers.get('Idempotent-Replayed'),'true');
    const audit=await withTenant(tenant,sql=>sql.query(`SELECT external_actor_id,reason FROM internal_platform_audit_log
      WHERE tenant_id=$1 AND action='PLATFORM_ALGOBACK_SUBSCRIPTION_LINKED' AND outcome='SUCCESS'`,[tenant]));
    assert.equal(audit.rowCount,1);assert.equal(audit.rows[0].external_actor_id,actor);
    assert.equal(audit.rows[0].reason,'Prueba interna autorizada');assert.deepEqual(commands,[]);
  });
  await t.test('mismo entitlement confirma seis módulos, cinco límites ilimitados y aislamiento',async()=>{
    const access=await withTenant(tenant,sql=>refreshSubscriptionAccess(sql,tenant));
    assert.equal(access.billingConfirmation,'CONFIRMED');assert.equal(access.canWrite,true);
    assert.equal(access.planCode,'INTERNAL_FULL');assert.deepEqual(access.planRestrictions.blockedModules,[]);
    for(const resource of ['CLIENTS','BRANCHES','USERS','LOAN_PRODUCTS'] as const) {
      const decision=await withTenant(tenant,sql=>evaluatePlanResource(sql,tenant,resource));
      assert.equal(decision.allowed,true);assert.equal(decision.limit,null);
    }
    assert.equal(access.maxActiveLoans,null);
    const canonical=await withTenant(tenant,sql=>getEffectiveEntitlements(sql,tenant));
    assert.equal(canonical.source,'ALGOBACK_SUBSCRIPTION');
    for(const key of FEATURE_KEYS) assertFeature(canonical,key);
    assertLimit(canonical,'activeLoans',100000);
    const recommended=await withTenant(tenant,sql=>recommendedExternalPlan(sql,{module:'accounting'}));
    assert.ok(recommended);assert.notEqual(recommended.code,'INTERNAL_FULL');
    const invisible=await withTenant(otherTenant,sql=>sql.query('SELECT id FROM subscription_entitlement_snapshots WHERE tenant_id=$1',[tenant]));
    assert.equal(invisible.rowCount,0);
    for(const module of ['accounting','payroll','employees','collections','portfolio','cash']) {
      let passed=false;
      await blockModulesOutsidePlan({auth:{tenantId:tenant},method:'POST',path:module==='portfolio'?'/portfolio-management':`/${module}`} as never,
        {status:()=>{throw new Error('module unexpectedly blocked');}} as never,
        (error?:any)=>{assert.equal(error,undefined);passed=true;});
      assert.equal(passed,true,module);
    }
    // Exercise freshness without mutating the immutable confirmed snapshot.
    const agePolicy={fresh:config.ALGOBACK_PLAN_CATALOG_FRESH_MS,max:config.ALGOBACK_ENTITLEMENT_MAX_AGE_MS};
    try {
      config.ALGOBACK_PLAN_CATALOG_FRESH_MS=0;config.ALGOBACK_ENTITLEMENT_MAX_AGE_MS=0;
      const expired=await withTenant(tenant,sql=>getEffectiveEntitlements(sql,tenant));
      assert.equal(expired.canWrite,false);assert.equal(expired.readOnlyReason,'ENTITLEMENT_UNAVAILABLE');
    } finally {
      config.ALGOBACK_PLAN_CATALOG_FRESH_MS=agePolicy.fresh;config.ALGOBACK_ENTITLEMENT_MAX_AGE_MS=agePolicy.max;
    }
  });
  await t.test('estado interno rechaza comandos comerciales directos y no requiere tarjeta en billing',async()=>{
    for(const command of [()=>service.changePlan({tenantId:tenant,localPlanId:essentialId,cycle:'MONTHLY',apply:'inmediato'}),
      ()=>service.changeState({tenantId:tenant,action:'cancelar',reason:'client request'}),
      ()=>service.changeState({tenantId:tenant,action:'activar',reason:'client request'}),
      ()=>service.chargeFirstSubscription({tenantId:tenant,operationId:randomUUID()})]) {
      await assert.rejects(command(),(error:any)=>error.code==='ALGOBACK_PLAN_ADMIN_ONLY');
    }
    const billing=await service.billing(tenant);assert.equal(billing.billingMode,'INTERNAL');assert.equal(billing.canChargeNow,false);
    assert.equal(billing.nextBillingOn,null);assert.deepEqual(commands,[]);
  });
  await t.test('PostgreSQL rechaza oferta pública, producto de tienda y suscripción falsa local',async()=>{
    await assert.rejects(pool.query("UPDATE plans SET is_listed=true WHERE code='INTERNAL_FULL'"),{code:'23514'});
    await assert.rejects(pool.query(`INSERT INTO plan_store_products(plan_id,platform,product_id,billing_cycle)
      VALUES($1,'GOOGLE_PLAY','internal-test','MONTHLY')`,[internalId]),{code:'23514'});
    await assert.rejects(withTenant(tenant,sql=>sql.query(`UPDATE subscriptions SET plan_id=$2,billing_authority='LOCAL' WHERE tenant_id=$1`,
      [tenant,internalId])),{code:'23514'});
  });
  await t.test('revocación y cambio remoto recuperan reglas normales sin privilegios persistentes',async()=>{
    state='cancelada';await service.syncSubscription(tenant);
    assert.equal((await withTenant(tenant,sql=>refreshSubscriptionAccess(sql,tenant))).canWrite,false);
    plan='esencial';state='activa';await service.syncSubscription(tenant);
    assert.equal((await withTenant(tenant,sql=>refreshSubscriptionAccess(sql,tenant))).canWrite,false,
      'A commercial subscription loses the free internal exemption until payment is confirmed');
    const commercialLink=(await withTenant(tenant,sql=>sql.query('SELECT id FROM algoback_subscription_links WHERE tenant_id=$1',[tenant]))).rows[0].id;
    await approvedBillingPayment(tenant,commercialLink,externalSubscription+1);
    const access=await withTenant(tenant,sql=>refreshSubscriptionAccess(sql,tenant));
    assert.equal(access.planCode,'ESSENTIAL');assert.equal(access.maxUsers,2);assert.equal(access.maxActiveLoans,500);
    assert.equal(access.includedModules.length,0);assert.equal((await service.billing(tenant)).billingMode,'COMMERCIAL');
    const history=await withTenant(tenant,sql=>sql.query(`SELECT metadata FROM audit_logs WHERE tenant_id=$1
      AND action='ALGOBACK_ENTITLEMENT_CONFIRMED' AND metadata->>'previousPlanCode'='internal_full'`,[tenant]));
    assert.ok(history.rowCount!>0);
    // El detalle sin historial también confirma un cambio administrativo a interno.
    includePayments=false;plan='internal_full';
    await withTenant(tenant,sql=>sql.query("UPDATE algoback_subscription_links SET provisioning_status='PAYMENT_SETUP_PENDING' WHERE tenant_id=$1",[tenant]));
    const restored=await service.billing(tenant);
    assert.equal(restored.billingMode,'INTERNAL');assert.equal(restored.provisioningStatus,'READY');
    assert.equal(restored.chargeStatus,null);
    assert.equal((await withTenant(tenant,sql=>refreshSubscriptionAccess(sql,tenant))).planCode,'INTERNAL_FULL');
  });
});
