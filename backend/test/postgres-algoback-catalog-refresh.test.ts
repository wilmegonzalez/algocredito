import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { algoBackPlansCurrentResponseFixture } from './fixtures/algoback-plans-contract.fixture.js';
import { purgeTenant } from './helpers/purge-tenant.js';

const enabled=process.env.RUN_POSTGRES_TESTS==='1';

/*
 * AlgoBack es la autoridad comercial del catálogo: un cambio de precio,
 * límites, nombre o módulos se acepta y sustituye al anterior sin desplegar
 * AlgoCrédito. Aquí se prueba contra PostgreSQL real el last-known-good con
 * TTL, el refresh explícito, que contratar/cambiar de plan confirma el
 * catálogo en el momento y que el catálogo de venta no concede entitlement.
 */
test('catálogo AlgoBack: TTL, refresh, last-known-good, contratación y entitlement', {skip:!enabled}, async t => {
  const {pool,withTenant}=await import('../src/core/database/database.js');
  const {config}=await import('../src/core/config/environment.js');
  const {AlgoBackCatalogService,AlgoBackEntitlementError}=await import(
    '../src/modules/subscriptions/algoback/algoback-catalog.service.js');
  const {AlgoBackProvisioningService}=await import(
    '../src/modules/subscriptions/algoback/algoback-provisioning.service.js');
  const {AlgoBackError}=await import('../src/modules/subscriptions/algoback/algoback.errors.js');
  const {responseSchemas}=await import('../src/modules/subscriptions/algoback/algoback.schemas.js');
  const catalog=await import('../src/modules/subscriptions/algoback/algoback-catalog.repository.js');
  const {refreshSubscriptionAccess}=await import('../src/modules/subscriptions/subscription-policy.service.js');

  /* Cliente falso con la misma validación de contrato que el real. */
  const remote={body:algoBackPlansCurrentResponseFixture() as any,offline:false};
  const remoteSubscriptions=new Map<number,number>();
  const calls:string[]=[];
  const client={request:async(input:{operation:string;externalId?:number})=>{
    calls.push(input.operation);
    // El guard comercial confirma la suscripción antes del catálogo de venta.
    // La falla inyectada aquí pertenece al catálogo, no al GET de estado.
    if (input.operation==='GET_SUBSCRIPTION' && remoteSubscriptions.has(input.externalId!)) {
      return responseSchemas.GET_SUBSCRIPTION.parse({success:true,data:{
        suscripcion_id:input.externalId,tenant_id:remoteSubscriptions.get(input.externalId!),
        plan:'esencial',ciclo:'mensual',estado:'activa',monto:12,moneda:'USD',
        proximo_cobro:'2099-01-01',tarjeta_recurrente:'Visa ****0747'}});
    }
    if(input.operation==='GET_PAYMENTS') return {success:true,data:[],paginacion:{page:1,limit:25,total:0}};
    if (remote.offline) throw new AlgoBackError('TRANSPORT','ALGOBACK_UNAVAILABLE',null,true);
    if (input.operation!=='GET_PLANS') throw new AlgoBackError('TRANSPORT','ALGOBACK_UNAVAILABLE',null,true);
    const parsed=responseSchemas.GET_PLANS.safeParse(remote.body);
    if (!parsed.success) throw new AlgoBackError('INVALID_RESPONSE','ALGOBACK_RESPONSE_INVALID');
    return parsed.data;
  }} as never;
  const service=new AlgoBackCatalogService(client);
  const expire=()=>pool.query(`UPDATE algoback_plan_catalog_state
    SET last_success_at=CURRENT_TIMESTAMP-make_interval(secs=>$1::int+5) WHERE singleton=true`,
  [config.ALGOBACK_CATALOG_TTL_SECONDS]);
  const esencial=(value:{plans:readonly {externalPlanCode:string}[]})=>
    value.plans.find(plan=>plan.externalPlanCode==='esencial') as any;
  const reset=async()=>{ remote.body=algoBackPlansCurrentResponseFixture(); remote.offline=false; };

  const original={
    authority:config.SUBSCRIPTION_BILLING_AUTHORITY,
    subscriptions:(config.DEPLOYMENT as {subscriptionsEnabled:boolean}).subscriptionsEnabled
  };
  config.SUBSCRIPTION_BILLING_AUTHORITY='ALGOBACK';
  (config.DEPLOYMENT as {subscriptionsEnabled:boolean}).subscriptionsEnabled=true;
  const tenants:string[]=[]; const users:string[]=[];
  t.after(async()=>{
    config.SUBSCRIPTION_BILLING_AUTHORITY=original.authority;
    (config.DEPLOYMENT as {subscriptionsEnabled:boolean}).subscriptionsEnabled=original.subscriptions;
    const cleanup=await pool.connect();
    try {
      for (const tenant of tenants) await purgeTenant(cleanup,tenant);
      if (users.length) await cleanup.query('DELETE FROM users WHERE id=ANY($1::uuid[])',[users]);
      // El catálogo es global: se deja el del contrato, como lo dejaría AlgoBack.
      await reset(); await service.get({forceRefresh:true});
    } finally { cleanup.release(); await pool.end(); }
  });

  await reset();
  const baseline=await service.get({forceRefresh:true});
  assert.equal(baseline.freshness,'FRESH');
  assert.equal(esencial(baseline).priceMonthly,12);

  await t.test('catálogo fresco se sirve de la base sin llamar a AlgoBack',async()=>{
    calls.length=0;
    const cached=await service.get();
    assert.deepEqual(calls,[]);
    assert.equal(cached.freshness,'FRESH');
    assert.equal(cached.fingerprint,baseline.fingerprint);
  });

  await t.test('catálogo vencido refresca y el nuevo sustituye al anterior (12 -> 10)',async()=>{
    remote.body.data[0]={...remote.body.data[0],nombre:'Esencial Plus',
      precios:{mensual:10,anual:96,equivalente_mensual_anual:8},precio_mensual:10,precio_anual_por_mes:8,
      limites:{...remote.body.data[0].limites,users:3},modulos:['cash']};
    await expire();
    calls.length=0;
    const refreshed=await service.get();
    assert.deepEqual(calls,['GET_PLANS']);
    assert.equal(refreshed.freshness,'FRESH');
    assert.notEqual(refreshed.fingerprint,baseline.fingerprint);
    const plan=esencial(refreshed);
    assert.deepEqual([plan.name,plan.priceMonthly,plan.priceYearly,plan.priceYearlyPerMonth,plan.maxUsers],
      ['Esencial Plus',10,96,8,3]);
    assert.deepEqual(plan.enabledModules,['cash']);
    // Persistido: la siguiente lectura sale de la base con el valor nuevo.
    calls.length=0;
    assert.equal(esencial(await service.get()).priceMonthly,10);
    assert.deepEqual(calls,[]);
    const state=await catalog.readCatalogState();
    assert.equal(state.catalogFingerprint,refreshed.fingerprint);
  });

  await t.test('fallo remoto conserva el último catálogo confirmado sin inventar datos',async()=>{
    const confirmed=await service.read();
    await expire();
    remote.offline=true;
    const fallback=await service.get();
    assert.equal(fallback.freshness,'STALE');
    assert.equal(esencial(fallback).priceMonthly,10);
    assert.equal(fallback.fingerprint,confirmed.fingerprint);
    await assert.rejects(service.get({requireFresh:true}),
      (error:unknown)=>error instanceof AlgoBackEntitlementError && error.code==='ALGOBACK_CATALOG_STALE');
    // Una respuesta incompatible tampoco sustituye al último válido.
    remote.offline=false;
    remote.body.data[1].modulos=['future-module'];
    const incompatible=await service.get();
    assert.equal(incompatible.fingerprint,confirmed.fingerprint);
    assert.equal((await catalog.readCatalogState()).lastErrorCode,'ALGOBACK_RESPONSE_INVALID');
  });

  await t.test('refresh explícito consulta AlgoBack aunque la caché siga fresca',async()=>{
    await reset();
    await service.get({forceRefresh:true});
    calls.length=0;
    remote.body.data[0]={...remote.body.data[0],precios:{mensual:11,anual:108,equivalente_mensual_anual:9},
      precio_mensual:11,precio_anual_por_mes:9};
    const refreshed=await service.get({forceRefresh:true});
    assert.deepEqual(calls,['GET_PLANS']);
    assert.equal(esencial(refreshed).priceMonthly,11);
    // Sin AlgoBack, el Reintentar sigue mostrando el último catálogo confirmado.
    remote.offline=true;
    assert.equal(esencial(await service.get({forceRefresh:true})).priceMonthly,11);
    // Pero una operación comercial no se conforma con la caché, aunque esté fresca.
    await assert.rejects(service.get({forceRefresh:true,requireFresh:true}),
      (error:unknown)=>error instanceof AlgoBackEntitlementError && error.code==='ALGOBACK_CATALOG_STALE');
  });

  await t.test('un refresh obligatorio se une a la sincronización en curso de otro proceso',async()=>{
    await reset();
    const other=randomUUID();
    assert.equal(await catalog.acquireCatalogLease(other,30_000),true);
    calls.length=0;
    const waiting=service.get({forceRefresh:true,requireFresh:true});
    await new Promise(resolve=>setTimeout(resolve,300));
    const {normalizeCatalog}=await import('../src/modules/subscriptions/algoback/algoback-catalog.mapper.js');
    const body=algoBackPlansCurrentResponseFixture();
    body.data[0]={...body.data[0],precios:{mensual:10,anual:96,equivalente_mensual_anual:8},
      precio_mensual:10,precio_anual_por_mes:8} as never;
    const normalized=normalizeCatalog(responseSchemas.GET_PLANS.parse(body).data);
    await catalog.saveCatalog({owner:other,fingerprint:normalized.fingerprint,plans:normalized.plans});
    const joined=await waiting;
    assert.deepEqual(calls,[]);
    assert.equal(joined.fingerprint,normalized.fingerprint);
    assert.equal(esencial(joined).priceMonthly,10);
  });

  const externalBase=Date.now()*1000+Math.floor(Math.random()*900);
  const tenantWithSubscription=async(index:number,linked:boolean)=>{
    const tenant=randomUUID(); const user=randomUUID();
    tenants.push(tenant); users.push(user);
    return withTenant(tenant,async sql=>{
      await sql.query(`INSERT INTO organizations(id,name,slug,currency,timezone)
        VALUES($1,'Catálogo AlgoBack',$2,'DOP','America/Santo_Domingo')`,[tenant,`catalogo-${tenant}`]);
      await sql.query(`INSERT INTO users(id,name,username,email,password_hash)
        VALUES($1,'Catálogo',$2,$3,'test')`,[user,`catalogo-${user}`,`${user}@example.test`]);
      const roleId=randomUUID();
      await sql.query(`INSERT INTO roles(id,tenant_id,code,name,permissions,is_system,is_owner)
        VALUES($1,$2,'OWNER','Propietario',ARRAY['*']::text[],true,true)`,[roleId,tenant]);
      await sql.query(`INSERT INTO memberships(id,tenant_id,user_id,role,role_id)
        VALUES($1,$2,$3,'OWNER',$4)`,[randomUUID(),tenant,user,roleId]);
      const subscription=await sql.query<{id:string}>(`INSERT INTO subscriptions(tenant_id,plan_id,status,billing_authority)
        SELECT $1,id,'ACTIVE','ALGOBACK' FROM plans WHERE code='ESSENTIAL' RETURNING id`,[tenant]);
      const tenantLink=await sql.query<{id:string}>(`INSERT INTO algoback_tenant_links
        (tenant_id,algoback_tenant_id,external_reference,provisioning_status)
        VALUES($1,$2,$3,'LINKED') RETURNING id`,[tenant,externalBase+index,randomUUID()]);
      if (!linked) return {tenant,subscriptionId:subscription.rows[0]!.id,subscriptionLinkId:null};
      const subLink=await sql.query<{id:string}>(`INSERT INTO algoback_subscription_links
        (tenant_id,tenant_link_id,subscription_id,algoback_subscription_id,external_reference)
        VALUES($1,$2,$3,$4,$5) RETURNING id`,
      [tenant,tenantLink.rows[0]!.id,subscription.rows[0]!.id,externalBase+100+index,randomUUID()]);
      remoteSubscriptions.set(externalBase+100+index,externalBase+index);
      return {tenant,subscriptionId:subscription.rows[0]!.id,subscriptionLinkId:subLink.rows[0]!.id};
    });
  };
  const professionalPlanId=async()=>(await pool.query<{id:string}>(
    `SELECT id FROM plans WHERE code='PROFESSIONAL'`)).rows[0]!.id;

  await t.test('contratar y cambiar de plan exigen catálogo confirmado en el momento',async()=>{
    await reset();
    await service.get({forceRefresh:true});
    assert.equal((await service.read()).freshness,'FRESH');
    const provisioning=new AlgoBackProvisioningService(client);
    const localPlanId=await professionalPlanId();
    const changing=await tenantWithSubscription(0,true);
    const creating=await tenantWithSubscription(1,false);
    remote.offline=true;
    for (const tenantId of [changing.tenant,creating.tenant]) {
      calls.length=0;
      await assert.rejects(
        provisioning.changePlan({tenantId,localPlanId,cycle:'MONTHLY',apply:'inmediato'}),
        (error:unknown)=>error instanceof AlgoBackEntitlementError && error.code==='ALGOBACK_CATALOG_STALE');
      // Se intentó confirmar el catálogo (aunque la caché estaba fresca) y no
      // se envió ningún comando comercial con información vieja.
      assert.deepEqual(calls,tenantId===changing.tenant
        ? ['GET_SUBSCRIPTION','GET_PAYMENTS','GET_PLANS'] : ['GET_PLANS']);
    }
  });

  await t.test('el catálogo de venta nunca concede módulos ni límites por sí mismo',async()=>{
    await reset();
    await service.get({forceRefresh:true});
    const identity=await tenantWithSubscription(2,true);
    const plan=esencial(await service.read());
    await catalog.saveEntitlement({tenantId:identity.tenant,subscriptionId:identity.subscriptionId,
      subscriptionLinkId:identity.subscriptionLinkId!,externalSubscriptionId:externalBase+102,
      plan,billingCycle:'mensual',externalStatus:'activa',nextBillingOn:'2099-01-01',correlationId:randomUUID()});
    // AlgoBack pasa contabilidad a Esencial y sube sus límites en el catálogo.
    remote.body.data[0]={...remote.body.data[0],modulos:['accounting'],
      limites:{...remote.body.data[0].limites,users:50}};
    const vendido=esencial(await service.get({forceRefresh:true}));
    assert.deepEqual(vendido.enabledModules,['accounting']);
    const access=await withTenant(identity.tenant,sql=>refreshSubscriptionAccess(sql,identity.tenant));
    assert.ok(access);
    assert.deepEqual(access.includedModules,[]);
    assert.equal(access.maxUsers,2);
  });

  await t.test('137: anual 100 con equivalente redondeado 8,33 se guarda en catálogo y entitlement',async()=>{
    await reset();
    remote.body.data[0]={...remote.body.data[0],precios:{mensual:10,anual:100,equivalente_mensual_anual:8.33},
      precio_mensual:10,precio_anual_por_mes:8.33};
    const refreshed=await service.get({forceRefresh:true,requireFresh:true});
    const plan=esencial(refreshed);
    assert.deepEqual([plan.priceMonthly,plan.priceYearly,plan.priceYearlyPerMonth],[10,100,8.33]);
    const identity=await tenantWithSubscription(3,true);
    const snapshot=await catalog.saveEntitlement({tenantId:identity.tenant,subscriptionId:identity.subscriptionId,
      subscriptionLinkId:identity.subscriptionLinkId!,externalSubscriptionId:externalBase+103,
      plan,billingCycle:'anual',externalStatus:'activa',nextBillingOn:'2099-01-01',correlationId:randomUUID()});
    assert.deepEqual([snapshot.priceYearly,snapshot.priceYearlyPerMonth],[100,8.33]);
    // La coherencia sigue en la base: ni anual ni equivalente arbitrarios.
    await assert.rejects(pool.query(`UPDATE algoback_plan_catalog SET price_yearly=101
      WHERE external_plan_code='esencial'`),/algoback_plan_catalog_price_yearly_137/);
  });
});
