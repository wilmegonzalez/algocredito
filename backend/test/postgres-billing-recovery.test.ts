import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runRecoveryCli } from '../src/operations/billing-cancellation-recovery.cli.js';
import test from 'node:test';
import { approvedBillingPayment } from './helpers/approved-billing-payment.js';
import * as operations from '../src/modules/subscriptions/algoback/algoback.repository.js';
import * as internalPlatform from '../src/modules/internal-platform/internal-platform.service.js';
import { hashInternalBody,signInternalRequest } from '../src/modules/internal-platform/internal-platform.signature.js';
import express from 'express';
import { internalPlatformRouter } from '../src/modules/internal-platform/internal-platform.routes.js';
import type { InternalPlatformRequest } from '../src/modules/internal-platform/internal-platform.types.js';
import { operationFingerprint } from '../src/modules/subscriptions/algoback/algoback.signature.js';
import { config } from '../src/core/config/environment.js';
import { pool, withTenant } from '../src/core/database/database.js';
import { AlgoBackClient } from '../src/modules/subscriptions/algoback/algoback.client.js';
import { AlgoBackEntitlementService } from '../src/modules/subscriptions/algoback/algoback-catalog.service.js';
import { AlgoBackProvisioningService } from '../src/modules/subscriptions/algoback/algoback-provisioning.service.js';
import { getEffectiveEntitlements } from '../src/modules/subscriptions/effective-entitlements.service.js';
import { algoBackPlansCurrentResponseFixture } from './fixtures/algoback-plans-contract.fixture.js';

