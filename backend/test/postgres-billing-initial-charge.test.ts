import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { config } from '../src/core/config/environment.js';
import { pool, withTenant } from '../src/core/database/database.js';
import { AlgoBackClient } from '../src/modules/subscriptions/algoback/algoback.client.js';
import { AlgoBackProvisioningService } from '../src/modules/subscriptions/algoback/algoback-provisioning.service.js';
import { getEffectiveEntitlements } from '../src/modules/subscriptions/effective-entitlements.service.js';
import { algoBackPlansCurrentResponseFixture } from './fixtures/algoback-plans-contract.fixture.js';

test('paid signup: durable initial charge, remote reconciliation and access gate',
  {skip:process.env.RUN_POSTGRES_TESTS!=='1'},async t=>{
    assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE,'1');
    config.SUBSCRIPTION_BILLING_AUTHORITY='ALGOBACK';
    t.after(()=>pool.end());
    const planId=(await pool.query("SELECT id FROM plans WHERE code='ESSENTIAL'")).rows[0].id;
    let counter=91000;
    for(const scenario of ['monthly','annual','declined','unknown','delayed-payment','wrong-payment','cancel-lost','existing-remote','ledger-offline','voided-payment'] as const) {
      await t.test(scenario,async()=>{
        const tenant=randomUUID(),externalTenant=++counter,subscription=++counter,payment=++counter;
        const cycle=scenario==='annual'?'YEARLY':'MONTHLY',base=cycle==='YEARLY'?120:12;
        await withTenant(tenant,async sql=>{
          await sql.query("INSERT INTO organizations(id,name,slug,contact_email) VALUES($1,'Signup simulator',$2,'example@example.test')",[tenant,`signup-${tenant}`]);
          await sql.query("INSERT INTO subscriptions(tenant_id,plan_id,status,billing_authority,trial_ends_at) SELECT $1,id,'TRIALING','ALGOBACK',now()-interval '2 days' FROM plans WHERE code='TRIAL'",[tenant]);
          await sql.query("INSERT INTO algoback_tenant_links(tenant_id,algoback_tenant_id,external_reference,provisioning_status) VALUES($1,$2,$1,'TENANT_CREATED')",[tenant,externalTenant]);
        });
        let charged=false,cancelled=false,visible=scenario!=='delayed-payment',voided=false,recovered=false;
        const calls:{path:string;body:Record<string,unknown>;key:string|null}[]=[];
        const remote=()=>({suscripcion_id:subscription,tenant_id:externalTenant,plan:'esencial',ciclo:cycle==='YEARLY'?'anual':'mensual',
          monto:base,moneda:'USD',estado:cancelled?'cancelada':'activa',proximo_cobro:'2099-01-01',tarjeta_recurrente:'VISA ****0747'});
        const client=new AlgoBackClient({baseUrl:'https://never-contact.invalid',apiKey:'synthetic_signup_key_0001',secret:'synthetic-signup-hmac-never-production-0001',timeoutMs:100,maxRetries:0,backoffMs:1},{log:()=>{},fetch:async(url,init)=>{
          const path=new URL(String(url)).pathname,body=init?.body?JSON.parse(String(init.body)):{};
          calls.push({path,body,key:new Headers(init?.headers).get('Idempotency-Key')});
          if(path==='/api/w/planes')return Response.json(algoBackPlansCurrentResponseFixture());
          if(path.endsWith('/metodo-pago'))return Response.json({success:true,data:{tenant_id:externalTenant,tiene_tarjeta:true,apta_para_cobro:true,tarjetas_activas:1,
            tarjeta:{metodo_pago_id:31,marca:'visa',ultimos_4:'0747',texto:'Visa ****0747',vence:'12/2099',vencida:false,predeterminada:true}}});
          if(path==='/api/w/suscripciones')return scenario==='existing-remote'
            ?Response.json({success:false,code:'YA_SUSCRITO',suscripcion_id:subscription},{status:409})
            :Response.json({success:true,data:{...remote(),servicio:'AlgoCredito'}});
          if(path.endsWith('/cobrar')){
            const before=await withTenant(tenant,sql=>getEffectiveEntitlements(sql,tenant));
            assert.equal(before.canWrite,false,'#2 activa alone must not authorize paid access');
            assert.ok(Object.values(before.features).every(value=>!value),'No paid features before approval');
            charged=true;
            if(scenario==='unknown'&&!recovered)throw new Error('response lost after provider mutation');
            return Response.json({success:true,data:{pago_id:payment,resultado:['declined','cancel-lost'].includes(scenario)?'declinado':'aprobado'}});
          }
          if(path.endsWith('/estado')){
            assert.deepEqual(body,{accion:'cancelar'});
            cancelled=true;if(scenario==='cancel-lost')throw new Error('cancellation response lost');
            return Response.json({success:true,data:{suscripcion_id:subscription,estado:'cancelada'}});
          }
          if(path.endsWith('/pagos')&&scenario==='ledger-offline')throw new Error('ledger unavailable');
          if(path.endsWith('/pagos'))return Response.json({success:true,data:charged&&visible?[{pago_id:scenario==='wrong-payment'?payment+1:payment,
            fecha:'2026-10-13T12:00:00Z',monto:base,moneda:'USD',estado:voided?'anulado':['declined','cancel-lost'].includes(scenario)?'fallido':'completado'}]:[],paginacion:{page:1,limit:25,total:charged&&visible?1:0}});
          return Response.json({success:true,data:remote()});
        }});
        const service=new AlgoBackProvisioningService(client);
        const preview=await service.previewPlanSelection({tenantId:tenant,localPlanId:planId,cycle});
        assert.equal(preview.canSubmit,true,'Expired trial must not schedule an initial charge in the past');
        const input={tenantId:tenant,localPlanId:planId,cycle,expectedSelection:{baseAmount:base,firstChargeOn:preview.firstChargeOn,methodId:31}};
        await service.confirmPlanSelection(input);
        assert.equal(calls.filter(c=>c.path==='/api/w/suscripciones').length,1);
        const charge=calls.filter(c=>c.path.endsWith('/cobrar'));
        assert.equal(charge.length,scenario==='existing-remote'?0:1);
        if(charge.length){
          const createdIndex=calls.findIndex(c=>c.path==='/api/w/suscripciones');
          const chargedIndex=calls.findIndex(c=>c.path.endsWith('/cobrar'));
          const ledgerIndex=calls.findIndex(c=>c.path.endsWith('/pagos'));
          assert.ok(createdIndex<chargedIndex && chargedIndex<ledgerIndex,
            'Creation precedes charge, and official payment reconciliation follows charge');
        }
        if(charge.length){assert.match(charge[0]!.key!,/^[0-9a-f-]{36}$/);assert.deepEqual(charge[0]!.body,{});}
        assert.equal('fecha_primer_cobro' in calls.find(c=>c.path==='/api/w/suscripciones')!.body,false);
        const approved=['monthly','annual','voided-payment'].includes(scenario);
        const access=await withTenant(tenant,sql=>getEffectiveEntitlements(sql,tenant));
        assert.equal(access.canWrite,approved);
        if(!approved)assert.ok(Object.values(access.features).every(value=>!value));
        assert.equal(calls.filter(c=>c.path.endsWith('/estado')).length,['declined','cancel-lost'].includes(scenario)?1:0);
        // Retry/reload is read-only once a remote ID exists, even after uncertainty.
        if(scenario==='ledger-offline')await assert.rejects(service.createSubscription(input));
        else await service.createSubscription(input);
        await service.billing(tenant);
        if(scenario==='ledger-offline')await assert.rejects(service.syncSubscription(tenant));
        else await service.syncSubscription(tenant);
        assert.equal(calls.filter(c=>c.path.endsWith('/cobrar')).length,scenario==='existing-remote'?0:1);
        assert.equal(calls.filter(c=>c.path==='/api/w/suscripciones').length,1);
        if(scenario==='delayed-payment'){
          visible=true;await service.syncSubscription(tenant);
          assert.equal((await withTenant(tenant,sql=>getEffectiveEntitlements(sql,tenant))).canWrite,true);
        }
        if(scenario==='unknown') {
          await assert.rejects(service.changeState({tenantId:tenant,action:'cancelar',reason:'Not permitted during uncertainty'}));
          assert.equal(calls.filter(c=>c.path.endsWith('/estado')).length,0);
          const operation=(await withTenant(tenant,sql=>sql.query("SELECT id,idempotency_key FROM algoback_operations WHERE tenant_id=$1 AND command='CHARGE_SUBSCRIPTION'",[tenant]))).rows[0];
          assert.equal(operation.idempotency_key,charge[0]!.key);
          await new Promise(done=>setTimeout(done,config.ALGOBACK_BILLING_BACKOFF_MS+1));
          recovered=true;
          const result=await service.chargeFirstSubscription({tenantId:tenant,operationId:operation.id});
          assert.equal(result.outcome,'APPROVED');
          assert.equal((await withTenant(tenant,sql=>getEffectiveEntitlements(sql,tenant))).canWrite,true);
          const retries=calls.filter(c=>c.path.endsWith('/cobrar'));assert.equal(retries.length,2);
          assert.equal(retries[0]!.key,retries[1]!.key,'Explicit recovery reuses the original provider key');
          assert.equal(calls.filter(c=>c.path==='/api/w/suscripciones').length,1);
        }
        if(scenario==='voided-payment'){
          voided=true;await service.syncSubscription(tenant);
          assert.equal((await withTenant(tenant,sql=>getEffectiveEntitlements(sql,tenant))).canWrite,false);
        }
        const wrong=await withTenant(randomUUID(),sql=>sql.query('SELECT id FROM algoback_operations WHERE tenant_id=$1',[tenant]));
        assert.equal(wrong.rowCount,0);
      });
    }
  });
