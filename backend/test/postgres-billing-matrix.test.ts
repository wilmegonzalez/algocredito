import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { config } from '../src/core/config/environment.js';
import { pool, withTenant } from '../src/core/database/database.js';
import { AlgoBackClient } from '../src/modules/subscriptions/algoback/algoback.client.js';
import { AlgoBackProvisioningService } from '../src/modules/subscriptions/algoback/algoback-provisioning.service.js';
import { getEffectiveEntitlements } from '../src/modules/subscriptions/effective-entitlements.service.js';
import { algoBackPlansCurrentResponseFixture } from './fixtures/algoback-plans-contract.fixture.js';

test('billing matrix: #21 failures, TOCTOU and uncertain #2 never grant a subscription',
  { skip: process.env.RUN_POSTGRES_TESTS !== '1' }, async t => {
    assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1', 'Use el harness efímero, no una DB del operador.');
    config.SUBSCRIPTION_BILLING_AUTHORITY = 'ALGOBACK';
    t.after(() => pool.end());
    const role = await pool.query('SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user');
    assert.deepEqual(role.rows, [{ rolsuper: false, rolbypassrls: false }]);
    const planId = (await pool.query("SELECT id FROM plans WHERE code='ESSENTIAL'")).rows[0].id;
    const cases = [401, 403, 409, 402, 429, 500, 'timeout', 'malformed', 'expired', 'toctou', 'lost-create', 'wrong-plan', 'wrong-amount', 'wrong-cycle', 'backdated-response', 'changed-price', 'changed-method'] as const;
    let id = 81000;
    await t.test('read-only readiness checks canonical #21 without creating a subscription', async () => {
      const tenant=randomUUID(), externalId=++id;
      await withTenant(tenant,async sql=>{
        await sql.query(`INSERT INTO organizations(id,name,slug,contact_email)
          VALUES($1,'Readiness check',$2,'billing@example.test')`,[tenant,`billing-${tenant}`]);
        await sql.query(`INSERT INTO subscriptions(tenant_id,plan_id,status,billing_authority,trial_ends_at)
          SELECT $1,id,'TRIALING','ALGOBACK',now()+interval '14 days' FROM plans WHERE code='TRIAL'`,[tenant]);
        await sql.query(`INSERT INTO algoback_tenant_links(tenant_id,algoback_tenant_id,external_reference,provisioning_status)
          VALUES($1,$2,$1,'TENANT_CREATED')`,[tenant,externalId]);
      });
      for(const scenario of ['ready','expired','none','offline','wrong-tenant'] as const) {
        const calls:string[]=[];
        const client=new AlgoBackClient({baseUrl:'https://never-contact.invalid',apiKey:'synthetic_readiness_key_0001',
          secret:'synthetic-readiness-hmac-never-production-0001',timeoutMs:100,maxRetries:0,backoffMs:1}, {
          log:()=>{},fetch:async(url,init)=>{
            assert.equal(init?.method,'GET');calls.push(new URL(String(url)).pathname);
            if(scenario==='offline') return Response.json({success:false},{status:503});
            const hasCard=scenario!=='none';
            return Response.json({success:true,data:{tenant_id:scenario==='wrong-tenant'?externalId+1:externalId,
              tiene_tarjeta:hasCard,apta_para_cobro:hasCard&&scenario!=='expired',tarjetas_activas:hasCard?1:0,
              tarjeta:hasCard?{metodo_pago_id:31,marca:'visa',ultimos_4:'0747',texto:'Visa ****0747',
                vence:scenario==='expired'?'01/2000':'12/2099',vencida:scenario==='expired',predeterminada:true}:null}});
          }
        });
        const result=await new AlgoBackProvisioningService(client).billing(tenant,undefined,true,true);
        assert.deepEqual(result.paymentMethodCheck, {
          chargeable:scenario==='offline'||scenario==='wrong-tenant'?null:scenario==='ready',
          methodId:['ready','expired'].includes(scenario)?31:null
        });
        assert.deepEqual(calls,[`/api/w/clientes/${externalId}/metodo-pago`]);
        const rows=await withTenant(tenant,sql=>sql.query('SELECT id FROM algoback_operations WHERE tenant_id=$1',[tenant]));
        assert.equal(rows.rowCount,0,'A read must never create a billing command');
      }
    });
    for (const scenario of cases) await t.test(String(scenario), async () => {
      const tenant = randomUUID(), externalId = ++id;
      await withTenant(tenant, async sql => {
        await sql.query(`INSERT INTO organizations(id,name,slug,contact_email)
          VALUES($1,'Billing matrix',$2,'billing@example.test')`, [tenant, `billing-${tenant}`]);
        await sql.query(`INSERT INTO subscriptions(tenant_id,plan_id,status,billing_authority,trial_ends_at)
          SELECT $1,id,'TRIALING','ALGOBACK',now()+interval '14 days' FROM plans WHERE code='TRIAL'`, [tenant]);
        await sql.query(`INSERT INTO algoback_tenant_links(tenant_id,algoback_tenant_id,external_reference,provisioning_status)
          VALUES($1,$2,$1,'TENANT_CREATED')`, [tenant, externalId]);
      });
      const paths: string[] = [];
      const client = new AlgoBackClient({ baseUrl: 'https://never-contact.invalid', apiKey: 'synthetic_matrix_key_0001',
        secret: 'synthetic-matrix-hmac-never-production-0001', timeoutMs: 100, maxRetries: 0, backoffMs: 1 }, {
        log: () => {}, fetch: async (url, init) => {
          const path = new URL(String(url)).pathname; paths.push(path);
          if (path === '/api/w/planes') return Response.json(algoBackPlansCurrentResponseFixture());
          if (path.endsWith('/metodo-pago')) {
            if (typeof scenario === 'number') return Response.json({ success: false }, { status: scenario });
            if (scenario === 'timeout') return new Promise<Response>((_done, reject) =>
              init?.signal?.addEventListener('abort', () => reject(new Error('timeout')), { once: true }));
            if (scenario === 'malformed') return Response.json({ success: true, data: [] });
            return Response.json({ success: true, data: { tenant_id: externalId, tiene_tarjeta: true,
              apta_para_cobro: scenario !== 'expired', tarjetas_activas: 1,
              tarjeta: { metodo_pago_id: 31, marca: 'visa', ultimos_4: '0747', texto: 'Visa ****0747',
                vence: scenario === 'expired' ? '01/2000' : '12/2099', vencida: scenario === 'expired', predeterminada: false } } });
          }
          if (path === '/api/w/suscripciones') {
            if (['wrong-plan','wrong-amount','wrong-cycle','backdated-response'].includes(String(scenario))) {
              const request=JSON.parse(String(init?.body));
              return Response.json({success:true,data:{suscripcion_id:82001,tenant_id:externalId,servicio:'AlgoCredito',
                plan:scenario==='wrong-plan'?'profesional':request.plan,
                ciclo:scenario==='wrong-cycle'?'anual':request.ciclo,monto:scenario==='wrong-amount'?1:12,moneda:'USD',estado:'activa',
                proximo_cobro:scenario==='backdated-response'?'2000-01-01':'2099-01-01'}});
            }
            if (scenario === 'lost-create') throw new Error('lost response after remote mutation');
            assert.equal(scenario, 'toctou');
            return Response.json({ success: false, code: 'PAYMENT_METHOD_REQUIRED' }, { status: 409 });
          }
          throw new Error('Unexpected contract path');
        }
      });
      const service = new AlgoBackProvisioningService(client);
      const expectation=['changed-price','changed-method'].includes(String(scenario))
        ? {baseAmount:scenario==='changed-price'?999:12,methodId:scenario==='changed-method'?999:31,
          firstChargeOn:null}
        :undefined;
      await assert.rejects(service.createSubscription({ tenantId: tenant, localPlanId: planId, cycle: 'MONTHLY',expectedSelection:expectation }));
      const remoteAttempted = ['toctou','lost-create','wrong-plan','wrong-amount','wrong-cycle','backdated-response'].includes(String(scenario));
      assert.equal(paths.filter(path => path === '/api/w/suscripciones').length, remoteAttempted ? 1 : 0);
      const rows = await withTenant(tenant, async sql => ({
        link: await sql.query('SELECT algoback_subscription_id,provisioning_status FROM algoback_subscription_links WHERE tenant_id=$1', [tenant]),
        operations: await sql.query("SELECT status FROM algoback_operations WHERE tenant_id=$1 AND command='CREATE_SUBSCRIPTION'", [tenant]),
        snapshots: await sql.query('SELECT id FROM subscription_entitlement_snapshots WHERE tenant_id=$1', [tenant])
      }));
      assert.equal(rows.snapshots.rowCount, 0);
      assert.ok(rows.link.rows.every(row => row.algoback_subscription_id === null));
      assert.equal(rows.operations.rowCount, remoteAttempted ? 1 : 0);
      if (!remoteAttempted) {
        const effective = await withTenant(tenant, sql => getEffectiveEntitlements(sql, tenant));
        assert.equal(effective.source, 'REGISTRATION_TRIAL', 'An empty precheck link cannot remove a valid trial');
        assert.equal(effective.canWrite, true, 'An expired trial is never extended by rejection');
        const billing = await service.billing(tenant);
        assert.equal(billing.provisioningStatus, 'TENANT_CREATED', 'No extension or artificial date after a rejected precheck');
        assert.equal(billing.subscriptionLinked, false);
      } else {
        await assert.rejects(withTenant(tenant, sql => getEffectiveEntitlements(sql, tenant)),
          (error: { code?: string }) => error.code === 'ALGOBACK_ENTITLEMENT_UNAVAILABLE');
      }
      if (remoteAttempted) {
        assert.equal(rows.operations.rows[0].status, 'RECONCILIATION_REQUIRED');
        const before = paths.length;
        await assert.rejects(service.createSubscription({ tenantId: tenant, localPlanId: planId, cycle: 'MONTHLY' }));
        assert.equal(paths.filter(path => path === '/api/w/suscripciones').length, 1, 'No replay of uncertain #2');
        assert.ok(paths.length >= before);
      }
    });
    await t.test('annual consent persists the official period price and concurrent attempts create and charge once',async()=>{
      const tenant=randomUUID(),externalId=++id;const calls:string[]=[];
      await withTenant(tenant,async sql=>{
        await sql.query("INSERT INTO organizations(id,name,slug,contact_email) VALUES($1,'Annual consent',$2,'billing@example.test')",[tenant,`billing-${tenant}`]);
        await sql.query("INSERT INTO subscriptions(tenant_id,plan_id,status,billing_authority,trial_ends_at) SELECT $1,id,'TRIALING','ALGOBACK',now()+interval '14 days' FROM plans WHERE code='TRIAL'",[tenant]);
        await sql.query("INSERT INTO algoback_tenant_links(tenant_id,algoback_tenant_id,external_reference,provisioning_status) VALUES($1,$2,$1,'TENANT_CREATED')",[tenant,externalId]);
      });
      let nextDate='2099-01-01';
      const client=new AlgoBackClient({baseUrl:'https://never-contact.invalid',apiKey:'synthetic_annual_key_0001',
        secret:'synthetic-annual-hmac-only-never-production',timeoutMs:1000,maxRetries:0,backoffMs:1},{log:()=>{},fetch:async(url,init)=>{
        const path=new URL(String(url)).pathname;calls.push(path);
        if(path==='/api/w/planes')return Response.json(algoBackPlansCurrentResponseFixture());
        if(path.endsWith('/metodo-pago'))return Response.json({success:true,data:{tenant_id:externalId,tiene_tarjeta:true,
          apta_para_cobro:true,tarjetas_activas:1,tarjeta:{metodo_pago_id:31,marca:'visa',ultimos_4:'0747',texto:'Visa ****0747',vence:'12/2099',vencida:false,predeterminada:true}}});
        if(path.endsWith('/cobrar'))return Response.json({success:true,data:{pago_id:84002,resultado:'aprobado'}});
        if(path.endsWith('/pagos'))return Response.json({success:true,data:[{pago_id:84002,fecha:'2026-10-13T12:00:00Z',monto:120,moneda:'USD',estado:'completado'}],paginacion:{page:1,limit:25,total:1}});
        assert.ok(path==='/api/w/suscripciones'||path==='/api/w/suscripciones/84001');
        return Response.json({success:true,data:{suscripcion_id:84001,tenant_id:externalId,servicio:'AlgoCredito',
          plan:'esencial',ciclo:'anual',monto:120,moneda:'USD',estado:'activa',proximo_cobro:nextDate}});
      }});
      const service=new AlgoBackProvisioningService(client);
      const preview=await service.previewPlanSelection({tenantId:tenant,localPlanId:planId,cycle:'YEARLY'});
      assert.equal(preview.baseAmount,120);assert.equal(preview.mode,'CREATE');assert.equal(preview.canSubmit,true);
      assert.equal(preview.taxAmount,null);assert.equal(preview.totalAmount,null);
      const attempts=await Promise.allSettled([1,2].map(()=>service.confirmPlanSelection({tenantId:tenant,
        localPlanId:planId,cycle:'YEARLY',expectedSelection:{baseAmount:preview.baseAmount,firstChargeOn:preview.firstChargeOn!,methodId:31}})));
      assert.ok(attempts.some(item=>item.status==='fulfilled'));
      assert.equal(calls.filter(path=>path==='/api/w/suscripciones').length,1);
      assert.equal(calls.filter(path=>path.endsWith('/cobrar')).length,1);
      const projection=await service.billing(tenant);
      assert.equal(projection.cycle,'anual');assert.equal(Number(projection.amount),120);
      const links=await withTenant(tenant,sql=>sql.query('SELECT id FROM algoback_subscription_links WHERE tenant_id=$1',[tenant]));
      assert.equal(links.rowCount,1);
    });
  });
