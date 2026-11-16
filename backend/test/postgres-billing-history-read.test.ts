import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {pool,withTenant} from '../src/core/database/database.js';
import {config} from '../src/core/config/environment.js';
import {readPaymentMirrors} from '../src/modules/subscriptions/algoback/algoback-provisioning.repository.js';
import {AlgoBackClient} from '../src/modules/subscriptions/algoback/algoback.client.js';
import {AlgoBackProvisioningService} from '../src/modules/subscriptions/algoback/algoback-provisioning.service.js';

test('billing history read projection: bounded pages, filters, incomplete cache and RLS',{skip:process.env.RUN_POSTGRES_TESTS!=='1'},async t=>{
  assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE,'1');
  assert.ok(['/billing_e2e_test','/algocredito_test'].includes(new URL(process.env.DATABASE_URL!).pathname));
  const role=await pool.query('SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user');
  assert.deepEqual(role.rows,[{rolsuper:false,rolbypassrls:false}]);t.after(()=>pool.end());
  config.SUBSCRIPTION_BILLING_AUTHORITY='ALGOBACK';
  const tenant=randomUUID();let link='';
  await withTenant(tenant,async sql=>{
    await sql.query("INSERT INTO organizations(id,name,slug,contact_email) VALUES($1,'History read',$2,'read@example.test')",[tenant,`history-${tenant}`]);
    const subscription=await sql.query("INSERT INTO subscriptions(tenant_id,plan_id,status,billing_authority) SELECT $1,id,'TRIALING','ALGOBACK' FROM plans WHERE code='TRIAL' RETURNING id",[tenant]);
    const target=await sql.query("INSERT INTO algoback_tenant_links(tenant_id,algoback_tenant_id,external_reference,provisioning_status) VALUES($1,690001,$1,'READY') RETURNING id",[tenant]);
    link=(await sql.query("INSERT INTO algoback_subscription_links(tenant_id,tenant_link_id,subscription_id,external_reference,algoback_subscription_id,requested_plan,requested_cycle,provisioning_status) VALUES($1,$2,$3,$3,690002,'esencial','mensual','READY') RETURNING id",[tenant,target.rows[0].id,subscription.rows[0].id])).rows[0].id;
    await sql.query(`INSERT INTO saas_billing_payment_mirrors(tenant_id,subscription_link_id,external_payment_id,paid_at,amount,currency,external_status,payment_method,encf)
      SELECT $1,$2,700000+n,'2026-01-01T00:00:00Z'::timestamptz+n*interval '1 minute',12,'USD',CASE WHEN n%2=0 THEN 'completado' ELSE 'fallido' END,'tarjeta', 'E'||n FROM generate_series(1,5000)n`,[tenant,link]);
  });
  await t.test('5000 rows stay on server; stable newest-first pages',async()=>{
    const first=await withTenant(tenant,sql=>readPaymentMirrors(sql,{tenantId:tenant,page:1,limit:25}));
    const last=await withTenant(tenant,sql=>readPaymentMirrors(sql,{tenantId:tenant,page:200,limit:25}));
    assert.equal(first.total,5000);assert.equal(first.items.length,25);assert.equal(first.items[0].paymentId,705000);
    assert.equal(last.items.length,25);assert.equal(last.items.at(-1).paymentId,700001);
  });
  await t.test('search/state/method/date filters and literal wildcard safety are server-side',async()=>{
    const result=await withTenant(tenant,sql=>readPaymentMirrors(sql,{tenantId:tenant,page:1,limit:25,q:'E5000',status:'completado',method:'tarj',desde:'2026-01-01',hasta:'2026-01-05'}));
    assert.equal(result.total,1);assert.equal(result.items[0].paymentId,705000);
    const escaped=await withTenant(tenant,sql=>readPaymentMirrors(sql,{tenantId:tenant,page:1,limit:25,q:'%'}));assert.equal(escaped.total,0);
    const day=await withTenant(tenant,sql=>readPaymentMirrors(sql,{tenantId:tenant,page:1,limit:25,hasta:'2025-12-31'}));assert.equal(day.total,239);
    await withTenant(tenant,sql=>sql.query("UPDATE saas_billing_payment_mirrors SET payment_method='AZUL' WHERE tenant_id=$1 AND external_payment_id=705000",[tenant]));
    const card=await withTenant(tenant,sql=>readPaymentMirrors(sql,{tenantId:tenant,page:1,limit:25,method:'Tarjeta',q:'E5000'}));assert.equal(card.total,1);
    const hidden=await withTenant(randomUUID(),sql=>readPaymentMirrors(sql,{tenantId:tenant,page:1,limit:25}));assert.equal(hidden.total,0);
  });
  await t.test('uncached remote page does not use a global mirror OFFSET or cached total',async()=>{
    let query='';const client=new AlgoBackClient({baseUrl:'https://never-contact.invalid',apiKey:'synthetic_history_key_0001',secret:'synthetic-history-secret-never-real-0001',timeoutMs:100,maxRetries:0,backoffMs:1},{log:()=>{},fetch:async url=>{
      query=new URL(String(url)).search;
      return Response.json({success:true,data:[{pago_id:900001,fecha:'2026-02-01T00:00:00Z',monto:12,moneda:'USD',estado:'completado'}],paginacion:{page:2,limit:25,total:10000}});
    }});
    const result=await new AlgoBackProvisioningService(client).payments(tenant,{page:2});
    assert.equal(query,'?page=2');assert.equal(result.total,10000);assert.equal(result.page,2);assert.equal(result.items.length,1);assert.equal(result.items[0].paymentId,900001);assert.equal(result.scope,'REMOTE_PAGE');
    query='no-external-call';const filtered=await new AlgoBackProvisioningService(client).payments(tenant,{page:1,q:'E5000'});
    assert.equal(filtered.total,1);assert.equal(filtered.scope,'CONFIRMED_MIRROR');assert.equal(query,'no-external-call');
  });
});
