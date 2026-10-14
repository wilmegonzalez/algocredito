import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {config} from '../src/core/config/environment.js';
import {pool,withTenant} from '../src/core/database/database.js';
import {AlgoBackClient} from '../src/modules/subscriptions/algoback/algoback.client.js';
import {AlgoBackProvisioningService} from '../src/modules/subscriptions/algoback/algoback-provisioning.service.js';
import {getEffectiveEntitlements} from '../src/modules/subscriptions/effective-entitlements.service.js';
import {algoBackPlansCurrentResponseFixture} from './fixtures/algoback-plans-contract.fixture.js';

test('updated API W: atomic signup, current generations and independent cards',{skip:process.env.RUN_POSTGRES_TESTS!=='1'},async t=>{
  assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE,'1');
  config.ALGOBACK_BILLING_MODAL_BASE_URL='https://never-contact.invalid';
  config.SUBSCRIPTION_BILLING_AUTHORITY='ALGOBACK';config.ALGOBACK_API_W_UPDATED_CONTRACT_ENABLED=true;
  t.after(()=>pool.end());let id=98000;
  const planId=(await pool.query("SELECT id FROM plans WHERE code='ESSENTIAL'")).rows[0].id;
  for(const scenario of ['monthly','annual','remote-payment-withdrawn','terminal-followup-offline','immediate','plan-in-flight','proration-unconfirmed','schedule-wrong-early','delete-active','delete-terminal','delete-pending','escalation','reuse-cancelled','reuse-expired','old-payments','old-money-operation',
    'COBRO_DECLINADO','PLATAFORMA','RESULTADO_DESCONOCIDO','COBRO_EN_CURSO','PAGO_SIN_ACTIVAR','SIN_TARJETA','TARJETA_VENCIDA','lost-response'] as const)
    await t.test(scenario,async()=>{
      const tenant=randomUUID(),externalTenant=++id,externalSubscription=++id,payment=++id;
      const cycle=scenario==='annual'?'YEARLY':'MONTHLY';const cycleAmount=cycle==='YEARLY'?120:12;
      await withTenant(tenant,async sql=>{
        await sql.query("INSERT INTO organizations(id,name,slug,contact_email) VALUES($1,'Updated contractual simulator',$2,'billing@example.test')",[tenant,`updated-${tenant}`]);
        await sql.query("INSERT INTO subscriptions(tenant_id,plan_id,status,billing_authority,trial_ends_at) SELECT $1,id,'TRIALING','ALGOBACK',now()-interval '1 day' FROM plans WHERE code='TRIAL'",[tenant]);
        await sql.query("INSERT INTO algoback_tenant_links(tenant_id,algoback_tenant_id,external_reference,provisioning_status) VALUES($1,$2,$1,'TENANT_CREATED')",[tenant,externalTenant]);
      });
      let state='activa',paid=false,attempts=0,oldPayments=false,forcedError:string|null=null,plan='esencial',remoteCycle=cycle==='YEARLY'?'anual':'mensual';
      let oldMoneyOperation:string|null=null;
      let terminalReads=0;
      let application='inmediato',proration=0,early=false,pendingLedger=false;
      const calls:{path:string;body:Record<string,unknown>;key:string|null}[]=[];
      const remote=()=>({suscripcion_id:externalSubscription,tenant_id:externalTenant,plan,ciclo:remoteCycle,monto:plan==='esencial'?12:24,
        monto_ciclo:remoteCycle==='anual'?(plan==='esencial'?120:240):(plan==='esencial'?12:24),moneda:'USD',estado:state,
        alta_pagada:paid,proximo_cobro:'2099-10-14',tarjeta_recurrente:'VISA ****0747'});
      const client=new AlgoBackClient({baseUrl:'https://never-contact.invalid',apiKey:'synthetic_atomic_key_0001',secret:'synthetic-atomic-secret-never-production-0001',timeoutMs:100,maxRetries:0,backoffMs:1},
        {log:()=>{},fetch:async(url,init)=>{
          const path=new URL(String(url)).pathname,body:Record<string,unknown>=init?.body?JSON.parse(String(init.body)):{};
          calls.push({path,body,key:new Headers(init?.headers).get('Idempotency-Key')});
          if(path==='/api/w/planes')return Response.json(algoBackPlansCurrentResponseFixture());
          if(path.endsWith('/metodo-pago'))return Response.json({success:true,data:{tenant_id:externalTenant,tiene_tarjeta:true,apta_para_cobro:true,tarjetas_activas:1,
            tarjeta:{metodo_pago_id:77,marca:'visa',ultimos_4:'0747',texto:'VISA ****0747',vence:'12/2099',vencida:false,predeterminada:true}}});
          if(path==='/api/w/suscripciones'){
            attempts++;assert.equal(body.cobrar_ahora,true);assert.ok(new Headers(init?.headers).get('Idempotency-Key'));
            assert.equal('fecha_primer_cobro' in body,false);assert.equal('monto' in body,false);
            if(attempts>1&&oldPayments)assert.equal((await withTenant(tenant,sql=>getEffectiveEntitlements(sql,tenant))).canWrite,false,'Old paid signup cannot activate a new generation');
            if(forcedError)return Response.json({success:false,code:forcedError},{status:forcedError.startsWith('COBRO_')||forcedError==='PAGO_SIN_ACTIVAR'||forcedError==='SIN_TARJETA'||forcedError==='TARJETA_VENCIDA'?409:402});
            if(scenario==='lost-response')throw new Error('response lost');
            paid=scenario!=='old-payments'||attempts===1;state='activa';
            return Response.json({success:true,data:{...remote(),reutilizada:attempts>1,
              cobro:{resultado:paid?'aprobado':'desconocido',pago_id:payment+attempts,monto:849.6,moneda:'DOP',codigo_resultado:'00'}}},{status:201});
          }
          if(path.endsWith('/cobrar')||path.endsWith('/estado'))throw new Error('Atomic signup must never charge or compensate separately');
          if(path.endsWith('/plan')){
            assert.equal('monto' in body,false);application=String(body.aplicar);
            if(application==='inmediato'||early){plan=String(body.plan);remoteCycle=String(body.ciclo);}
            if(scenario==='plan-in-flight') {
              await assert.rejects(service.syncSubscription(tenant));
              assert.equal((await withTenant(tenant,sql=>getEffectiveEntitlements(sql,tenant))).features.cash,false);
            }
            return Response.json({success:true,data:{suscripcion_id:externalSubscription,plan:body.plan,ciclo:body.ciclo,monto:20,moneda:'USD',prorrateo:proration?{cargo:proration,detalle:'Simulated provider proration'}:null}});
          }
          if(path==='/api/w/sesiones-pago')return Response.json({success:true,data:{token:'synthetic-card-token-never-real',expira_en:new Date(Date.now()+60000).toISOString()}});
          if(path.endsWith('/pagos'))return Response.json({success:true,data:pendingLedger?[{pago_id:payment,fecha:'2026-10-14',monto:10,moneda:'USD',estado:'pendiente'}]:oldPayments?[{pago_id:payment,fecha:'2020-01-01',monto:10,moneda:'USD',estado:'completado'}]:[],paginacion:{page:1,limit:25,total:oldPayments||pendingLedger?1:0}});
          if(scenario==='terminal-followup-offline'&&state==='cancelada'&&++terminalReads>1)throw new Error('follow-up state read unavailable');
          return Response.json({success:true,data:remote()});
        }});
      const service=new AlgoBackProvisioningService(client),input={tenantId:tenant,localPlanId:planId,cycle,expectedSelection:{baseAmount:cycleAmount,firstChargeOn:null,methodId:77}};
      if(['reuse-cancelled','reuse-expired','old-payments','old-money-operation'].includes(scenario)){
        await service.confirmPlanSelection(input);
        if(scenario==='old-money-operation')await withTenant(tenant,async sql=>{
          const created=(await sql.query("SELECT subscription_link_id,correlation_id FROM algoback_operations WHERE tenant_id=$1 AND command='CREATE_SUBSCRIPTION'",[tenant])).rows[0];
          oldMoneyOperation=randomUUID();
          await sql.query(`INSERT INTO algoback_operations(id,tenant_id,subscription_link_id,command,fingerprint,idempotency_key,status,attempts,correlation_id,result_payment_id,result_outcome,finished_at)
            VALUES($1,$2,$3,'CHARGE_SUBSCRIPTION',$4,$5,'SUCCEEDED',1,$6,$7,'APPROVED',now())`,[oldMoneyOperation,tenant,created.subscription_link_id,'c'.repeat(64),randomUUID(),created.correlation_id,payment]);
        });
        oldPayments=true;paid=false;state=scenario==='reuse-cancelled'?'cancelada':'expirada';await service.syncSubscription(tenant);
      }
      if(['COBRO_DECLINADO','PLATAFORMA','RESULTADO_DESCONOCIDO','COBRO_EN_CURSO','PAGO_SIN_ACTIVAR','SIN_TARJETA','TARJETA_VENCIDA'].includes(scenario))forcedError=scenario;
      if(forcedError||scenario==='lost-response')await assert.rejects(service.confirmPlanSelection(input));
      else await service.confirmPlanSelection(input);
      if(['RESULTADO_DESCONOCIDO','COBRO_EN_CURSO','PAGO_SIN_ACTIVAR','lost-response'].includes(scenario)) {
        await assert.rejects(service.createPaymentSession({tenantId:tenant,purpose:'eliminar_tarjeta'}),error=>{
          assert.equal((error as {code:string}).code,'ALGOBACK_CARD_DELETE_REVIEW_REQUIRED');return true;});
        assert.equal(calls.filter(call=>call.path==='/api/w/sesiones-pago').length,0,'Direct API cannot issue delete capability for an unknown signup without a remote ID');
      }
      if(forcedError||scenario==='lost-response')await assert.rejects(withTenant(tenant,sql=>getEffectiveEntitlements(sql,tenant)),error=>{assert.equal((error as {code:string}).code,'ALGOBACK_ENTITLEMENT_UNAVAILABLE');return true;});
      else assert.equal((await withTenant(tenant,sql=>getEffectiveEntitlements(sql,tenant))).canWrite,scenario!=='old-payments');
      assert.equal(calls.filter(item=>item.path.endsWith('/cobrar')||item.path.endsWith('/estado')).length,0);
      if(oldMoneyOperation)await assert.rejects(service.chargeFirstSubscription({tenantId:tenant,operationId:oldMoneyOperation}),error=>{
        assert.equal((error as {code:string}).code,'ALGOBACK_OPERATION_GENERATION_MISMATCH');return true;});

      if(scenario==='old-payments'){
        const overview=await service.billing(tenant,undefined,false);assert.equal(overview.initialPayment,'PENDING');
        assert.equal(overview.stateConfirmationPending,true);paid=true;await service.syncSubscription(tenant);
        assert.equal((await withTenant(tenant,sql=>getEffectiveEntitlements(sql,tenant))).canWrite,true);
        assert.equal(calls.filter(item=>item.path==='/api/w/suscripciones').length,2);
      }
      if(scenario==='COBRO_DECLINADO'||scenario==='PLATAFORMA'){
        forcedError=null;await service.confirmPlanSelection(input);const creates=calls.filter(item=>item.path==='/api/w/suscripciones');
        assert.equal(creates.length,2);assert.notEqual(creates[0]!.key,creates[1]!.key);
      }
      if(scenario==='terminal-followup-offline') {
        state='cancelada';paid=true;
        const cancelled=await service.billing(tenant);
        assert.equal(cancelled.state,'cancelada','Accepted current state survives a failed optional follow-up');
        assert.equal(cancelled.initialPayment,'APPROVED','Cancellation does not erase the historical approved payment');
        assert.equal((await withTenant(tenant,sql=>getEffectiveEntitlements(sql,tenant))).canWrite,false,'A stale active snapshot cannot override an authenticated terminal observation');
      }
      if(scenario==='remote-payment-withdrawn') {
        paid=false;const changed=await service.billing(tenant);
        assert.equal(changed.state,'activa');assert.equal(changed.initialPayment,'PENDING');
        assert.equal((await withTenant(tenant,sql=>getEffectiveEntitlements(sql,tenant))).canWrite,false);
      }
      if(scenario==='monthly'){
        const professional=(await pool.query("SELECT id FROM plans WHERE code='PROFESSIONAL'")).rows[0].id;
        await service.confirmPlanSelection({...input,localPlanId:professional,apply:'proximo_ciclo',expectedSelection:{baseAmount:24,firstChargeOn:null,methodId:77}});
        assert.equal(application,'proximo_ciclo');assert.equal((await service.billing(tenant,undefined,false)).plan,'esencial');
      }
      if(['immediate','plan-in-flight','proration-unconfirmed','schedule-wrong-early'].includes(scenario)) {
        const professional=(await pool.query("SELECT id FROM plans WHERE code='PROFESSIONAL'")).rows[0].id;
        proration=scenario==='proration-unconfirmed'?8:0;early=scenario==='schedule-wrong-early';
        await service.confirmPlanSelection({...input,localPlanId:professional,apply:early?'proximo_ciclo':'inmediato',expectedSelection:{baseAmount:24,firstChargeOn:null,methodId:77}});
        const access=await withTenant(tenant,sql=>getEffectiveEntitlements(sql,tenant));
        assert.equal(access.features.cash,['immediate','plan-in-flight'].includes(scenario),'Unconfirmed proration or premature scheduling must not elevate rights');
        if(!['immediate','plan-in-flight'].includes(scenario))assert.equal((await service.billing(tenant,undefined,false)).plan,'esencial');
        if(scenario==='proration-unconfirmed')assert.equal((await service.billing(tenant,undefined,false)).stateConfirmationPending,true);
        // Preserve provider current response but keep this test's terminal observation independent of the unsupported price-state.
        if(!['immediate','plan-in-flight'].includes(scenario)){plan='esencial';remoteCycle='mensual';}
      }
      if(scenario==='delete-active')await assert.rejects(service.createPaymentSession({tenantId:tenant,purpose:'eliminar_tarjeta'}),error=>{
        assert.equal((error as {code:string}).code,'ALGOBACK_CARD_DELETE_REVIEW_REQUIRED');return true;});
      const linked=(await service.billing(tenant,undefined,false)).subscriptionLinked;
      if(linked){state='expirada';paid=false;await service.syncSubscription(tenant);}
      const cards=await service.billing(tenant,undefined,false,true);assert.equal(cards.paymentMethodActions.canList,true);assert.equal(cards.paymentMethodActions.canAdd,true);
      if(scenario==='delete-terminal') {
        await service.createPaymentSession({tenantId:tenant,purpose:'eliminar_tarjeta'});
        assert.equal(calls.at(-1)?.body.proposito,'eliminar_tarjeta');
        const blocked=await service.billing(tenant,undefined,false);assert.equal(blocked.canContract,false);
        assert.equal(blocked.contractBlockedReason,'CARD_MANAGEMENT_IN_PROGRESS');
        await assert.rejects(service.confirmPlanSelection(input));
        assert.equal(calls.filter(call=>call.path==='/api/w/suscripciones').length,1,'Live delete capability must not race a new contract');
      }
      if(scenario==='delete-pending') {
        pendingLedger=true;
        await assert.rejects(service.createPaymentSession({tenantId:tenant,purpose:'eliminar_tarjeta'}),error=>{
          assert.equal((error as {code:string}).code,'COBRO_EN_CURSO');return true;});
      }
      if(scenario==='escalation') {
        await withTenant(tenant,async sql=>{
          const link=(await sql.query('SELECT id FROM algoback_subscription_links WHERE tenant_id=$1',[tenant])).rows[0].id;
          await sql.query(`INSERT INTO algoback_operations(id,tenant_id,subscription_link_id,command,fingerprint,status,attempts,correlation_id,created_at,started_at,finished_at)
            VALUES($1,$2,$3,'CHANGE_SUBSCRIPTION_STATE',$4,'RECONCILIATION_REQUIRED',1,$5,now()-interval '6 days',now()-interval '6 days',now()-interval '6 days')`,[randomUUID(),tenant,link,'b'.repeat(64),randomUUID()]);
        });
        const pending=await service.billing(tenant,undefined,false);
        assert.equal(pending.stateConfirmationPending,true);assert.equal(pending.reconciliation.recoveryRequired,true);
        assert.equal(pending.paymentMethodActions.canList,true);assert.equal(pending.paymentMethodActions.canDelete,false);
        await assert.rejects(service.confirmPlanSelection(input));
      }
      const sessions=calls.filter(item=>item.path==='/api/w/sesiones-pago').length;
      await service.createPaymentSession({tenantId:tenant,purpose:'elegir_tarjeta'});
      assert.equal(calls.filter(item=>item.path==='/api/w/sesiones-pago').length,sessions+1);
      if(scenario==='old-payments'||scenario==='monthly')assert.equal(cards.canChargeNow,false);
      const foreign=await withTenant(randomUUID(),sql=>sql.query('SELECT id FROM algoback_operations WHERE tenant_id=$1',[tenant]));assert.equal(foreign.rowCount,0);
    });
});
