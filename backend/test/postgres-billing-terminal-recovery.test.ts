import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { config } from '../src/core/config/environment.js';
import { pool, withTenant } from '../src/core/database/database.js';
import { AlgoBackClient } from '../src/modules/subscriptions/algoback/algoback.client.js';
import { AlgoBackProvisioningService } from '../src/modules/subscriptions/algoback/algoback-provisioning.service.js';
import { operationFingerprint } from '../src/modules/subscriptions/algoback/algoback.signature.js';
import { getEffectiveEntitlements } from '../src/modules/subscriptions/effective-entitlements.service.js';
import { algoBackPlansCurrentResponseFixture } from './fixtures/algoback-plans-contract.fixture.js';

test('terminal unpaid contract: current official evidence permits repurchase without inventing a cancellation receipt',
  {skip:process.env.RUN_POSTGRES_TESTS!=='1'},async t=>{
    assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE,'1');
    config.SUBSCRIPTION_BILLING_AUTHORITY='ALGOBACK';config.ALGOBACK_API_W_UPDATED_CONTRACT_ENABLED=true;
    t.after(()=>pool.end());let counter=99000;
    for(const scenario of ['eligible','flag-off','paid','missing-paid-flag','payments','pending-payment','ledger-offline',
      'wrong-tenant','missing-tenant','active-again','http-502','in-flight','unfinished','future-finished','two-attempts',
      'unknown-intent','suspend-intent','money-operation','plan-operation','reconciled-approval','partial-ledger','followup-offline','stale-generation','concurrent'] as const)
      await t.test(scenario,async()=>{
        config.ALGOBACK_API_W_UPDATED_CONTRACT_ENABLED=scenario!=='flag-off';
        const tenant=randomUUID(),externalTenant=++counter,externalSubscription=++counter,operationId=randomUUID();
        const correlationId=randomUUID();let linkId='',planId='',state='expirada',paid=false,reads=0,created=0;
        await withTenant(tenant,async sql=>{
          await sql.query("INSERT INTO organizations(id,name,slug,contact_email) VALUES($1,'Synthetic terminal billing',$2,'billing@example.test')",[tenant,`terminal-${tenant}`]);
          planId=(await sql.query("SELECT id FROM plans WHERE code='ESSENTIAL'")).rows[0].id;
          const sub=(await sql.query("INSERT INTO subscriptions(tenant_id,plan_id,status,billing_authority,trial_ends_at) SELECT $1,id,'TRIALING','ALGOBACK',now()-interval '2 days' FROM plans WHERE code='TRIAL' RETURNING id",[tenant])).rows[0].id;
          const tenantLink=(await sql.query("INSERT INTO algoback_tenant_links(tenant_id,algoback_tenant_id,external_reference,provisioning_status) VALUES($1,$2,$1,'READY') RETURNING id",[tenant,externalTenant])).rows[0].id;
          linkId=(await sql.query("INSERT INTO algoback_subscription_links(tenant_id,tenant_link_id,subscription_id,external_reference,algoback_subscription_id,requested_plan,requested_cycle,provisioning_status,last_stage) VALUES($1,$2,$3,$3,$4,'esencial','mensual','RECONCILIATION_REQUIRED','STATE_CANCELAR_PENDING') RETURNING id",[tenant,tenantLink,sub,externalSubscription])).rows[0].id;
          const fingerprint=operationFingerprint({tenantId:tenant,command:'CHANGE_SUBSCRIPTION_STATE',target:String(externalSubscription),serializedBody:JSON.stringify(scenario==='suspend-intent'?{accion:'suspender'}:{accion:'cancelar',motivo:'Cancelación solicitada por el propietario.'})});
          await sql.query(`INSERT INTO algoback_operations(id,tenant_id,subscription_link_id,command,fingerprint,status,attempts,correlation_id,
            last_http_status,last_error_code,created_at,started_at,finished_at)
            VALUES($1,$2,$3,'CHANGE_SUBSCRIPTION_STATE',$4,$5,$9,$6,$7,'ALGOBACK_RESPONSE_INVALID',now()-interval '10 seconds',now()-interval '10 seconds',$8)`,
            [operationId,tenant,linkId,scenario==='unknown-intent'?'f'.repeat(64):fingerprint,scenario==='in-flight'?'IN_FLIGHT':scenario==='unfinished'?'FAILED_RETRYABLE':'RECONCILIATION_REQUIRED',correlationId,
              scenario==='http-502'?502:200,['unfinished','in-flight'].includes(scenario)?null:new Date(Date.now()+(scenario==='future-finished'?60000:-5000)),scenario==='two-attempts'?2:1]);
          if(scenario==='money-operation'||scenario==='plan-operation')await sql.query(`INSERT INTO algoback_operations(id,tenant_id,subscription_link_id,command,fingerprint,status,attempts,correlation_id,idempotency_key,finished_at)
            VALUES($1,$2,$3,$4,$5,'RECONCILIATION_REQUIRED',1,$6,$7,now())`,[randomUUID(),tenant,linkId,scenario==='money-operation'?'CHARGE_SUBSCRIPTION':'CHANGE_SUBSCRIPTION_PLAN','e'.repeat(64),randomUUID(),scenario==='money-operation'?randomUUID():null]);
          if(scenario==='reconciled-approval'){
            const paidOperation=randomUUID();
            await sql.query(`INSERT INTO algoback_operations(id,tenant_id,subscription_link_id,command,fingerprint,status,attempts,correlation_id,
              result_outcome,created_at,started_at,finished_at) VALUES($1,$2,$3,'CREATE_SUBSCRIPTION',$4,'SUCCEEDED',1,$5,'APPROVED',
                now()-interval '30 seconds',now()-interval '30 seconds',now()-interval '20 seconds')`,[paidOperation,tenant,linkId,'c'.repeat(64),randomUUID()]);
            await sql.query(`INSERT INTO audit_logs(tenant_id,action,entity_type,entity_id,request_id,metadata)
              VALUES($1,'ALGOBACK_SIGNUP_RECONCILED','algoback_subscription',$1,$2,$3::jsonb)`,[tenant,randomUUID(),JSON.stringify({operationId:paidOperation})]);
          }
        });
        const calls:{path:string;method:string}[]=[];
        const current=()=>({suscripcion_id:externalSubscription,...(scenario==='missing-tenant'?{}:{tenant_id:scenario==='wrong-tenant'?externalTenant+100:externalTenant}),
          plan:'esencial',ciclo:'mensual',estado:state,monto:12,monto_ciclo:12,moneda:'USD',
          ...(scenario==='missing-paid-flag'?{}:{alta_pagada:scenario==='paid'?true:paid}),
          proximo_cobro:created?'2099-10-14':'2000-10-08',tarjeta_recurrente:'VISA ****0747'});
        const client=new AlgoBackClient({baseUrl:'https://never-contact.invalid',apiKey:'synthetic_terminal_key_0001',secret:'synthetic-terminal-secret-never-production-0001',timeoutMs:100,maxRetries:0,backoffMs:1},
          {log:()=>{},fetch:async(url,init)=>{
            const path=new URL(String(url)).pathname;calls.push({path,method:init?.method??'GET'});
            if(path==='/api/w/planes')return Response.json(algoBackPlansCurrentResponseFixture());
            if(path.endsWith('/metodo-pago'))return Response.json({success:true,data:{tenant_id:externalTenant,tiene_tarjeta:true,apta_para_cobro:true,tarjetas_activas:1,
              tarjeta:{metodo_pago_id:77,marca:'visa',ultimos_4:'0747',texto:'VISA ****0747',vence:'12/2099',vencida:false,predeterminada:true}}});
            if(path.endsWith('/pagos')){
              if(scenario==='ledger-offline')return Response.json({success:false},{status:503});
              if(scenario==='active-again')state='activa';
              if(scenario==='stale-generation')await withTenant(tenant,sql=>sql.query(`INSERT INTO algoback_operations(id,tenant_id,subscription_link_id,command,fingerprint,status,attempts,correlation_id,finished_at)
                VALUES($1,$2,$3,'CREATE_SUBSCRIPTION',$4,'RECONCILIATION_REQUIRED',1,$5,now())`,[randomUUID(),tenant,linkId,'d'.repeat(64),randomUUID()]));
              const payments=['payments','pending-payment'].includes(scenario)?[{pago_id:++counter,fecha:'2026-01-01',monto:12,moneda:'USD',estado:scenario==='pending-payment'?'pendiente':'completado'}]:[];
              return Response.json({success:true,data:payments,paginacion:{page:1,limit:25,total:scenario==='partial-ledger'?1:payments.length}});
            }
            if(path==='/api/w/suscripciones'){
              const body=JSON.parse(String(init?.body));assert.equal(body.cobrar_ahora,true);assert.equal('fecha_primer_cobro' in body,false);
              assert.equal('monto' in body,false);assert.ok(new Headers(init?.headers).get('Idempotency-Key'));
              created++;state='activa';paid=true;
              return Response.json({success:true,data:{...current(),reutilizada:true,cobro:{resultado:'aprobado',pago_id:++counter,monto:849.6,moneda:'DOP',codigo_resultado:'00'}}},{status:201});
            }
            if(init?.method&&init.method!=='GET')throw new Error('Never replay old cancellation or charge separately');
            reads++;if(scenario==='followup-offline'&&reads>1)throw new Error('Synthetic follow-up unavailable');
            return Response.json({success:true,data:current()});
          }});
        const service=new AlgoBackProvisioningService(client);
        if(scenario==='concurrent')await Promise.all([service.syncSubscription(tenant),service.syncSubscription(tenant)]);
        else if(scenario==='eligible')await service.syncSubscription(tenant);
        else await service.syncSubscription(tenant).catch(()=>undefined);
        const result=await service.billing(tenant,undefined,false);
        const eligible=scenario==='eligible'||scenario==='concurrent';
        assert.equal(result.canContract,eligible);
        assert.equal(result.stateConfirmationPending,!eligible);
        if(scenario==='wrong-tenant')await assert.rejects(withTenant(tenant,sql=>getEffectiveEntitlements(sql,tenant)),(error:{code?:string})=>error.code==='ALGOBACK_ENTITLEMENT_UNAVAILABLE');
        else assert.equal((await withTenant(tenant,sql=>getEffectiveEntitlements(sql,tenant))).canWrite,false);
        assert.equal(calls.filter(call=>call.method!=='GET').length,0);
        const original=(await withTenant(tenant,sql=>sql.query('SELECT status FROM algoback_operations WHERE tenant_id=$1 AND id=$2',[tenant,operationId]))).rows[0];
        assert.equal(original.status,scenario==='in-flight'?'IN_FLIGHT':scenario==='unfinished'?'FAILED_RETRYABLE':'RECONCILIATION_REQUIRED');
        const resolutions=(await withTenant(tenant,sql=>sql.query("SELECT metadata FROM audit_logs WHERE tenant_id=$1 AND action='ALGOBACK_STATE_RECONCILED' AND metadata->>'operationId'=$2",[tenant,operationId]))).rows;
        assert.equal(resolutions.length,eligible?1:0);
        if(eligible){
          assert.equal(result.state,'expirada');assert.equal(result.nextBillingOn,'2000-10-08');
          assert.equal(resolutions[0].metadata.resolutionSource,'TERMINAL_UNPAID_CONTRACT');
          assert.equal(resolutions[0].metadata.cancellationExecutionConfirmed,false);
          assert.equal(resolutions[0].metadata.confirmedState,undefined);
          assert.ok(reads>=2);
          const hidden=await withTenant(randomUUID(),sql=>sql.query('SELECT id FROM algoback_operations WHERE tenant_id=$1',[tenant]));assert.equal(hidden.rowCount,0);
          if(scenario==='eligible'){
            await service.confirmPlanSelection({tenantId:tenant,localPlanId:planId,cycle:'MONTHLY',expectedSelection:{baseAmount:12,firstChargeOn:null,methodId:77}});
            assert.equal(created,1);assert.equal((await withTenant(tenant,sql=>getEffectiveEntitlements(sql,tenant))).canWrite,true);
            assert.equal(calls.filter(call=>call.path.endsWith('/estado')||call.path.endsWith('/cobrar')).length,0);
          }
        }
      });
  });
