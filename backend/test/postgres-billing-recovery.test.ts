import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { approvedBillingPayment } from './helpers/approved-billing-payment.js';
import * as operations from '../src/modules/subscriptions/algoback/algoback.repository.js';
import { operationFingerprint } from '../src/modules/subscriptions/algoback/algoback.signature.js';
import { config } from '../src/core/config/environment.js';
import { pool, withTenant } from '../src/core/database/database.js';
import { AlgoBackClient } from '../src/modules/subscriptions/algoback/algoback.client.js';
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
      const calls:{path:string;method:string}[]=[];
      const client=new AlgoBackClient({baseUrl:'https://never-contact.invalid',apiKey:'synthetic_recovery_key_0001',secret:'synthetic-recovery-hmac-never-production-0001',timeoutMs:100,maxRetries:0,backoffMs:1},{log:()=>{},fetch:async(url,init)=>{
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
          :Response.json({success:true,data:[],paginacion:{page:1,limit:25,total:0}});
        if(path==='/api/w/sesiones-pago')return Response.json({success:true,data:{token:'synthetic-session-never-production',expira_en:'2099-01-01T00:00:00Z'}});
        return Response.json({success:true,data:{suscripcion_id:externalSubscription,tenant_id:externalTenant,estado:visible?state:'activa',plan:'empresarial',ciclo:'anual',monto:1,moneda:'USD',proximo_cobro:cutoff,tarjeta_recurrente:'VISA ****0747'}});
      }});
      const service=new AlgoBackProvisioningService(client);
      return {tenant,externalSubscription,service,calls,setState:(value:string)=>{state=value;},setVisible:(value:boolean)=>{visible=value;},setCutoff:(value:string)=>{cutoff=value;},fail:()=>{failCancellation=true;},failLedger:()=>{failPayments=true;},expireAfterCancellation:()=>{expireAfterCancellation=true;},invalidCancellation:()=>{invalidCancellation=true;},cancellationState:(value:string)=>{cancellationState=value;}};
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