test('billing recovery: historical authorization, unknown cancellation and card capabilities',
  {skip:process.env.RUN_POSTGRES_TESTS!=='1'},async t=>{
    assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE,'1');
    config.SUBSCRIPTION_BILLING_AUTHORITY='ALGOBACK';
    t.after(()=>pool.end());
    let id=96000;
    async function fixture() {
      const tenant=randomUUID(),externalTenant=++id,externalSubscription=++id;
      await withTenant(tenant,async sql=>{
        await sql.query("INSERT INTO organizations(id,name,slug,contact_email) VALUES($1,'Historical billing simulator',$2,'test@example.test')",[tenant,`recovery-${tenant}`]);
        const sub=await sql.query("INSERT INTO subscriptions(tenant_id,plan_id,status,billing_authority,trial_ends_at) SELECT $1,id,'TRIALING','ALGOBACK',now()-interval '2 days' FROM plans WHERE code='TRIAL' RETURNING id",[tenant]);
        const link=await sql.query("INSERT INTO algoback_tenant_links(tenant_id,algoback_tenant_id,external_reference,provisioning_status) VALUES($1,$2,$1,'READY') RETURNING id",[tenant,externalTenant]);
        await sql.query("INSERT INTO algoback_subscription_links(tenant_id,tenant_link_id,subscription_id,external_reference,algoback_subscription_id,requested_plan,requested_cycle,provisioning_status) VALUES($1,$2,$3,$3,$4,'empresarial','anual','READY')",[tenant,link.rows[0].id,sub.rows[0].id,externalSubscription]);
      });
      let state='activa',visible=true,cutoff='2000-10-08',failCancellation=false,failPayments=false,expireAfterCancellation=false,invalidCancellation=false,cancellationState='cancelada';
      let failedAttempts=0,subscriptionOffline=false;
      let ledger:{pago_id:number;fecha:string;monto:number;moneda:'USD';estado:'completado'|'fallido'|'pendiente'}[]=[];
      const calls:{path:string;method:string}[]=[];
      const transport:typeof fetch=async(url,init)=>{
        const path=new URL(String(url)).pathname;calls.push({path,method:init?.method??'GET'});
        if(path==='/api/w/planes')return Response.json(algoBackPlansCurrentResponseFixture());
        if(path.endsWith('/metodo-pago'))return Response.json({success:true,data:{tenant_id:externalTenant,tiene_tarjeta:true,apta_para_cobro:true,tarjetas_activas:1,
          tarjeta:{metodo_pago_id:31,marca:'visa',ultimos_4:'0747',texto:'Visa ****0747',vence:'12/2099',vencida:false,predeterminada:true}}});
        if(path.endsWith('/estado')){
          state=cancellationState;if(invalidCancellation){state='expirada';return Response.json({success:true,data:{suscripcion_id:String(externalSubscription),estado:'cancelada'}});}
          if(failCancellation)return Response.json({success:false},{status:502});
          const result=Response.json({success:true,data:{suscripcion_id:externalSubscription,estado:state}});
          if(expireAfterCancellation)state='expirada';
          return result;
        }
        if(path.endsWith('/pagos'))return failPayments?Response.json({success:false},{status:503})
          :Response.json({success:true,data:ledger,paginacion:{page:1,limit:25,total:ledger.length}});
        if(path==='/api/w/sesiones-pago')return Response.json({success:true,data:{token:'synthetic-session-never-production',expira_en:'2099-01-01T00:00:00Z'}});
        if(subscriptionOffline)return Response.json({success:false},{status:503});
        return Response.json({success:true,data:{suscripcion_id:externalSubscription,tenant_id:externalTenant,estado:visible?state:'activa',plan:'empresarial',ciclo:'anual',monto:1,moneda:'USD',proximo_cobro:cutoff,tarjeta_recurrente:'VISA ****0747',intentos_cobro_fallidos:failedAttempts,ultimo_error_cobro:failedAttempts?'Cobro rechazado':null,pagos_recientes:ledger}});
      };
      const client=new AlgoBackClient({baseUrl:'https://never-contact.invalid',apiKey:'synthetic_recovery_key_0001',secret:'synthetic-recovery-hmac-never-production-0001',timeoutMs:100,maxRetries:0,backoffMs:1},{log:()=>{},fetch:transport});
      const service=new AlgoBackProvisioningService(client);
      return {tenant,externalSubscription,service,calls,transport,entitlements:new AlgoBackEntitlementService(client),
        offline:()=>{subscriptionOffline=true;},setLedger:(value:typeof ledger)=>{ledger=value;},setAttempts:(value:number)=>{failedAttempts=value;},setState:(value:string)=>{state=value;},setVisible:(value:boolean)=>{visible=value;},setCutoff:(value:string)=>{cutoff=value;},fail:()=>{failCancellation=true;},failLedger:()=>{failPayments=true;},expireAfterCancellation:()=>{expireAfterCancellation=true;},invalidCancellation:()=>{invalidCancellation=true;},cancellationState:(value:string)=>{cancellationState=value;}};
    }
    await t.test('historical ACTIVE without an approved payment never grants paid features',async()=>{
      const f=await fixture();await f.service.syncSubscription(f.tenant);
      const access=await withTenant(f.tenant,sql=>getEffectiveEntitlements(sql,f.tenant));
      assert.equal(access.canWrite,false);assert.ok(Object.values(access.features).every(v=>!v));
      assert.ok(f.calls.every(c=>c.method==='GET'),'No backfill, retrospective charge or cancellation');
    });
    await t.test('commercial entitlement cannot inherit a stale internal-plan payment exemption',async()=>{
      const f=await fixture();await f.service.syncSubscription(f.tenant);
      // A read-only entitlement refresh can precede the link projection.
      await withTenant(f.tenant,sql=>sql.query("UPDATE algoback_subscription_links SET requested_plan='internal_full' WHERE tenant_id=$1",[f.tenant]));
      const access=await withTenant(f.tenant,sql=>getEffectiveEntitlements(sql,f.tenant));
      assert.equal(access.canWrite,false);assert.ok(Object.values(access.features).every(v=>!v));
    });
    await t.test('502 then 409: #4 final cancellation resolves the same operation without a second #5',async()=>{
      const f=await fixture();f.fail();f.setVisible(false);
      await assert.rejects(f.service.changeState({tenantId:f.tenant,action:'cancelar',reason:'Cancelación solicitada por el propietario.'}));
      await assert.rejects(f.service.changeState({tenantId:f.tenant,action:'cancelar',reason:'Cancelación solicitada por el propietario.'}),
        (e:{code?:string})=>e.code==='ALGOBACK_RECONCILIATION_REQUIRED');
      assert.equal(f.calls.filter(c=>c.path.endsWith('/estado')).length,1);
      const pending=await f.service.billing(f.tenant,undefined,false);
      assert.deepEqual(pending.reconciliation,{status:'PENDING',reason:'REQUEST_CONFIRMATION_PENDING'});
      f.setVisible(true);await f.service.syncSubscription(f.tenant);
      const operations=await withTenant(f.tenant,sql=>sql.query("SELECT status FROM algoback_operations WHERE tenant_id=$1 AND command='CHANGE_SUBSCRIPTION_STATE'",[f.tenant]));
      assert.deepEqual(operations.rows,[{status:'RECONCILIATION_REQUIRED'}],'Original outcome remains immutable');
      const resolution=await withTenant(f.tenant,sql=>sql.query("SELECT id FROM audit_logs WHERE tenant_id=$1 AND action='ALGOBACK_STATE_RECONCILED'",[f.tenant]));assert.equal(resolution.rowCount,1);
      const state=await f.service.billing(f.tenant);assert.equal(state.state,'cancelada');
      assert.equal((await withTenant(f.tenant,sql=>getEffectiveEntitlements(sql,f.tenant))).canWrite,false);
      await f.service.changeState({tenantId:f.tenant,action:'cancelar'});
      assert.equal(f.calls.filter(c=>c.path.endsWith('/estado')).length,1);
      const hidden=await withTenant(randomUUID(),sql=>sql.query('SELECT id FROM algoback_operations WHERE tenant_id=$1',[f.tenant]));assert.equal(hidden.rowCount,0);
    });
    await t.test('historical approval must have both #7 evidence and the matching official #8 payment',async()=>{
      const f=await fixture();await f.service.syncSubscription(f.tenant);
      const link=(await withTenant(f.tenant,sql=>sql.query('SELECT id FROM algoback_subscription_links WHERE tenant_id=$1',[f.tenant]))).rows[0].id;
      await approvedBillingPayment(f.tenant,link,++id,1);
      assert.equal((await withTenant(f.tenant,sql=>getEffectiveEntitlements(sql,f.tenant))).canWrite,true);
      await withTenant(f.tenant,sql=>sql.query("UPDATE saas_billing_payment_mirrors SET external_status='anulado' WHERE tenant_id=$1",[f.tenant]));
      assert.equal((await withTenant(f.tenant,sql=>getEffectiveEntitlements(sql,f.tenant))).canWrite,false);
    });
    await t.test('provider grace keeps previously paid ACTIVE writable through day five, then expires without local charges',async()=>{
      const f=await fixture();await f.service.syncSubscription(f.tenant);
      const link=(await withTenant(f.tenant,sql=>sql.query('SELECT id FROM algoback_subscription_links WHERE tenant_id=$1',[f.tenant]))).rows[0].id;
      const initial=++id,declined=++id;
      await approvedBillingPayment(f.tenant,link,initial,1);
      f.setLedger([{pago_id:initial,fecha:new Date().toISOString(),monto:1,moneda:'USD',estado:'completado'},
        {pago_id:declined,fecha:new Date().toISOString(),monto:1,moneda:'USD',estado:'fallido'}]);
      for(let day=0;day<=5;day++) {
        f.setCutoff(new Date(Date.now()-day*86400000).toISOString().slice(0,10));f.setAttempts(day+1);
        await f.service.syncSubscription(f.tenant);
        const access=await withTenant(f.tenant,sql=>getEffectiveEntitlements(sql,f.tenant));
        assert.equal(access.canWrite,true,`Provider still ACTIVE at grace day ${day}`);
        const billing=await f.service.billing(f.tenant);assert.equal(billing.state,'activa');assert.equal(billing.canChargeNow,false);
        assert.equal(billing.chargeStatus?.failedAttempts,day+1);
        assert.equal(billing.paymentMethodActions.canDelete,false);
      }
      f.setState('expirada');await f.service.syncSubscription(f.tenant);
      assert.equal((await withTenant(f.tenant,sql=>getEffectiveEntitlements(sql,f.tenant))).canWrite,false);
      assert.ok(f.calls.every(call=>call.method==='GET'),'No duplicate charge, cancellation or signup during grace');
    });
    await t.test('successful recurring payment advances the official date and mirrors a new payment without a local charge',async()=>{
      const f=await fixture();await f.service.syncSubscription(f.tenant);
      const link=(await withTenant(f.tenant,sql=>sql.query('SELECT id FROM algoback_subscription_links WHERE tenant_id=$1',[f.tenant]))).rows[0].id;
      const initial=++id,renewal=++id;await approvedBillingPayment(f.tenant,link,initial,1);
      const next=new Date(Date.now()+30*86400000).toISOString().slice(0,10);
      f.setCutoff(next);f.setLedger([{pago_id:initial,fecha:new Date(Date.now()-30*86400000).toISOString(),monto:1,moneda:'USD',estado:'completado'},
        {pago_id:renewal,fecha:new Date().toISOString(),monto:1,moneda:'USD',estado:'completado'}]);
      await f.service.syncSubscription(f.tenant);await f.service.syncSubscription(f.tenant);
      assert.equal((await f.service.billing(f.tenant)).nextBillingOn,next);
      const history=await f.service.payments(f.tenant,{page:1});assert.equal(history.items.length,2);
      assert.equal(history.items.filter(payment=>payment.paymentId===renewal).length,1);
      assert.equal((await withTenant(f.tenant,sql=>getEffectiveEntitlements(sql,f.tenant))).canWrite,true);
      assert.ok(f.calls.every(call=>call.method==='GET'));
      const other=await fixture();await other.service.syncSubscription(other.tenant);
      assert.equal((await withTenant(other.tenant,sql=>getEffectiveEntitlements(sql,other.tenant))).canWrite,false);
      assert.equal((await other.service.payments(other.tenant,{page:1})).items.length,0);
    });
    await t.test('automatic access refresh observes expiry while paid ACTIVE grace needs no local deadline',async lifecycle=>{
      const f=await fixture();await f.service.syncSubscription(f.tenant);
      const link=(await withTenant(f.tenant,sql=>sql.query('SELECT id FROM algoback_subscription_links WHERE tenant_id=$1',[f.tenant]))).rows[0].id;
      await approvedBillingPayment(f.tenant,link,++id,1);
      f.setCutoff(new Date(Date.now()-5*86400000).toISOString().slice(0,10));
      // Advance only the test clock; persisted snapshots remain immutable.
      lifecycle.mock.timers.enable({apis:['Date'],now:Date.now()});
      lifecycle.mock.timers.tick(config.ALGOBACK_PLAN_CATALOG_FRESH_MS+1000);
      await f.entitlements.refreshIfNeeded(f.tenant);
      assert.equal((await withTenant(f.tenant,sql=>getEffectiveEntitlements(sql,f.tenant))).canWrite,true);
      f.setState('expirada');lifecycle.mock.timers.tick(config.ALGOBACK_PLAN_CATALOG_FRESH_MS+1000);await f.entitlements.refreshIfNeeded(f.tenant);
      assert.equal((await withTenant(f.tenant,sql=>getEffectiveEntitlements(sql,f.tenant))).canWrite,false);
      assert.ok(f.calls.every(call=>call.method==='GET'));
    });
    await t.test('provider outage uses bounded last confirmation and never turns stale evidence into unlimited access',async lifecycle=>{
      const f=await fixture();await f.service.syncSubscription(f.tenant);
      const link=(await withTenant(f.tenant,sql=>sql.query('SELECT id FROM algoback_subscription_links WHERE tenant_id=$1',[f.tenant]))).rows[0].id;
      await approvedBillingPayment(f.tenant,link,++id,1);f.offline();
      const now=Date.now();lifecycle.mock.timers.enable({apis:['Date'],now});
      lifecycle.mock.timers.tick(config.ALGOBACK_PLAN_CATALOG_FRESH_MS+1000);
      await f.entitlements.refreshIfNeeded(f.tenant);
      assert.equal((await withTenant(f.tenant,sql=>getEffectiveEntitlements(sql,f.tenant))).canWrite,true);
      lifecycle.mock.timers.tick(config.ALGOBACK_ENTITLEMENT_MAX_AGE_MS+1000);
      await assert.rejects(f.entitlements.refreshIfNeeded(f.tenant),(error:{code?:string})=>error.code==='ALGOBACK_ENTITLEMENT_UNAVAILABLE');
      assert.equal((await withTenant(f.tenant,sql=>getEffectiveEntitlements(sql,f.tenant))).canWrite,false);
      assert.ok(f.calls.every(call=>call.method==='GET'));
    });
    for(const result of ['cancelada','cancelada_pendiente'] as const)await t.test(`paid cancellation before cutoff respects official ${result}`,async()=>{
      const f=await fixture();f.setCutoff(new Date(Date.now()+10*86400000).toISOString().slice(0,10));
      await f.service.syncSubscription(f.tenant);
      const link=(await withTenant(f.tenant,sql=>sql.query('SELECT id FROM algoback_subscription_links WHERE tenant_id=$1',[f.tenant]))).rows[0].id;
      await approvedBillingPayment(f.tenant,link,++id,1);f.cancellationState(result);
      await f.service.changeState({tenantId:f.tenant,action:'cancelar'});
      assert.equal((await withTenant(f.tenant,sql=>getEffectiveEntitlements(sql,f.tenant))).canWrite,result==='cancelada_pendiente');
      assert.equal(f.calls.filter(call=>call.path.endsWith('/estado')).length,1);
      if(result==='cancelada_pendiente') {
        f.setCutoff(new Date(Date.now()-86400000).toISOString().slice(0,10));await f.service.syncSubscription(f.tenant);
        assert.equal((await withTenant(f.tenant,sql=>getEffectiveEntitlements(sql,f.tenant))).canWrite,false);
      }
    });
    for(const evidence of ['confirmed','none','scheduled','before-request','other-tenant'] as const) await t.test(`expired after lost cancellation: ${evidence}`,async()=>{
      const observedCancellation=evidence==='confirmed';
      const f=await fixture();
      if(evidence==='before-request'){f.setState('cancelada');await f.service.syncSubscription(f.tenant);f.setState('activa');}
      f.fail();f.setVisible(false);
      await assert.rejects(f.service.changeState({tenantId:f.tenant,action:'cancelar',reason:'Cancelación solicitada por el propietario.'}));
      f.setVisible(true);
      if(observedCancellation || evidence==='scheduled') {
        // #4 confirms cancellation while a live command still owns the lock.
        // The immutable snapshot/audit must remain usable on a later read.
        if(evidence==='scheduled')f.setState('cancelada_pendiente');
        await operations.algobackRepository.withOperationLock(f.tenant,'subscription-command',async()=>{
          await f.service.syncSubscription(f.tenant);
          if(observedCancellation) {
            const held=await f.service.billing(f.tenant,undefined,false);
            assert.deepEqual(held.reconciliation,{status:'PENDING',reason:'REQUEST_CONFIRMATION_PENDING'},
              'Sufficient proof held by an active command is pending, not evidence-blocked');
          }
        });
      }
      if(evidence==='other-tenant'){const other=await fixture();other.setState('cancelada');await other.service.syncSubscription(other.tenant);}
      f.setState('expirada');await f.service.syncSubscription(f.tenant);
      const billing=await f.service.billing(f.tenant,undefined,false,true);
      assert.equal(billing.state,'expirada','Never invent cancelada from expiry');
      assert.equal(billing.stateConfirmationPending,!observedCancellation);
      assert.equal(billing.provisioningStatus,observedCancellation?'READY':'RECONCILIATION_REQUIRED');
      assert.equal(billing.pendingChange,null);
      assert.ok('reconciliation' in billing);
      assert.deepEqual(billing.reconciliation,observedCancellation?{status:'COMPLETED',reason:null}
        :{status:'BLOCKED',reason:'EVIDENCE_REQUIRED',missingEvidence:'FINAL_CANCELLATION_CONFIRMATION'});
      assert.deepEqual(billing.pendingOperation,observedCancellation?null:{type:'STATE_CHANGE',status:'RECONCILIATION_REQUIRED'});
      assert.equal(billing.initialPayment,'PENDING');assert.equal(billing.canChargeNow,false);
      assert.equal((await withTenant(f.tenant,sql=>getEffectiveEntitlements(sql,f.tenant))).canWrite,false);
      assert.ok(!f.calls.some(c=>c.path==='/api/w/sesiones-pago'));
      assert.equal(f.calls.filter(c=>c.path.endsWith('/estado')).length,1);
      const stored=await withTenant(f.tenant,sql=>sql.query("SELECT status FROM algoback_operations WHERE tenant_id=$1 AND command='CHANGE_SUBSCRIPTION_STATE'",[f.tenant]));
      assert.deepEqual(stored.rows,[{status:'RECONCILIATION_REQUIRED'}]);
    });
    await t.test('accepted #5 final cancellation followed immediately by expiry is completed, without paid access',async()=>{
      const f=await fixture();f.expireAfterCancellation();
      const result=await f.service.changeState({tenantId:f.tenant,action:'cancelar'});
      assert.equal(result.state,'expirada');
      assert.equal(result.confirmationPending,false,'Accepted final #5 receipt must not be lost when #4 has already expired');
      const billing=await f.service.billing(f.tenant,undefined,false);
      assert.equal(billing.state,'expirada');
      assert.equal(billing.stateConfirmationPending,false);
      assert.deepEqual(billing.reconciliation,{status:'COMPLETED',reason:null});
      assert.equal(billing.canChargeNow,false);
      assert.equal((await withTenant(f.tenant,sql=>getEffectiveEntitlements(sql,f.tenant))).canWrite,false);
      assert.equal(f.calls.filter(c=>c.path.endsWith('/estado')).length,1);
    });
    await t.test('HTTP 200 rejected cancellation followed by expiry stays evidence-blocked and is never replayed',async()=>{
      const f=await fixture();f.invalidCancellation();
      await assert.rejects(f.service.changeState({tenantId:f.tenant,action:'cancelar'}),
        (error:{code?:string})=>error.code==='ALGOBACK_RESPONSE_INVALID');
      await f.service.syncSubscription(f.tenant);
      const billing=await f.service.billing(f.tenant,undefined,false);
      assert.equal(billing.state,'expirada');
      assert.deepEqual(billing.reconciliation,{status:'BLOCKED',reason:'EVIDENCE_REQUIRED',missingEvidence:'FINAL_CANCELLATION_CONFIRMATION'});
      assert.equal(billing.stateConfirmationPending,true);
      await assert.rejects(f.service.changeState({tenantId:f.tenant,action:'cancelar'}),
        (error:{code?:string})=>error.code==='ALGOBACK_RECONCILIATION_REQUIRED');
      assert.equal(f.calls.filter(c=>c.path.endsWith('/estado')).length,1);
      assert.equal((await withTenant(f.tenant,sql=>getEffectiveEntitlements(sql,f.tenant))).canWrite,false);
    });
    await t.test('an older accepted final receipt cannot resolve a newer scheduled cancellation',async()=>{
      const f=await fixture();await f.service.changeState({tenantId:f.tenant,action:'cancelar'});
      f.setState('activa');await f.service.syncSubscription(f.tenant);
      f.cancellationState('cancelada_pendiente');f.expireAfterCancellation();
      const result=await f.service.changeState({tenantId:f.tenant,action:'cancelar'});
      assert.equal(result.confirmationPending,true);
      assert.equal((await f.service.billing(f.tenant,undefined,false)).stateConfirmationPending,true);
    });
    await t.test('signed administrative review requires two actors and preserves the uncertain cancellation and paid-access guard',async()=>{
      const f=await fixture();f.invalidCancellation();
      await assert.rejects(f.service.changeState({tenantId:f.tenant,action:'cancelar'}));
      await f.service.syncSubscription(f.tenant);
      const operationId=(await withTenant(f.tenant,sql=>sql.query('SELECT id FROM algoback_operations WHERE tenant_id=$1',[f.tenant]))).rows[0].id as string;
      const actor=randomUUID(),reviewer=randomUUID();
      const propose={stage:'PROPOSE' as const,operationId,externalSubscriptionId:f.externalSubscription,
        evidence:{reference:'provider-ticket-synthetic',sha256:'a'.repeat(64),confirmedAt:new Date().toISOString()},reason:'Revisión autorizada de confirmación externa'};
      const makeInput=(data:Parameters<typeof internalPlatform.recoverAlgoBackCancellation>[0]['data'],actorId:string,key=`recovery-${randomUUID()}`)=>({tenantId:f.tenant,data,
        reason:data.reason,requestId:randomUUID(),ipAddress:null,userAgent:null,
        principal:{clientId:'synthetic-recovery-client',keyId:'test-key',actorId,idempotencyKey:key,
          correlationId:randomUUID(),bodyHash:hashInternalBody(JSON.stringify(data))}});
      const proposal=await internalPlatform.recoverAlgoBackCancellation(makeInput(propose,actor),f.service);
      assert.equal(proposal.body.status,'REVIEW_REQUIRED');
      assert.equal((await f.service.billing(f.tenant,undefined,false)).stateConfirmationPending,true);
      const approve={stage:'APPROVE' as const,proposalId:proposal.body.proposalId!,reason:'Confirmación independiente de evidencia'};
      await assert.rejects(internalPlatform.recoverAlgoBackCancellation(makeInput(approve,actor),f.service),
        (error:{code?:string})=>error.code==='INDEPENDENT_REVIEW_REQUIRED');
      const approval=makeInput(approve,reviewer);
      const result=await internalPlatform.recoverAlgoBackCancellation(approval,f.service);
      assert.equal(result.body.status,'RESOLVED');
      assert.equal((await internalPlatform.recoverAlgoBackCancellation(approval,f.service)).replayed,true);
      const billing=await f.service.billing(f.tenant,undefined,false);
      assert.equal(billing.state,'expirada');assert.equal(billing.stateConfirmationPending,false);
      assert.deepEqual(billing.reconciliation,{status:'COMPLETED',reason:null});
      assert.equal(billing.canChargeNow,false);
      assert.equal((await withTenant(f.tenant,sql=>getEffectiveEntitlements(sql,f.tenant))).canWrite,false);
      const stored=await withTenant(f.tenant,sql=>sql.query('SELECT status FROM algoback_operations WHERE tenant_id=$1 AND id=$2',[f.tenant,operationId]));
      assert.equal(stored.rows[0].status,'RECONCILIATION_REQUIRED');
      assert.equal(f.calls.filter(c=>c.path.endsWith('/estado')).length,1);
      assert.ok(f.calls.every(c=>c.method==='GET'||c.path.endsWith('/estado')));
    });
    for(const invalid of ['before-request','future','wrong-contract','wrong-tenant','active'] as const) await t.test(`administrative recovery rejects ${invalid} evidence without resolving the operation`,async()=>{
      const f=await fixture();f.invalidCancellation();await assert.rejects(f.service.changeState({tenantId:f.tenant,action:'cancelar'}));
      await f.service.syncSubscription(f.tenant);
      const operationId=(await withTenant(f.tenant,sql=>sql.query('SELECT id FROM algoback_operations WHERE tenant_id=$1',[f.tenant]))).rows[0].id as string;
      if(invalid==='active')f.setState('activa');
      const data={stage:'PROPOSE' as const,operationId,externalSubscriptionId:f.externalSubscription+(invalid==='wrong-contract'?1:0),
        evidence:{reference:'synthetic-support-record',sha256:'b'.repeat(64),confirmedAt:invalid==='before-request'?'2000-01-01T00:00:00Z':invalid==='future'?'2099-01-01T00:00:00Z':new Date().toISOString()},reason:'Revisión externa de prueba'};
      const other=invalid==='wrong-tenant'?await fixture():null;
      await assert.rejects(internalPlatform.recoverAlgoBackCancellation({tenantId:other?.tenant??f.tenant,data,reason:data.reason,
        requestId:randomUUID(),ipAddress:null,userAgent:null,principal:{clientId:'synthetic-review',keyId:'test',actorId:randomUUID(),
          idempotencyKey:`review-${randomUUID()}`,bodyHash:hashInternalBody(JSON.stringify(data)),correlationId:randomUUID()}},f.service));
      assert.equal((await f.service.billing(f.tenant,undefined,false)).stateConfirmationPending,true);
      assert.equal(f.calls.filter(c=>c.path.endsWith('/estado')).length,1);
    });
    await t.test('administrative recovery HTTP: customer denied, signed proposal and independent approval, immutable evidence',async()=>{
      const f=await fixture();f.invalidCancellation();await assert.rejects(f.service.changeState({tenantId:f.tenant,action:'cancelar'}));
      await f.service.syncSubscription(f.tenant);
      const operationId=(await withTenant(f.tenant,sql=>sql.query('SELECT id FROM algoback_operations WHERE tenant_id=$1',[f.tenant]))).rows[0].id as string;
      const rawFetch=globalThis.fetch,actor=randomUUID(),reviewer=randomUUID();
      const previousContract=config.ALGOBACK_API_W_UPDATED_CONTRACT_ENABLED;
      config.ALGOBACK_API_W_UPDATED_CONTRACT_ENABLED=true;
      const work=mkdtempSync(join(tmpdir(),'billing-recovery-http-cli-'));
      const secret=Buffer.alloc(32,6).toString('base64url');
      Object.assign(config,{INTERNAL_PLATFORM_API_ENABLED:true,INTERNAL_PLATFORM_CLIENT_ID:'recovery-http-test',
        INTERNAL_PLATFORM_CURRENT_KEY_ID:'test-key',INTERNAL_PLATFORM_CURRENT_SECRET:secret,
        INTERNAL_PLATFORM_CURRENT_SECRET_EXPIRES_AT:new Date(Date.now()+3600000).toISOString(),
        ALGOBACK_BILLING_API_BASE_URL:'https://never-contact.invalid',ALGOBACK_BILLING_API_KEY:'synthetic_recovery_key_0001',
        ALGOBACK_BILLING_HMAC_SECRET:'synthetic-recovery-hmac-never-production-0001'});
      globalThis.fetch=async(url,init)=>{
        if(new URL(String(url)).hostname!=='never-contact.invalid')throw new Error('Unexpected outbound request');
        return f.transport(url,init);
      };
      const app=express();app.use((req,res,next)=>{res.locals.requestId=randomUUID();next();});
      app.use(express.json({verify:(req,_res,body)=>{(req as InternalPlatformRequest).rawBody=Buffer.from(body);}}));
      app.use('/internal/platform',internalPlatformRouter);
      const errors:express.ErrorRequestHandler=(error:unknown,_req,res,_next)=>{
        const failure=error as {status?:number;code?:string};res.status(failure.status??500).json({code:failure.code??'FAILED'});
      };app.use(errors);
      const server=app.listen(0,'127.0.0.1');await new Promise<void>(resolve=>server.once('listening',resolve));
      const address=server.address();assert.ok(address&&typeof address!=='string');
      const path=`/internal/platform/tenants/${f.tenant}/subscription/cancellation-recovery`;
      const origin=`http://127.0.0.1:${address.port}`;
      const proposalData={stage:'PROPOSE',operationId,externalSubscriptionId:f.externalSubscription,
        evidence:{reference:'synthetic-official-report',sha256:'c'.repeat(64),confirmedAt:new Date().toISOString()},reason:'Confirmación externa revisada'};
      const request=async(data:unknown,actorId:string,key=`http-${randomUUID()}`,method='POST')=>{
        const body=method==='GET'?'':JSON.stringify(data),timestamp=String(Math.floor(Date.now()/1000)),nonce=randomUUID(),correlationId=randomUUID(),bodyHash=hashInternalBody(body);
        return rawFetch(origin+path,{method,body:method==='GET'?undefined:body,headers:{'Content-Type':'application/json',
          'X-Internal-Client-Id':'recovery-http-test','X-Internal-Key-Id':'test-key','X-Internal-Timestamp':timestamp,
          'X-Internal-Nonce':nonce,'X-Correlation-Id':correlationId,'X-Platform-Actor-Id':actorId,
          'Idempotency-Key':key,'X-Content-SHA256':bodyHash,
          'X-Internal-Signature':signInternalRequest(secret,{method,path,clientId:'recovery-http-test',keyId:'test-key',
            timestamp,nonce,correlationId,actorId,idempotencyKey:key,bodyHash})}});
      };
      try {
        assert.equal((await rawFetch(origin+path,{method:'POST',body:JSON.stringify(proposalData),
          headers:{'Content-Type':'application/json',Authorization:'Bearer synthetic-customer'}})).status,401);
        const profile=join(work,'proposer.json'),reviewerProfile=join(work,'reviewer.json');
        const evidenceFile=join(work,'evidence.txt'),inspectionFile=join(work,'inspection.json');
        const proposalRequest=join(work,'proposal-request.json'),proposalReceipt=join(work,'proposal-receipt.json');
        const approvalRequest=join(work,'approval-request.json'),approvalReceipt=join(work,'approval-receipt.json');
        for(const [file,actorId] of [[profile,actor],[reviewerProfile,reviewer]] as const)
          writeFileSync(file,JSON.stringify({origin,clientId:'recovery-http-test',keyId:'test-key',secret,actorId}),{mode:0o600});
        writeFileSync(evidenceFile,'Synthetic official cancellation confirmation.');
        const cli=(args:string[])=>runRecoveryCli(args,{fetch:rawFetch,print:()=>undefined});
        await cli(['inspect','--profile',profile,'--tenant',f.tenant,'--output',inspectionFile]);
        const inspection=JSON.parse(readFileSync(inspectionFile,'utf8')) as {operation:{id:string;cancellationIntentConfirmed:boolean}};
        assert.equal(inspection.operation.id,operationId);assert.equal(inspection.operation.cancellationIntentConfirmed,true);
        await cli(['prepare-proposal','--profile',profile,'--inspection',inspectionFile,'--evidence',evidenceFile,
          '--reference','synthetic-official-report','--confirmed-at',new Date().toISOString(),'--reason',proposalData.reason,'--output',proposalRequest]);
        await cli(['submit','--profile',profile,'--request',proposalRequest,'--evidence',evidenceFile,'--output',proposalReceipt,'--execute']);
        const body=JSON.parse(readFileSync(proposalReceipt,'utf8')).result as {proposalId:string;status:string};assert.equal(body.status,'REVIEW_REQUIRED');
        const approve={stage:'APPROVE',proposalId:body.proposalId,reason:'Revisión independiente confirmada'};
        assert.equal((await request(approve,actor)).status,409);
        await cli(['prepare-approval','--profile',reviewerProfile,'--receipt',proposalReceipt,'--evidence',evidenceFile,
          '--reason',approve.reason,'--output',approvalRequest]);
        await cli(['submit','--profile',reviewerProfile,'--request',approvalRequest,'--evidence',evidenceFile,'--output',approvalReceipt,'--execute']);
        assert.equal(JSON.parse(readFileSync(approvalReceipt,'utf8')).result.status,'RESOLVED');
        const key=JSON.parse(readFileSync(approvalRequest,'utf8')).idempotencyKey as string;
        const replay=await request(approve,reviewer,key);assert.equal(replay.status,200);
        assert.equal(replay.headers.get('Idempotent-Replayed'),'true');
        const inspectedAfter=await request(undefined,reviewer,`inspect-${randomUUID()}`,'GET');
        assert.equal(inspectedAfter.status,200);assert.equal((await inspectedAfter.json() as {operation:unknown}).operation,null);
        const billing=await f.service.billing(f.tenant,undefined,false);
        assert.equal(billing.stateConfirmationPending,false);assert.equal(billing.state,'expirada');assert.equal(billing.canChargeNow,false);
        assert.equal(billing.canContract,true);assert.equal(billing.contractBlockedReason,null);
        assert.equal(billing.paymentMethodActions.canList,true);
        assert.equal((await withTenant(f.tenant,sql=>getEffectiveEntitlements(sql,f.tenant))).canWrite,false);
        const evidence=await withTenant(f.tenant,sql=>sql.query("SELECT metadata->>'resolutionSource' AS source FROM audit_logs WHERE tenant_id=$1 AND action='ALGOBACK_STATE_RECONCILED'",[f.tenant]));
        assert.deepEqual(evidence.rows,[{source:'ADMINISTRATIVE_REVIEW'}]);
        assert.equal(f.calls.filter(call=>call.path.endsWith('/estado')).length,1);
      } finally {globalThis.fetch=rawFetch;config.ALGOBACK_API_W_UPDATED_CONTRACT_ENABLED=previousContract;
        await new Promise<void>(resolve=>server.close(()=>resolve()));rmSync(work,{recursive:true,force:true});}
    });
    await t.test('confirmed cancellation withdraws previously paid access even if #8 fails afterwards',async()=>{
      const f=await fixture();await f.service.syncSubscription(f.tenant);
      const link=(await withTenant(f.tenant,sql=>sql.query('SELECT id FROM algoback_subscription_links WHERE tenant_id=$1',[f.tenant]))).rows[0].id;
      await approvedBillingPayment(f.tenant,link,++id,1);
      assert.equal((await withTenant(f.tenant,sql=>getEffectiveEntitlements(sql,f.tenant))).canWrite,true);
      f.setState('cancelada');f.failLedger();await assert.rejects(f.service.syncSubscription(f.tenant));
      assert.equal((await withTenant(f.tenant,sql=>getEffectiveEntitlements(sql,f.tenant))).canWrite,false);
      assert.equal((await f.service.billing(f.tenant,undefined,false)).state,'cancelada');
      assert.ok(f.calls.every(c=>c.method==='GET'),'A ledger outage never replays cancellation or charge');
    });
    for(const standard of [true,false]) await t.test(`immutable historical cancellation intent ${standard?'proved by fingerprint':'unknown stays blocked'}`,async()=>{
      const f=await fixture(),operationId=randomUUID();
      const link=(await withTenant(f.tenant,sql=>sql.query('SELECT id FROM algoback_subscription_links WHERE tenant_id=$1',[f.tenant]))).rows[0].id;
      await withTenant(f.tenant,async sql=>{
        const op=await operations.prepareOperation(sql,{id:operationId,tenantId:f.tenant,subscriptionLinkId:link,
          command:'CHANGE_SUBSCRIPTION_STATE',correlationId:randomUUID(),
          fingerprint:operationFingerprint({tenantId:f.tenant,command:'CHANGE_SUBSCRIPTION_STATE',target:String(f.externalSubscription),
            serializedBody:JSON.stringify({accion:'cancelar',motivo:standard?'Cancelación solicitada por el propietario.':'Undocumented historical payload'})})});
        await operations.claimOperation(sql,op);await operations.recordAttempt(sql,f.tenant,op.id);
        await operations.finishOperation(sql,op,'RECONCILIATION_REQUIRED',{},'ALGOBACK_NETWORK');
        await sql.query("UPDATE algoback_subscription_links SET provisioning_status='RECONCILIATION_REQUIRED',last_stage='CHANGE_STATE' WHERE tenant_id=$1",[f.tenant]);
      });
      f.setState('cancelada');await f.service.syncSubscription(f.tenant);
      const result=await f.service.billing(f.tenant);
      assert.equal(result.stateConfirmationPending,!standard);
      if(!standard) {
        assert.ok('missingEvidence' in result.reconciliation);
        assert.equal(result.reconciliation.missingEvidence,'REQUEST_INTENT');
      }
      const stored=await withTenant(f.tenant,sql=>sql.query('SELECT status FROM algoback_operations WHERE tenant_id=$1 AND id=$2',[f.tenant,operationId]));
      assert.equal(stored.rows[0].status,'RECONCILIATION_REQUIRED');
      assert.ok(f.calls.every(c=>c.method==='GET'),'Reconciliation never replays a command');
    });
    await t.test('expiry cannot confirm a historical activation request',async()=>{
      const f=await fixture(),operationId=randomUUID();
      const link=(await withTenant(f.tenant,sql=>sql.query('SELECT id FROM algoback_subscription_links WHERE tenant_id=$1',[f.tenant]))).rows[0].id;
      await withTenant(f.tenant,async sql=>{
        const op=await operations.prepareOperation(sql,{id:operationId,tenantId:f.tenant,subscriptionLinkId:link,
          command:'CHANGE_SUBSCRIPTION_STATE',correlationId:randomUUID(),
          fingerprint:operationFingerprint({tenantId:f.tenant,command:'CHANGE_SUBSCRIPTION_STATE',target:String(f.externalSubscription),
            serializedBody:JSON.stringify({accion:'activar',motivo:'Reactivación solicitada por el propietario.'})})});
        await operations.claimOperation(sql,op);await operations.recordAttempt(sql,f.tenant,op.id);
        await operations.finishOperation(sql,op,'RECONCILIATION_REQUIRED',{},'ALGOBACK_NETWORK');
        await sql.query("UPDATE algoback_subscription_links SET provisioning_status='RECONCILIATION_REQUIRED',last_stage='STATE_ACTIVAR_PENDING' WHERE tenant_id=$1",[f.tenant]);
      });
      f.setState('expirada');await f.service.syncSubscription(f.tenant);
      const billing=await f.service.billing(f.tenant,undefined,false);
      assert.deepEqual(billing.reconciliation,{status:'BLOCKED',reason:'EVIDENCE_REQUIRED',missingEvidence:'STATE_CONFIRMATION'});
      assert.equal(billing.stateConfirmationPending,true);
      assert.equal((await withTenant(f.tenant,sql=>getEffectiveEntitlements(sql,f.tenant))).canWrite,false);
      assert.ok(f.calls.every(c=>c.method==='GET'));
    });
    await t.test('cancelled: read #21, no card session; historical mask is not a verified method',async()=>{
      const f=await fixture();f.setState('cancelada');await f.service.syncSubscription(f.tenant);
      const billing=await f.service.billing(f.tenant,undefined,true,true);
      assert.equal(billing.paymentMethodCheck?.chargeable,true);
      assert.deepEqual(billing.paymentMethodActions,{canList:false,canAdd:false,canDelete:false,canMakeDefault:false});
      await assert.rejects(f.service.createPaymentSession({tenantId:f.tenant,purpose:'elegir_tarjeta'}));
      await assert.rejects(f.service.createPaymentSession({tenantId:f.tenant,purpose:'eliminar_tarjeta'}));
      assert.ok(!f.calls.some(c=>c.path==='/api/w/sesiones-pago'));
      const planId=(await pool.query("SELECT id FROM plans WHERE code='ESSENTIAL'")).rows[0].id;
      const preview=await f.service.previewPlanSelection({tenantId:f.tenant,localPlanId:planId,cycle:'MONTHLY'});
      assert.equal(preview.canSubmit,false);
      assert.equal(preview.blockedReason,'ALGOBACK_PLAN_CHANGE_REVIEW_REQUIRED');
      await assert.rejects(f.service.confirmPlanSelection({tenantId:f.tenant,localPlanId:planId,cycle:'MONTHLY',
        expectedSelection:{baseAmount:preview.baseAmount,firstChargeOn:null,methodId:31}}),
        (error:{code?:string})=>error.code==='ALGOBACK_PLAN_CHANGE_REVIEW_REQUIRED');
      assert.ok(f.calls.every(c=>c.method==='GET'),'Cancelled contract never creates, charges, reactivates or deletes');
    });
  });
