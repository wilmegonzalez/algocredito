import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import type { PoolClient } from 'pg';
import { evaluatePlanResource } from '../src/modules/subscriptions/plan-limits.repository.js';
import { approvedBillingPayment } from './helpers/approved-billing-payment.js';
import { purgeTenant } from './helpers/purge-tenant.js';

const enabled=process.env.RUN_POSTGRES_TESTS==='1';

test('AlgoBack P1: catálogo, entitlement, RLS y límite concurrente real', {skip:!enabled}, async t => {
  const {pool,withTenant}=await import('../src/core/database/database.js');
  const catalog=await import('../src/modules/subscriptions/algoback/algoback-catalog.repository.js');
  const tenants=[randomUUID(),randomUUID()];
  const users=[randomUUID(),randomUUID()];
  // Identificadores remotos únicos por corrida. Valores fijos dejaban una
  // prueba interrumpida bloquear la siguiente por la unicidad global externa.
  const externalBase=Date.now()*1000+Math.floor(Math.random()*900);
  const plans=[
    {externalPlanCode:'esencial',name:'Esencial',currency:'USD',priceMonthly:12,priceYearly:120,priceYearlyPerMonth:10,
      maxUsers:2,maxClients:500,maxActiveLoans:500,maxBranches:1,maxLoanProducts:3,includedFeatures:['Crédito'],enabledModules:[]},
    {externalPlanCode:'profesional',name:'Profesional',currency:'USD',priceMonthly:24,priceYearly:240,priceYearlyPerMonth:20,
      maxUsers:8,maxClients:5000,maxActiveLoans:5000,maxBranches:5,maxLoanProducts:15,
      includedFeatures:['Operación'],enabledModules:['collections','portfolio','cash']},
    {externalPlanCode:'avanzado',name:'Avanzado',currency:'USD',priceMonthly:39,priceYearly:390,priceYearlyPerMonth:32.5,
      maxUsers:20,maxClients:15000,maxActiveLoans:15000,maxBranches:12,maxLoanProducts:40,
      includedFeatures:['Control'],enabledModules:['collections','portfolio','cash','accounting','employees','payroll']},
    {externalPlanCode:'empresarial',name:'Empresarial',currency:'USD',priceMonthly:69,priceYearly:690,priceYearlyPerMonth:57.5,
      maxUsers:null,maxClients:null,maxActiveLoans:null,maxBranches:null,maxLoanProducts:null,
      includedFeatures:['Escala'],enabledModules:['collections','portfolio','cash','accounting','employees','payroll']}
  ] as const;
  const query=<T>(tenant:string,work:(client:PoolClient)=>Promise<T>)=>withTenant(tenant,work);
  t.after(async()=>{
    const cleanup=await pool.connect();
    try {
      for (const tenant of tenants) await purgeTenant(cleanup,tenant);
      await cleanup.query('DELETE FROM users WHERE id=ANY($1::uuid[])',[users]);
    } finally { cleanup.release(); await pool.end(); }
  });

  const lease=randomUUID();
  assert.equal(await catalog.acquireCatalogLease(lease,30_000),true);
  await catalog.saveCatalog({owner:lease,fingerprint:'a'.repeat(64),plans});
  const projected=await catalog.readCatalogPlans();
  assert.deepEqual(projected.map(plan=>plan.externalPlanCode),
    ['esencial','profesional','avanzado','empresarial']);

  await t.test('una sincronización fallida conserva el último catálogo válido',async()=>{
    await pool.query(`UPDATE algoback_plan_catalog_state
      SET last_success_at=CURRENT_TIMESTAMP-interval '8 hours' WHERE singleton=true`);
    const {AlgoBackCatalogService}=await import(
      '../src/modules/subscriptions/algoback/algoback-catalog.service.js'
    );
    const offline=new AlgoBackCatalogService({
      request:async()=>{ throw new Error('offline'); }
    } as never);
    const fallback=await offline.get();
    assert.equal(fallback.freshness,'STALE');
    assert.equal(fallback.plans.length,4);
    const persisted=await catalog.readCatalogPlans();
    assert.equal(persisted.length,4);
  });

  await t.test('el lease impide dos sincronizaciones concurrentes',async()=>{
    const owners=[randomUUID(),randomUUID()];
    const acquired=await Promise.all(owners.map(owner=>catalog.acquireCatalogLease(owner,30_000)));
    assert.equal(acquired.filter(Boolean).length,1);
    await catalog.recordCatalogFailure(owners[acquired.indexOf(true)]!,'TEST_RELEASE');
  });

  for (let index=0;index<tenants.length;index+=1) {
    const tenant=tenants[index]!; const user=users[index]!;
    const identity=await query(tenant,async sql=>{
      await sql.query(`INSERT INTO organizations(id,name,slug,currency,timezone)
        VALUES($1,'P1 entitlement',$2,'DOP','America/Santo_Domingo')`,[tenant,`p1-${tenant}`]);
      await sql.query(`INSERT INTO users(id,name,username,email,password_hash)
        VALUES($1,'P1 user',$2,$3,'test')`,[user,`p1-${user}`,`${user}@example.test`]);
      const roleId=randomUUID();
      await sql.query(`INSERT INTO roles(id,tenant_id,code,name,permissions,is_system,is_owner)
        VALUES($1,$2,'OWNER','Propietario',ARRAY['*']::text[],true,true)`,[roleId,tenant]);
      await sql.query(`INSERT INTO memberships(id,tenant_id,user_id,role,role_id)
        VALUES($1,$2,$3,'OWNER',$4)`,[randomUUID(),tenant,user,roleId]);
      const subscription=await sql.query<{id:string}>(`INSERT INTO subscriptions(tenant_id,plan_id,status,billing_authority)
        SELECT $1,id,'ACTIVE','ALGOBACK' FROM plans WHERE code=$2 RETURNING id`,
      [tenant,index===0?'ESSENTIAL':'PROFESSIONAL']);
      const tenantLink=await sql.query<{id:string}>(`INSERT INTO algoback_tenant_links
        (tenant_id,algoback_tenant_id,external_reference,provisioning_status)
        VALUES($1,$2,$3,'LINKED') RETURNING id`,[tenant,externalBase+index,randomUUID()]);
      const subLink=await sql.query<{id:string}>(`INSERT INTO algoback_subscription_links
        (tenant_id,tenant_link_id,subscription_id,algoback_subscription_id,external_reference)
        VALUES($1,$2,$3,$4,$5) RETURNING id`,
      [tenant,tenantLink.rows[0]!.id,subscription.rows[0]!.id,externalBase+100+index,randomUUID()]);
      return {subscriptionId:subscription.rows[0]!.id,subscriptionLinkId:subLink.rows[0]!.id};
    });
    await approvedBillingPayment(tenant,identity.subscriptionLinkId,externalBase+200+index);
    await catalog.saveEntitlement({tenantId:tenant,subscriptionId:identity.subscriptionId,
      subscriptionLinkId:identity.subscriptionLinkId,externalSubscriptionId:externalBase+100+index,
      plan:projected[index]!,billingCycle:'mensual',externalStatus:'activa',
      nextBillingOn:'2026-10-01',correlationId:randomUUID()});
  }

  await t.test('RLS aísla snapshots y mapping es explícito',async()=>{
    const invisible=await query(tenants[1]!,sql=>sql.query(
      'SELECT id FROM subscription_entitlement_snapshots WHERE tenant_id=$1',[tenants[0]]));
    assert.equal(invisible.rowCount,0);
    assert.equal((await pool.query('SELECT id FROM subscription_entitlement_snapshots')).rowCount,0);
    const mapping=await pool.query(`SELECT p.code,m.external_plan_code FROM algoback_plan_mappings m
      JOIN plans p ON p.id=m.local_plan_id WHERE m.status='ACTIVE' ORDER BY p.price_monthly`);
    assert.deepEqual(mapping.rows.map(row=>[row.code,row.external_plan_code]),
      [['INTERNAL_FULL','internal_full'],['ESSENTIAL','esencial'],['PROFESSIONAL','profesional'],['ADVANCED','avanzado'],['ENTERPRISE','empresarial']]);
  });

  await t.test('los límites efectivos salen del snapshot, no del plan local',async()=>{
    const first=await query(tenants[0]!,sql=>evaluatePlanResource(sql,tenants[0]!,'BRANCHES'));
    assert.deepEqual({allowed:first.allowed,used:first.used,limit:first.limit},
      {allowed:false,used:1,limit:1});
    const second=await query(tenants[1]!,sql=>evaluatePlanResource(sql,tenants[1]!,'BRANCHES'));
    assert.deepEqual({allowed:second.allowed,used:second.used,limit:second.limit},
      {allowed:true,used:1,limit:5});
  });

  await t.test('max_users histórico local no puede contradecir el entitlement',async()=>{
    await pool.query("UPDATE plans SET max_users=1 WHERE code='ESSENTIAL'");
    try {
      const decision=await query(tenants[0]!,sql=>evaluatePlanResource(sql,tenants[0]!,'USERS'));
      assert.deepEqual({allowed:decision.allowed,used:decision.used,limit:decision.limit},
        {allowed:true,used:1,limit:2});
    } finally {
      await pool.query("UPDATE plans SET max_users=2 WHERE code='ESSENTIAL'");
    }
  });

  await t.test('el contrato de /subscription no filtra precio, cupos ni features del plan local',async()=>{
    const {refreshSubscriptionAccess}=await import(
      '../src/modules/subscriptions/subscription-policy.service.js'
    );
    const access=await query(tenants[1]!,sql=>refreshSubscriptionAccess(sql,tenants[1]!));
    assert.ok(access);
    assert.equal(access.priceMonthly,24);
    assert.equal(access.priceYearly,240);
    assert.equal(access.maxUsers,8);
    assert.equal(access.maxClients,5000);
    assert.equal(access.maxActiveLoans,5000);
    assert.equal(access.maxBranches,5);
    assert.equal(access.maxLoanProducts,15);
    assert.deepEqual(access.includedModules,['collections','portfolio','cash']);
    assert.deepEqual(access.features,['Operación']);
  });

  await t.test('el lock serializa dos altas que compiten por el último cupo',async()=>{
    await query(tenants[1]!,sql=>sql.query(`INSERT INTO branches
      (id,tenant_id,code,name,status,is_main,timezone,created_by)
      VALUES($1,$2,'SECUNDARIA','Secundaria','ACTIVE',false,'America/Santo_Domingo',$3)`,
    [randomUUID(),tenants[1],users[1]]));
    for (const code of ['TERCERA','CUARTA']) await query(tenants[1]!,sql=>sql.query(`INSERT INTO branches
      (id,tenant_id,code,name,status,is_main,timezone,created_by)
      VALUES($1,$2,$3,$3,'ACTIVE',false,'America/Santo_Domingo',$4)`,
    [randomUUID(),tenants[1],code,users[1]]));
    const first=await pool.connect(); const second=await pool.connect();
    try {
      for (const client of [first,second]) {
        await client.query('BEGIN');
        await client.query("SELECT set_config('app.tenant_id',$1,true)",[tenants[1]]);
      }
      assert.equal((await evaluatePlanResource(first,tenants[1]!,'BRANCHES')).allowed,true);
      let finished=false;
      const waiting=evaluatePlanResource(second,tenants[1]!,'BRANCHES').then(value=>{finished=true;return value;});
      await new Promise(resolve=>setTimeout(resolve,100));
      assert.equal(finished,false);
      await first.query(`INSERT INTO branches(id,tenant_id,code,name,status,is_main,timezone,created_by)
        VALUES($1,$2,'QUINTA','Quinta','ACTIVE',false,'America/Santo_Domingo',$3)`,
      [randomUUID(),tenants[1],users[1]]);
      await first.query('COMMIT');
      assert.equal((await waiting).allowed,false);
      await second.query('ROLLBACK');
    } finally { first.release(); second.release(); }
  });
});
