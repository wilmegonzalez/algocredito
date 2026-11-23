import type { PoolClient } from 'pg';
import { createHash, randomUUID } from 'node:crypto';
import { config } from '../../../core/config/environment.js';
import { AlgoBackClient } from './algoback.client.js';
import { AlgoBackCatalogService } from './algoback-catalog.service.js';
import type { CatalogPlanProjection, EntitlementSnapshot } from './algoback-catalog.types.js';
import { saveEntitlement, tenantInRegistrationTrial } from './algoback-catalog.repository.js';
import { AlgoBackError, normalizeAlgoBackError } from './algoback.errors.js';
import * as operations from './algoback.repository.js';
import * as persistence from './algoback-provisioning.repository.js';
import { AlgoBackBillingService, configuredAlgoBackClient } from './algoback.service.js';
import { operationFingerprint } from './algoback.signature.js';
import type { AlgoBackCommand } from './algoback.types.js';
import type { AlgoBackResponse } from './algoback.schemas.js';
import { isCustomerSelectablePlan, subscriptionBillingMode } from '../plan-catalog.contract.js';

export class AlgoBackIntegrationError extends Error {
  constructor(readonly status:number,readonly code:string,message:string) {
    super(message); this.name='AlgoBackIntegrationError';
  }
}

type Cycle='MONTHLY'|'YEARLY';
export interface PlanSelectionExpectation {
  baseAmount:number; firstChargeOn:string|null; methodId:number;
}
type Apply='inmediato'|'proximo_ciclo';
type StateAction='activar'|'suspender'|'cancelar';
export type PaymentSessionPurpose='agregar_tarjeta'|'elegir_tarjeta'|'eliminar_tarjeta';

function requireAlgoBack():void {
  if (config.SUBSCRIPTION_BILLING_AUTHORITY!=='ALGOBACK') {
    throw new AlgoBackIntegrationError(409,'ALGOBACK_AUTHORITY_REQUIRED',
      'Esta instalación conserva la facturación local.');
  }
}

function digits(value:string|null):string { return (value ?? '').replace(/\D/g,''); }
function failureStatus(error:AlgoBackError):'FAILED_RETRYABLE'|'FAILED_TERMINAL'|'RECONCILIATION_REQUIRED' {
  if (error.uncertain || (error.httpStatus===409
      && !['RNC_EN_USO','PLAN_SOLO_CON_RNC'].includes(error.code))) return 'RECONCILIATION_REQUIRED';
  if (error.retryable || error.httpStatus===429) return 'FAILED_RETRYABLE';
  return 'FAILED_TERMINAL';
}
/** A structured provider rejection can be distinguished from an uncertain write. */
function stateRejected(status:number|null,code:string|null):boolean {
  return [400,402,422].includes(status??0)
    && ['VALIDATION_ERROR','ALGOBACK_VALIDATION_FAILED','SIN_TARJETA','TARJETA_VENCIDA'].includes(code??'');
}

function stateConfirmationPendingStage(stage:string|null|undefined):boolean {
  return Boolean(stage?.startsWith('STATE_') && stage.endsWith('_PENDING'));
}

function safeDelay(error:AlgoBackError):number {
  return error.retryAfterMs ?? config.ALGOBACK_BILLING_BACKOFF_MS;
}
function fingerprint(input:{tenantId:string;command:AlgoBackCommand;target:string;body:unknown}):string {
  return operationFingerprint({tenantId:input.tenantId,command:input.command,target:input.target,
    serializedBody:JSON.stringify(input.body)});
}
function dateAge(value:string|null):number {
  return value ? Date.now()-new Date(value).getTime() : Number.POSITIVE_INFINITY;
}
function dominicanToday():string {
  const parts=new Intl.DateTimeFormat('en-US',{timeZone:'America/Santo_Domingo',
    year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());
  const part=(type:string)=>parts.find(item=>item.type===type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

export class AlgoBackProvisioningService {
  private readonly catalog:AlgoBackCatalogService;
  constructor(private readonly client:AlgoBackClient=configuredAlgoBackClient()) {
    this.catalog=new AlgoBackCatalogService(client);
  }

  private get contractEnabled():boolean {return config.ALGOBACK_API_W_UPDATED_CONTRACT_ENABLED;}

  /** Fresh remote state controls commercial commands, never browser flags. */
  private async requireCommercialSubscription(tenantId:string,correlationId:string):Promise<EntitlementSnapshot> {
    const entitlement=await this.syncSubscription(tenantId,correlationId);
    if (!isCustomerSelectablePlan(entitlement.externalPlanCode)) {
      throw new AlgoBackIntegrationError(403,'ALGOBACK_PLAN_ADMIN_ONLY',
        'Esta suscripción solo puede ser administrada en AlgoBack.');
    }
    return entitlement;
  }

  /** Used only by the authenticated internal machine API to link an existing
   * remote subscription. This never creates or assigns a plan in AlgoBack. */
  async remoteSubscriptionForLink(tenantId:string,externalSubscriptionId:number,correlationId:string) {
    requireAlgoBack();
    const target=await this.ensureLocalState(tenantId);
    if (!target?.externalTenantId) throw new AlgoBackIntegrationError(409,
      'ALGOBACK_TENANT_NOT_LINKED','El cliente remoto debe estar vinculado antes de confirmar la suscripción.');
    const [catalog,response]=await Promise.all([
      this.catalog.get({requireFresh:true,forceRefresh:true,correlationId}),
      this.client.request({operation:'GET_SUBSCRIPTION',externalId:externalSubscriptionId,tenantId,correlationId})
    ]);
    if (response.data.suscripcion_id!==externalSubscriptionId
        || response.data.tenant_id!==Number(target.externalTenantId)) {
      throw new AlgoBackIntegrationError(409,'ALGOBACK_TENANT_IDENTITY_MISMATCH',
        'La suscripción remota no acredita pertenecer al tenant solicitado.');
    }
    const plan=catalog.plans.find(plan=>plan.externalPlanCode===response.data.plan);
    if (!plan) throw new AlgoBackIntegrationError(409,'ALGOBACK_PLAN_MAPPING_NOT_FOUND',
      'El plan remoto no tiene mapping confirmado.');
    return {target,plan,data:response.data};
  }

  async ensureLocalState(tenantId:string):Promise<persistence.ProvisioningTarget|null> {
    requireAlgoBack();
    return persistence.provisioningRepository.withTenant(tenantId,
      sql=>persistence.ensureTenantLink(sql,tenantId));
  }

  async chargeFirstSubscription(input:{tenantId:string;operationId:string;correlationId?:string}) {
    requireAlgoBack();
    const correlationId=input.correlationId ?? randomUUID();
    return operations.algobackRepository.withOperationLock(input.tenantId,'first-subscription-charge',async()=>{
      const link=await persistence.provisioningRepository.withTenant(input.tenantId,
        sql=>persistence.readSubscriptionLink(sql,input.tenantId));
      if (!link?.externalSubscriptionId) throw new AlgoBackIntegrationError(409,
        'ALGOBACK_SUBSCRIPTION_NOT_LINKED','Primero crea la suscripción en AlgoBack.');
      await this.requireCommercialSubscription(input.tenantId,correlationId);
      const billing=new AlgoBackBillingService(this.client);
      const existing=await operations.algobackRepository.withTenant(input.tenantId,
        sql=>operations.getOperation(sql,input.tenantId,input.operationId));
      if (existing) {
        if (existing.command!=='CHARGE_SUBSCRIPTION' || existing.subscription_link_id!==link.id) {
          throw new AlgoBackIntegrationError(409,'ALGOBACK_OPERATION_MISMATCH',
            'La solicitud de cobro no corresponde a esta suscripción.');
        }
        if(existing.status!=='SUCCEEDED'&&await persistence.provisioningRepository.withTenant(input.tenantId,sql=>persistence.initialPaymentConfirmed(sql,input.tenantId)))
          throw new AlgoBackIntegrationError(409,'ALGOBACK_SUBSCRIPTION_ALREADY_PAID','El pago del alta vigente ya está confirmado.');
        const result=await billing.execute(input.tenantId,input.operationId);
        const initial=await persistence.provisioningRepository.withTenant(input.tenantId,
          sql=>persistence.initialChargeOperation(sql,input.tenantId));
        if(initial?.id!==existing.id) return result;
        if(result.outcome==='DECLINED') {
          const state=await persistence.provisioningRepository.withTenant(input.tenantId,
            sql=>persistence.readSubscriptionLink(sql,input.tenantId));
          if(!['cancelada','cancelada_pendiente'].includes(state?.externalStatus??'')) {
            await this.changeState({tenantId:input.tenantId,action:'cancelar',correlationId:existing.correlation_id})
              .catch(()=>undefined);
          }
        }
        await this.syncSubscription(input.tenantId,correlationId).catch(()=>undefined);
        const confirmed=await persistence.provisioningRepository.withTenant(input.tenantId,
          sql=>persistence.initialPaymentConfirmed(sql,input.tenantId));
        return {...result,confirmationPending:result.outcome==='APPROVED'&&!confirmed};
      }
      if (!link.firstChargeOn || link.firstChargeOn<=dominicanToday()
          || !link.nextBillingOn || link.nextBillingOn<=dominicanToday()) {
        throw new AlgoBackIntegrationError(409,'ALGOBACK_AUTOMATIC_CHARGE_DUE',
          'El cobro automático ya está programado para hoy o una fecha anterior. Consulta su estado antes de cobrar.');
      }
      const prior=await persistence.provisioningRepository.withTenant(input.tenantId,
        sql=>persistence.conflictingFirstCharge(sql,{tenantId:input.tenantId,
          subscriptionLinkId:link.id,operationId:input.operationId}));
      if (prior) throw new AlgoBackIntegrationError(409,'ALGOBACK_FIRST_CHARGE_ALREADY_REQUESTED',
        'Ya existe un primer cobro confirmado o pendiente de resolución.');
      const remote=await this.client.request({operation:'GET_SUBSCRIPTION',tenantId:input.tenantId,
        correlationId,externalId:Number(link.externalSubscriptionId)});
      if (remote.data.suscripcion_id!==Number(link.externalSubscriptionId)
          || remote.data.estado!=='activa' || !remote.data.tarjeta_recurrente) {
        throw new AlgoBackIntegrationError(409,'ALGOBACK_CHARGE_NOT_READY',
          'Se requiere una suscripción activa y una tarjeta recurrente confirmada.');
      }
      const tenant=await persistence.provisioningRepository.withTenant(input.tenantId,
        sql=>persistence.ensureTenantLink(sql,input.tenantId));
      if(remote.data.tenant_id!==undefined && remote.data.tenant_id!==Number(tenant?.externalTenantId)) {
        throw new AlgoBackIntegrationError(502,'ALGOBACK_TENANT_IDENTITY_MISMATCH',
          'El servicio de pagos devolvió información de otra empresa.');
      }
      if(!remote.data.proximo_cobro || remote.data.proximo_cobro<=dominicanToday()) {
        throw new AlgoBackIntegrationError(409,'ALGOBACK_AUTOMATIC_CHARGE_DUE',
          'Consulta el cobro programado antes de solicitar otro pago.');
      }
      if (!remote.data.pagos_recientes) throw new AlgoBackIntegrationError(502,
        'ALGOBACK_PAYMENT_HISTORY_UNAVAILABLE','No se pudo comprobar si ya existe un cobro.');
      if (remote.data.pagos_recientes?.some(payment=>payment.estado==='completado')) {
        throw new AlgoBackIntegrationError(409,'ALGOBACK_SUBSCRIPTION_ALREADY_PAID',
          'La suscripción ya registra un cobro aprobado.');
      }
      if(remote.data.pagos_recientes.some(payment=>payment.estado==='pendiente')) {
        throw new AlgoBackIntegrationError(409,'ALGOBACK_SUBSCRIPTION_PAYMENT_PENDING',
          'Existe un pago pendiente de confirmación. Consulta su estado antes de volver a pagar.');
      }
      await billing.prepare({operationId:input.operationId,tenantId:input.tenantId,
        correlationId,command:'CHARGE_SUBSCRIPTION',subscriptionLinkId:link.id});
      const result=await billing.execute(input.tenantId,input.operationId);
      await this.syncSubscription(input.tenantId,correlationId).catch(()=>undefined);
      return result;
    });
  }

  async provisionTenant(tenantId:string,correlationId:string=randomUUID()) {
    requireAlgoBack();
    return operations.algobackRepository.withOperationLock(tenantId,'tenant-provisioning',async()=>{
      const prepared=await persistence.provisioningRepository.withTenant(tenantId,async sql=>{
        const target=await persistence.ensureTenantLink(sql,tenantId);
        if (!target) return {done:true,target:null,operation:null,body:null};
        if (target.externalTenantId) return {done:true,target,operation:null,body:null};
        if (target.provisioningStatus==='TENANT_CREATING') {
          await persistence.setTenantState(sql,{tenantId,status:'RECONCILIATION_REQUIRED',
            stage:'CREATE_CUSTOMER',code:'ALGOBACK_UNCERTAIN',correlationId});
          return {done:true,target:{...target,provisioningStatus:'RECONCILIATION_REQUIRED' as const},operation:null,body:null};
        }
        if (target.provisioningStatus==='RECONCILIATION_REQUIRED') {
          return {done:true,target,operation:null,body:null};
        }
        const nombre=target.name?.trim();
        const email=target.notificationEmail?.trim();
        if (!nombre || !email) throw new AlgoBackIntegrationError(409,
          'ALGOBACK_CUSTOMER_CONTACT_REQUIRED',
          'Completa el nombre y el correo de contacto antes de activar la facturación.');
        // Cedula and RNC keep their leading zeros; other documents travel as text.
        const rnc=target.taxIdType==='RNC' || target.taxIdType==='CEDULA'
          ? digits(target.taxId) : (target.taxId ?? '').trim();
        const body={nombre,rnc,email_notificaciones:email};
        const operation=await operations.prepareOperation(sql,{
          id:randomUUID(),tenantId,tenantLinkId:target.linkId,command:'CREATE_CUSTOMER',
          correlationId,fingerprint:fingerprint({tenantId,command:'CREATE_CUSTOMER',
            target:target.tenantExternalReference,body})
        });
        if (!await operations.claimOperation(sql,operation)) {
          throw new AlgoBackIntegrationError(409,'ALGOBACK_RECONCILIATION_REQUIRED',
            'La creación anterior requiere reconciliación manual.');
        }
        await persistence.setTenantState(sql,{tenantId,status:'TENANT_CREATING',
          stage:'CREATE_CUSTOMER',code:null,correlationId});
        return {done:false,target,operation,body};
      });
      if (prepared.done || !prepared.target || !prepared.operation || !prepared.body) return prepared.target;
      let response:AlgoBackResponse<'CREATE_CUSTOMER'>;
      try {
        response=await this.client.request({operation:'CREATE_CUSTOMER',tenantId,correlationId,
          body:prepared.body,beforeAttempt:async()=>operations.algobackRepository.withTenant(tenantId,
            sql=>operations.recordAttempt(sql,tenantId,prepared.operation!.id))});
      } catch (error) {
        const safe=normalizeAlgoBackError(error); const status=failureStatus(safe);
        await operations.algobackRepository.withTenant(tenantId,async sql=>{
          await operations.finishOperation(sql,prepared.operation!,status,{},safe.code,safe.httpStatus,safeDelay(safe));
          await persistence.setTenantState(sql,{tenantId,status,stage:'CREATE_CUSTOMER',
            code:safe.code,retryAfterMs:safeDelay(safe),correlationId});
        });
        throw safe;
      }
      if (prepared.body.rnc && response.data.rnc && response.data.rnc!==prepared.body.rnc) {
        throw new AlgoBackIntegrationError(502,'ALGOBACK_TENANT_IDENTITY_MISMATCH',
          'AlgoBack devolvió una identidad fiscal distinta.');
      }
      await operations.algobackRepository.withTenant(tenantId,async sql=>{
        await persistence.setTenantState(sql,{tenantId,status:'TENANT_CREATED',
          stage:'CREATE_CUSTOMER',externalTenantId:response.data.tenant_id,code:null,correlationId});
        await operations.finishOperation(sql,prepared.operation!,'SUCCEEDED',
          {tenantId:response.data.tenant_id,outcome:'CREATED'});
      });
      return persistence.provisioningRepository.withTenant(tenantId,
        sql=>persistence.ensureTenantLink(sql,tenantId));
    });
  }

  /** Updated #2 is one paid operation. Never fall back to #7 after uncertainty. */
  private async createPaidSubscription(input:{tenantId:string;localPlanId:string;cycle:Cycle;correlationId?:string;expectedSelection?:PlanSelectionExpectation}) {
    requireAlgoBack();const correlationId=input.correlationId??randomUUID();
    const catalog=await this.catalog.get({requireFresh:true,forceRefresh:true,correlationId});
    const plan=catalog.plans.find(item=>item.localPlanId===input.localPlanId&&isCustomerSelectablePlan(item.externalPlanCode));
    if(!plan)throw new AlgoBackIntegrationError(409,'ALGOBACK_PLAN_MAPPING_NOT_FOUND','Plan no disponible.');
    const target=await this.provisionTenant(input.tenantId,correlationId);
    if(!target?.externalTenantId)throw new AlgoBackIntegrationError(409,'ALGOBACK_TENANT_NOT_LINKED','La cuenta necesita confirmar su configuración.');
    return operations.algobackRepository.withOperationLock(input.tenantId,'subscription-command',async()=>{
      const prior=await persistence.provisioningRepository.withTenant(input.tenantId,sql=>persistence.readSubscriptionLink(sql,input.tenantId));
      if(prior?.externalSubscriptionId)await this.syncSubscription(input.tenantId,correlationId);
      const method=await this.requireChargeablePaymentMethod(input.tenantId,Number(target.externalTenantId),correlationId);
      if(input.expectedSelection&&(input.expectedSelection.baseAmount!==(input.cycle==='YEARLY'?plan.priceYearly:plan.priceMonthly)
        ||input.expectedSelection.firstChargeOn!==null||input.expectedSelection.methodId!==method.tarjeta?.metodo_pago_id))
        throw new AlgoBackIntegrationError(409,'ALGOBACK_SELECTION_CHANGED','Las condiciones cambiaron. Revisa nuevamente el resumen.');
      const prepared=await persistence.provisioningRepository.withTenant(input.tenantId,async sql=>{
        const link=await persistence.ensureSubscriptionLink(sql,target);
        await this.requireSignupReady(sql,input.tenantId,link);
        const body={tenant_id:Number(target.externalTenantId),plan:plan.externalPlanCode,ciclo:input.cycle==='YEARLY'?'anual' as const:'mensual' as const,
          cobrar_ahora:true,referencia_externa:link.externalReference};
        const operation=await operations.prepareOperation(sql,{id:randomUUID(),tenantId:input.tenantId,
          tenantLinkId:link.tenantLinkId,subscriptionLinkId:link.id,command:'CREATE_SUBSCRIPTION',correlationId,
          fingerprint:fingerprint({tenantId:input.tenantId,command:'CREATE_SUBSCRIPTION',target:link.externalReference,body})});
        // The immutable operation UUID is the durable #2 key. Historical schema
        // reserves idempotency_key for #7, so no migration or history rewrite.
        await persistence.auditTransition(sql,input.tenantId,correlationId,'ALGOBACK_SIGNUP_INTENT',link.id,
          {operationId:operation.id,strategy:'ATOMIC',previousExternalSubscriptionId:link.externalSubscriptionId});
        await operations.claimOperation(sql,operation);
        await persistence.markSubscriptionCreating(sql,{tenantId:input.tenantId,plan:plan.externalPlanCode,
          cycle:body.ciclo,firstChargeOn:null,correlationId});
        return {link,operation,body};
      });
      let data:AlgoBackResponse<'CREATE_SUBSCRIPTION'>['data'];
      try {
        data=(await this.client.request({operation:'CREATE_SUBSCRIPTION',tenantId:input.tenantId,correlationId,
          body:prepared.body,idempotencyKey:prepared.operation.id,beforeAttempt:async()=>operations.algobackRepository.withTenant(
            input.tenantId,sql=>operations.recordAttempt(sql,input.tenantId,prepared.operation.id))})).data;
        if(data.tenant_id!==Number(target.externalTenantId)||data.plan!==prepared.body.plan||data.ciclo!==prepared.body.ciclo
          ||data.monto_ciclo!==(input.cycle==='YEARLY'?plan.priceYearly:plan.priceMonthly)
          ||data.monto!==plan.priceMonthly||data.reutilizada===undefined
          ||(data.proximo_cobro!==null&&data.proximo_cobro<dominicanToday()))
          throw new AlgoBackError('INVALID_RESPONSE','ALGOBACK_SUBSCRIPTION_TERMS_MISMATCH',201,false,true);
      } catch(error) {
        const safe=normalizeAlgoBackError(error);
        const definite=['COBRO_DECLINADO','PLATAFORMA','SIN_TARJETA','TARJETA_VENCIDA'].includes(safe.code)&&!safe.uncertain;
        await operations.algobackRepository.withTenant(input.tenantId,async sql=>{
          await operations.finishOperation(sql,prepared.operation,definite?'FAILED_TERMINAL':'RECONCILIATION_REQUIRED',{},safe.code,safe.httpStatus);
          await persistence.markSubscriptionFailure(sql,{tenantId:input.tenantId,status:definite?'FAILED_TERMINAL':'RECONCILIATION_REQUIRED',
            stage:'ATOMIC_SIGNUP',code:safe.code,correlationId});
        });
        // Only authorized reads. If the first signup ID was lost, #4 cannot be
        // addressed safely: retain the original key and request administrative review.
        if(prepared.link.externalSubscriptionId)await this.syncSubscription(input.tenantId,correlationId).catch(()=>undefined);
        throw safe;
      }
      const approved=data.estado==='activa'&&data.cobro?.resultado==='aprobado';
      await operations.algobackRepository.withTenant(input.tenantId,async sql=>{
        await persistence.saveCreatedSubscription(sql,{tenantId:input.tenantId,externalSubscriptionId:data.suscripcion_id,
          externalTenantId:data.tenant_id,response:data,correlationId});
        await operations.finishOperation(sql,prepared.operation,approved?'SUCCEEDED':'RECONCILIATION_REQUIRED',{subscriptionId:data.suscripcion_id,
          paymentId:data.cobro?.pago_id,outcome:approved?'APPROVED':'CREATED'});
        await persistence.auditTransition(sql,input.tenantId,correlationId,'ALGOBACK_SIGNUP_RECEIPT',prepared.link.id,
          {operationId:prepared.operation.id,externalSubscriptionId:data.suscripcion_id,reused:data.reutilizada,
            approved,montoCiclo:data.monto_ciclo,paymentId:data.cobro?.pago_id??null});
      });
      const link=(await persistence.provisioningRepository.withTenant(input.tenantId,sql=>persistence.readSubscriptionLink(sql,input.tenantId)))!;
      await this.saveEntitlement(input.tenantId,link,plan,data,correlationId).catch(()=>undefined);
      await this.syncSubscription(input.tenantId,correlationId).catch(()=>undefined);
      return this.billing(input.tenantId,correlationId,false);
    });
  }

  private async cardDeletionWindowExpiresAt(sql:PoolClient,tenantId:string):Promise<string|null> {
    const result=await sql.query<{expires_at:Date|null}>(`SELECT max((metadata->>'expiresAt')::timestamptz) AS expires_at
      FROM audit_logs WHERE tenant_id=$1 AND action='ALGOBACK_CARD_DELETION_WINDOW'
      AND (metadata->>'expiresAt')::timestamptz>clock_timestamp()`,[tenantId]);
    return result.rows[0]?.expires_at?.toISOString()??null;
  }

  private async requireSignupReady(sql:PoolClient,tenantId:string,link:persistence.SubscriptionLinkRow) {
    if(await this.cardDeletionWindowExpiresAt(sql,tenantId))throw new AlgoBackIntegrationError(409,'ALGOBACK_CARD_MANAGEMENT_IN_PROGRESS','La gestión de tarjetas debe finalizar antes de contratar.');
    const unresolved=await persistence.unresolvedSubscriptionCommand(sql,{tenantId,subscriptionLinkId:link.id});
    const creation=await persistence.currentCreationOperation(sql,tenantId);
    const creationResolved=creation&&await sql.query(`SELECT 1 FROM audit_logs WHERE tenant_id=$1
      AND action='ALGOBACK_SIGNUP_RECONCILED' AND metadata->>'operationId'=$2 LIMIT 1`,[tenantId,creation.id]);
    const charge=await sql.query(`SELECT 1 FROM algoback_operations WHERE tenant_id=$1 AND subscription_link_id=$2
      AND command='CHARGE_SUBSCRIPTION' AND status IN ('PENDING','IN_FLIGHT','FAILED_RETRYABLE','RECONCILIATION_REQUIRED') LIMIT 1`,[tenantId,link.id]);
    if(link.provisioningStatus==='RECONCILIATION_REQUIRED'&&!creationResolved?.rowCount||unresolved||charge.rowCount||link.pendingPlan||link.lastStage?.startsWith('STATE_')&&link.lastStage.endsWith('_PENDING')
      ||creation&&['PENDING','IN_FLIGHT','FAILED_RETRYABLE','RECONCILIATION_REQUIRED'].includes(creation.status)&&!creationResolved?.rowCount)
      throw new AlgoBackIntegrationError(409,'ALGOBACK_RECONCILIATION_REQUIRED','Una operación anterior necesita confirmación antes de contratar.');
    if(link.externalSubscriptionId&&!['cancelada','expirada'].includes(link.externalStatus??''))
      throw new AlgoBackIntegrationError(409,'YA_SUSCRITO','Ya existe una suscripción vigente.');
  }

  async createSubscription(input:{tenantId:string;localPlanId:string;cycle:Cycle;correlationId?:string;expectedSelection?:PlanSelectionExpectation}) {
    if(config.ALGOBACK_API_W_UPDATED_CONTRACT_ENABLED)return this.createPaidSubscription(input);
    requireAlgoBack(); const correlationId=input.correlationId ?? randomUUID();
    const catalog=await this.catalog.get({requireFresh:true,forceRefresh:true,correlationId});
    const selected=catalog.plans.find(plan=>plan.localPlanId===input.localPlanId);
    if (selected && !isCustomerSelectablePlan(selected.externalPlanCode)) {
      throw new AlgoBackIntegrationError(403,'ALGOBACK_PLAN_ADMIN_ONLY',
        'Este plan solo puede ser asignado administrativamente en AlgoBack.');
    }
    const target=await this.provisionTenant(input.tenantId,correlationId);
    if (!target?.externalTenantId) {
      throw new AlgoBackIntegrationError(409,'ALGOBACK_PROVISIONING_REQUIRED',
        'El vínculo con AlgoBack todavía no está confirmado.');
    }
    // Operación comercial: el plan se confirma contra AlgoBack ahora, no
    // contra el catálogo en caché que vio la pantalla.
    return operations.algobackRepository.withOperationLock(input.tenantId,'subscription-provisioning',async()=>{
      const candidate=await persistence.provisioningRepository.withTenant(input.tenantId,async sql=>{
        const currentTarget=await persistence.ensureTenantLink(sql,input.tenantId);
        if (!currentTarget?.externalTenantId) throw new Error('ALGOBACK_TENANT_LINK_NOT_FOUND');
        const existing=await persistence.ensureSubscriptionLink(sql,currentTarget);
        if (existing.externalSubscriptionId) return {done:true,link:existing,body:null,plan:null};
        if (existing.provisioningStatus==='SUBSCRIPTION_CREATING') {
          await persistence.markSubscriptionFailure(sql,{tenantId:input.tenantId,
            status:'RECONCILIATION_REQUIRED',stage:'CREATE_SUBSCRIPTION',
            code:'ALGOBACK_UNCERTAIN',correlationId});
          throw new AlgoBackIntegrationError(409,'ALGOBACK_RECONCILIATION_REQUIRED',
            'La creación anterior puede haber sido aplicada y requiere reconciliación.');
        }
        if (existing.provisioningStatus==='RECONCILIATION_REQUIRED') {
          throw new AlgoBackIntegrationError(409,'ALGOBACK_RECONCILIATION_REQUIRED',
            'La creación anterior requiere reconciliación manual.');
        }
        const intent=await persistence.planIntent(sql,{tenantId:input.tenantId,
          localPlanId:input.localPlanId,cycle:input.cycle});
        const plan=catalog.plans.find(item=>item.externalPlanCode===intent.externalPlan);
        if (!plan) throw new AlgoBackIntegrationError(409,'ALGOBACK_PLAN_MAPPING_NOT_FOUND',
          'El plan seleccionado no tiene mapping vigente.');
        if(input.expectedSelection && (input.expectedSelection.firstChargeOn!==intent.firstChargeOn
          || input.expectedSelection.baseAmount!==(input.cycle==='YEARLY'?plan.priceYearly:plan.priceMonthly))) {
          throw new AlgoBackIntegrationError(409,'ALGOBACK_SELECTION_CHANGED',
            'Las condiciones cambiaron. Revisa nuevamente el resumen antes de contratar.');
        }
        const body={tenant_id:Number(currentTarget.externalTenantId),plan:intent.externalPlan,
          ciclo:intent.externalCycle,
          referencia_externa:existing.externalReference};
        return {done:false,link:existing,body,plan};
      });
      if (candidate.done) {
        if(input.expectedSelection && (candidate.link.requestedPlan!==selected?.externalPlanCode
            || candidate.link.requestedCycle!==(input.cycle==='YEARLY'?'anual':'mensual'))) {
          throw new AlgoBackIntegrationError(409,'ALGOBACK_SELECTION_CHANGED',
            'La suscripción cambió durante la confirmación. Consulta su estado antes de continuar.');
        }
        return this.syncSubscription(input.tenantId,correlationId);
      }

      // AlgoBack #21 is the server-to-server authority for the method it would
      // charge. Do not persist its response or trust a browser-supplied flag.
      const method=await this.requireChargeablePaymentMethod(input.tenantId,candidate.body!.tenant_id,correlationId);
      if(input.expectedSelection && input.expectedSelection.methodId!==method.tarjeta?.metodo_pago_id) {
        throw new AlgoBackIntegrationError(409,'ALGOBACK_SELECTION_CHANGED',
          'El método de pago cambió. Revisa nuevamente el resumen antes de contratar.');
      }

      const prepared=await persistence.provisioningRepository.withTenant(input.tenantId,async sql=>{
        const operation=await operations.prepareOperation(sql,{id:randomUUID(),tenantId:input.tenantId,
          tenantLinkId:candidate.link.tenantLinkId,subscriptionLinkId:candidate.link.id,
          command:'CREATE_SUBSCRIPTION',correlationId,
          fingerprint:fingerprint({tenantId:input.tenantId,command:'CREATE_SUBSCRIPTION',
            target:candidate.body!.referencia_externa,body:candidate.body})});
        if (!await operations.claimOperation(sql,operation)) throw new Error('ALGOBACK_UNCERTAIN');
        const link=await persistence.markSubscriptionCreating(sql,{tenantId:input.tenantId,
          plan:candidate.body!.plan,cycle:candidate.body!.ciclo,
          firstChargeOn:null,correlationId});
        return {done:false,link,operation,body:candidate.body,plan:candidate.plan};
      });
      if (prepared.done) return this.syncSubscription(input.tenantId,correlationId);
      let recoveredExisting=false;
      let responseData:Pick<AlgoBackResponse<'CREATE_SUBSCRIPTION'>['data'],
        'suscripcion_id'|'tenant_id'|'plan'|'ciclo'|'monto'|'moneda'|'estado'|'proximo_cobro'>;
      try {
        const response=await this.client.request({operation:'CREATE_SUBSCRIPTION',tenantId:input.tenantId,
          correlationId,body:prepared.body!,idempotencyKey:prepared.operation!.id,beforeAttempt:async()=>operations.algobackRepository.withTenant(
            input.tenantId,sql=>operations.recordAttempt(sql,input.tenantId,prepared.operation!.id))});
        responseData=response.data;
      } catch(error) {
        const safe=normalizeAlgoBackError(error); const status=failureStatus(safe);
        if (safe.code==='YA_SUSCRITO' && safe.existingSubscriptionId) {
          try {
            const existing=await this.client.request({operation:'GET_SUBSCRIPTION',tenantId:input.tenantId,
              correlationId,externalId:safe.existingSubscriptionId});
            if (existing.data.suscripcion_id!==safe.existingSubscriptionId
                || existing.data.plan!==prepared.body!.plan || existing.data.ciclo!==prepared.body!.ciclo
                || (existing.data.tenant_id!==undefined && existing.data.tenant_id!==prepared.body!.tenant_id)) {
              throw new AlgoBackIntegrationError(409,'ALGOBACK_SUBSCRIPTION_CONFLICT',
                'La suscripción existente no coincide con la solicitada.');
            }
            recoveredExisting=true;
            responseData={...existing.data,plan:prepared.body!.plan,tenant_id:prepared.body!.tenant_id};
          } catch (reconciliationError) {
            const cause=reconciliationError instanceof AlgoBackIntegrationError
              ? reconciliationError.code : normalizeAlgoBackError(reconciliationError).code;
            await operations.algobackRepository.withTenant(input.tenantId,async sql=>{
              await operations.finishOperation(sql,prepared.operation!,'RECONCILIATION_REQUIRED',
                {subscriptionId:safe.existingSubscriptionId!},cause,409,safeDelay(safe));
              await persistence.markSubscriptionFailure(sql,{tenantId:input.tenantId,
                status:'RECONCILIATION_REQUIRED',stage:'CREATE_SUBSCRIPTION',code:cause,correlationId});
            });
            throw reconciliationError;
          }
        } else {
          await operations.algobackRepository.withTenant(input.tenantId,async sql=>{
            await operations.finishOperation(sql,prepared.operation!,status,{},safe.code,safe.httpStatus,safeDelay(safe));
            await persistence.markSubscriptionFailure(sql,{tenantId:input.tenantId,status,
              stage:'CREATE_SUBSCRIPTION',code:safe.code,correlationId});
          });
          throw safe;
        }
      }
      if (responseData.tenant_id!==prepared.body!.tenant_id) {
        throw new AlgoBackIntegrationError(502,'ALGOBACK_TENANT_IDENTITY_MISMATCH',
          'AlgoBack devolvió una suscripción de otro tenant.');
      }
      if(responseData.plan!==prepared.body!.plan || responseData.ciclo!==prepared.body!.ciclo
        || (responseData.proximo_cobro!==null && responseData.proximo_cobro<dominicanToday())
        || responseData.monto!==(input.cycle==='YEARLY'?prepared.plan!.priceYearly:prepared.plan!.priceMonthly)) {
        await operations.algobackRepository.withTenant(input.tenantId,async sql=>{
          await operations.finishOperation(sql,prepared.operation!,'RECONCILIATION_REQUIRED',
            {subscriptionId:responseData.suscripcion_id},'ALGOBACK_SUBSCRIPTION_TERMS_MISMATCH');
          await persistence.markSubscriptionFailure(sql,{tenantId:input.tenantId,
            status:'RECONCILIATION_REQUIRED',stage:'CREATE_SUBSCRIPTION',
            code:'ALGOBACK_SUBSCRIPTION_TERMS_MISMATCH',correlationId});
        });
        throw new AlgoBackIntegrationError(409,'ALGOBACK_SUBSCRIPTION_TERMS_MISMATCH',
          'El servicio devolvió condiciones diferentes. La contratación necesita reconciliación; no la repitas.');
      }
      const created=await operations.algobackRepository.withTenant(input.tenantId,async sql=>{
        await persistence.saveCreatedSubscription(sql,{tenantId:input.tenantId,
          externalSubscriptionId:responseData.suscripcion_id,
          externalTenantId:responseData.tenant_id,response:responseData,correlationId});
        await operations.finishOperation(sql,prepared.operation!,'SUCCEEDED',
          {subscriptionId:responseData.suscripcion_id,outcome:'CREATED'});
        const link=(await persistence.readSubscriptionLink(sql,input.tenantId))!;
        // Persist the target and ONE money key in the same transaction as #2's
        // correlation. No snapshot or access can authorize this pending charge.
        const charge=await operations.prepareOperation(sql,{id:randomUUID(),tenantId:input.tenantId,
          subscriptionLinkId:link.id,command:'CHARGE_SUBSCRIPTION',correlationId,
          fingerprint:operationFingerprint({tenantId:input.tenantId,command:'CHARGE_SUBSCRIPTION',
            target:`${link.id}:${responseData.suscripcion_id}`,serializedBody:'{}'})});
        if(recoveredExisting) await operations.finishOperation(sql,charge,'FAILED_TERMINAL',{},
          'ALGOBACK_EXISTING_SUBSCRIPTION_REVIEW_REQUIRED');
        return {link,charge};
      });
      await this.saveEntitlement(input.tenantId,created.link,prepared.plan!,responseData,correlationId);
      let initialPayment:'APPROVED'|'DECLINED'|'PENDING'='PENDING';
      let cancellationPending=false;
      try {
        if(recoveredExisting) throw new AlgoBackIntegrationError(409,'ALGOBACK_RECONCILIATION_REQUIRED',
          'La suscripción existente requiere revisión, sin otro cobro automático.');
        const result=await new AlgoBackBillingService(this.client).execute(input.tenantId,created.charge.id);
        if(result.outcome==='DECLINED') {
          initialPayment='DECLINED';
          // Only a definite bank decline authorizes this compensation. Never
          // cancel after a lost/invalid charge response or issue a different key.
          try {
            const cancellation=await this.changeState({tenantId:input.tenantId,action:'cancelar',correlationId});
            cancellationPending=cancellation.confirmationPending
              || cancellation.entitlement?.externalStatus!=='cancelada';
          } catch { cancellationPending=true; }
        }
      } catch { /* Durable money operation retains its key; recovery is read-only below. */ }
      try {
        await this.syncSubscription(input.tenantId,correlationId);
        if(initialPayment!=='DECLINED' && await persistence.provisioningRepository.withTenant(input.tenantId,
          sql=>persistence.initialPaymentConfirmed(sql,input.tenantId))) initialPayment='APPROVED';
      } catch { /* Approved #7 without matching #8 stays pending, never paid access. */ }
      return {...await this.billing(input.tenantId,correlationId,false),initialPayment,cancellationPending};
    });
  }

  async syncSubscription(tenantId:string,correlationId:string=randomUUID()):Promise<EntitlementSnapshot> {
    requireAlgoBack();
    const target=await persistence.provisioningRepository.withTenant(tenantId,
      sql=>persistence.readSubscriptionLink(sql,tenantId));
    if (!target?.externalSubscriptionId) throw new AlgoBackIntegrationError(409,
      'ALGOBACK_SUBSCRIPTION_NOT_LINKED','La suscripción todavía no está creada en AlgoBack.');
    const generation=await persistence.provisioningRepository.withTenant(tenantId,sql=>persistence.currentCreationOperation(sql,tenantId));
    const terminalObservation=config.ALGOBACK_API_W_UPDATED_CONTRACT_ENABLED&&target.provisioningStatus==='RECONCILIATION_REQUIRED'
      ?await persistence.provisioningRepository.withTenant(tenantId,async sql=>(await sql.query<{started_at:string}>(
        'SELECT clock_timestamp()::text AS started_at')).rows[0]!.started_at):null;
    const [catalog,response]=await Promise.all([
      this.catalog.get({requireFresh:true,correlationId}),
      this.client.request({operation:'GET_SUBSCRIPTION',tenantId,correlationId,
        externalId:Number(target.externalSubscriptionId)})
    ]);
    if (response.data.suscripcion_id!==Number(target.externalSubscriptionId)) {
      throw new AlgoBackIntegrationError(502,'ALGOBACK_SUBSCRIPTION_ID_MISMATCH',
        'AlgoBack devolvió otra suscripción.');
    }
    if(response.data.tenant_id!==undefined) {
      const tenant=await persistence.provisioningRepository.withTenant(tenantId,
        sql=>persistence.ensureTenantLink(sql,tenantId));
      if(response.data.tenant_id!==Number(tenant?.externalTenantId)) throw new AlgoBackIntegrationError(502,
        'ALGOBACK_TENANT_IDENTITY_MISMATCH','El servicio de pagos devolvió información de otra empresa.');
    }
    const plan=catalog.plans.find(item=>item.externalPlanCode===response.data.plan);
    if (!plan) throw new AlgoBackIntegrationError(502,'ALGOBACK_PLAN_MAPPING_NOT_FOUND',
      'AlgoBack devolvió un plan sin mapping vigente.');
    const link=await persistence.provisioningRepository.withTenant(tenantId,
      sql=>persistence.saveSubscriptionProjection(sql,{tenantId,data:response.data,correlationId,expectedGeneration:generation?.id??null}));
    if(generation && response.data.estado==='activa'&&response.data.alta_pagada===true) {
      await persistence.provisioningRepository.withTenant(tenantId,async sql=>{
        const unresolved=await persistence.unresolvedSubscriptionCommand(sql,{tenantId,subscriptionLinkId:link.id});
        await persistence.auditTransition(sql,tenantId,correlationId,'ALGOBACK_SIGNUP_RECONCILED',link.id,
          {operationId:generation.id,externalSubscriptionId:response.data.suscripcion_id});
        if(!unresolved) await sql.query("UPDATE algoback_subscription_links SET provisioning_status='READY',last_stage='CURRENT_SIGNUP_CONFIRMED' WHERE tenant_id=$1",[tenantId]);
      });
    }
    const entitlement=await this.saveEntitlement(tenantId,link,plan,response.data,correlationId,generation?.id??null);
    if(terminalObservation)await this.reconcileUnpaidTerminalContract(tenantId,link,response.data,
      generation?.id??null,terminalObservation,correlationId);
    await this.reconcileStateCommands(tenantId,link,response.data.estado,correlationId);
    const managed=await persistence.provisioningRepository.withTenant(tenantId,
      sql=>persistence.requiresInitialPayment(sql,tenantId));
    if(managed) {
      // Only this subscription's official payment ledger is mirrored. The
      // access gate also matches #7's payment ID; a card verification is excluded.
      const payments=await this.client.request({operation:'GET_PAYMENTS',tenantId,correlationId,
        externalId:Number(link.externalSubscriptionId)});
      await persistence.provisioningRepository.withTenant(tenantId,sql=>persistence.upsertPaymentMirrors(sql,{
        tenantId,subscriptionLinkId:link.id,payments:payments.data}));
    }
    return entitlement;
  }

  async changePlan(input:{tenantId:string;localPlanId:string;cycle:Cycle;apply:Apply;correlationId?:string}) {
    requireAlgoBack(); const correlationId=input.correlationId ?? randomUUID();
    const target=await persistence.provisioningRepository.withTenant(input.tenantId,
      sql=>persistence.readSubscriptionLink(sql,input.tenantId));
    if (!target?.externalSubscriptionId) return this.createSubscription(input);
    await this.requireCommercialSubscription(input.tenantId,correlationId);
    const catalog=await this.catalog.get({requireFresh:true,forceRefresh:true,correlationId});
    return operations.algobackRepository.withOperationLock(input.tenantId,'subscription-command',async()=>{
      const tenant=await persistence.provisioningRepository.withTenant(input.tenantId,
        sql=>persistence.ensureTenantLink(sql,input.tenantId));
      if(!tenant?.externalTenantId) throw new AlgoBackIntegrationError(409,'ALGOBACK_TENANT_NOT_LINKED',
        'La empresa todavía no está vinculada al servicio de pagos.');
      await this.requireChargeablePaymentMethod(input.tenantId,Number(tenant.externalTenantId),correlationId);
      const prepared=await persistence.provisioningRepository.withTenant(input.tenantId,async sql=>{
        const link=await persistence.readSubscriptionLink(sql,input.tenantId);
        if (!link?.externalSubscriptionId) throw new Error('ALGOBACK_SUBSCRIPTION_NOT_LINKED');
        if (!isCustomerSelectablePlan(link.requestedPlan)) {
          throw new AlgoBackIntegrationError(403,'ALGOBACK_PLAN_ADMIN_ONLY',
            'Esta suscripción solo puede ser administrada en AlgoBack.');
        }
        const unresolved=await persistence.unresolvedSubscriptionCommand(sql,{
          tenantId:input.tenantId,subscriptionLinkId:link.id});
        if (unresolved) throw new AlgoBackIntegrationError(409,
          unresolved.status==='RECONCILIATION_REQUIRED'
            ? 'ALGOBACK_RECONCILIATION_REQUIRED':'ALGOBACK_COMMAND_IN_PROGRESS',
          'Ya existe un cambio de suscripción pendiente de resolución.');
        if (link.pendingPlan || stateConfirmationPendingStage(link.lastStage)) throw new AlgoBackIntegrationError(409,'ALGOBACK_COMMAND_IN_PROGRESS',
          'Ya existe un cambio de plan pendiente de confirmación.');
        const intent=await persistence.planIntent(sql,{tenantId:input.tenantId,
          localPlanId:input.localPlanId,cycle:input.cycle});
        if (!catalog.plans.some(item=>item.externalPlanCode===intent.externalPlan)) {
          throw new AlgoBackIntegrationError(409,'ALGOBACK_PLAN_MAPPING_NOT_FOUND','Plan no disponible.');
        }
        if(config.ALGOBACK_API_W_UPDATED_CONTRACT_ENABLED&&(link.externalStatus!=='activa'||!await persistence.initialPaymentConfirmed(sql,input.tenantId)))
          throw new AlgoBackIntegrationError(409,'ALGOBACK_PAYMENT_CONFIRMATION_PENDING','Se requiere una suscripción pagada vigente.');
        if(input.apply==='proximo_ciclo'&&!link.nextBillingOn)throw new AlgoBackIntegrationError(409,'ALGOBACK_RENEWAL_UNCONFIRMED','La fecha de renovación no está confirmada.');
        const body={plan:intent.externalPlan,ciclo:intent.externalCycle,aplicar:input.apply};
        const operation=await operations.prepareOperation(sql,{id:randomUUID(),tenantId:input.tenantId,
          subscriptionLinkId:link.id,command:'CHANGE_SUBSCRIPTION_PLAN',correlationId,
          fingerprint:fingerprint({tenantId:input.tenantId,command:'CHANGE_SUBSCRIPTION_PLAN',
            target:link.externalSubscriptionId,body})});
        if (!await operations.claimOperation(sql,operation)) throw new Error('ALGOBACK_UNCERTAIN');
        await persistence.markPendingCommand(sql,{tenantId:input.tenantId,plan:intent.externalPlan,
          cycle:intent.externalCycle,apply:input.apply,stage:'CHANGE_PLAN_PENDING'});
        return {link,operation,body};
      });
      let response:AlgoBackResponse<'CHANGE_SUBSCRIPTION_PLAN'>;
      try {
        response=await this.client.request({operation:'CHANGE_SUBSCRIPTION_PLAN',
          tenantId:input.tenantId,correlationId,externalId:Number(prepared.link.externalSubscriptionId),
          body:prepared.body,beforeAttempt:async()=>operations.algobackRepository.withTenant(
            input.tenantId,sql=>operations.recordAttempt(sql,input.tenantId,prepared.operation.id))});
        if (response.data.suscripcion_id!==Number(prepared.link.externalSubscriptionId)) {
          throw new AlgoBackError('INVALID_RESPONSE','ALGOBACK_SUBSCRIPTION_ID_MISMATCH');
        }
        await operations.algobackRepository.withTenant(input.tenantId,async sql=>{
          await operations.finishOperation(sql,prepared.operation,'SUCCEEDED');
          await persistence.auditTransition(sql,input.tenantId,correlationId,'ALGOBACK_PLAN_CHANGED',
            prepared.link.id,{plan:response.data.plan,cycle:response.data.ciclo,apply:response.data.aplicar??prepared.body.aplicar,
              effectiveOn:prepared.link.nextBillingOn,prorationUnconfirmed:prepared.body.aplicar==='inmediato'&&Boolean(response.data.prorrateo?.cargo)});
        });
      } catch(error) {
        const safe=normalizeAlgoBackError(error); const status=failureStatus(safe);
        await operations.algobackRepository.withTenant(input.tenantId,async sql=>{
          const current=await operations.getOperation(sql,input.tenantId,prepared.operation.id);
          if (current?.status==='IN_FLIGHT') await operations.finishOperation(sql,current,status,{},safe.code,safe.httpStatus,safeDelay(safe));
          if (safe.code==='PLAN_SOLO_CON_RNC') {
            await persistence.rejectPlanChange(sql,{tenantId:input.tenantId,code:safe.code,correlationId});
          } else {
            await persistence.markSubscriptionFailure(sql,{tenantId:input.tenantId,status,
              stage:'CHANGE_PLAN',code:safe.code,correlationId});
          }
        });
        throw safe;
      }
      try {
        const entitlement=await this.syncSubscription(input.tenantId,correlationId);
        return {apply:response.data.aplicar??prepared.body.aplicar,proration:response.data.prorrateo,
          confirmationPending:false as const,entitlement};
      } catch (error) {
        const safe=normalizeAlgoBackError(error);
        await persistence.provisioningRepository.withTenant(input.tenantId,sql=>
          persistence.auditTransition(sql,input.tenantId,correlationId,
            'ALGOBACK_SUBSCRIPTION_SYNC_FAILED',prepared.link.id,
            {stage:'CONFIRM_PLAN_CHANGE',code:safe.code})
        ).catch(()=>undefined);
        return {apply:response.data.aplicar??prepared.body.aplicar,proration:response.data.prorrateo,
          confirmationPending:true as const,entitlement:null};
      }
    });
  }

  async changeState(input:{tenantId:string;action:StateAction;reason?:string;correlationId?:string}) {
    requireAlgoBack(); const correlationId=input.correlationId ?? randomUUID();
    await this.requireCommercialSubscription(input.tenantId,correlationId);
    const initialState=await persistence.provisioningRepository.withTenant(input.tenantId,
      sql=>persistence.initialPaymentState(sql,input.tenantId));
    const uncertainCharge=await persistence.provisioningRepository.withTenant(input.tenantId,sql=>sql.query(
      `SELECT 1 FROM algoback_operations WHERE tenant_id=$1 AND command='CHARGE_SUBSCRIPTION'
       AND status IN ('PENDING','IN_FLIGHT','FAILED_RETRYABLE','RECONCILIATION_REQUIRED') LIMIT 1`,[input.tenantId]));
    const pendingCreation=await persistence.provisioningRepository.withTenant(input.tenantId,sql=>persistence.pendingCreationOperation(sql,input.tenantId));
    if(pendingCreation||uncertainCharge.rowCount || (input.action!=='cancelar' && initialState && initialState!=='APPROVED')) throw new AlgoBackIntegrationError(409,'ALGOBACK_RECONCILIATION_REQUIRED',
      'El cobro inicial debe reconciliarse antes de cambiar el estado de la suscripción.');
    return operations.algobackRepository.withOperationLock(input.tenantId,'subscription-command',async()=>{
      // A #4 read started before a concurrent #3 can arrive after the lock is
      // released. Decide activation/no-op from a read started under this lock.
      const activationState=input.action==='activar'
        ? (await this.requireCommercialSubscription(input.tenantId,correlationId)).externalStatus
        : null;
      const prepared=await persistence.provisioningRepository.withTenant(input.tenantId,async sql=>{
        const link=await persistence.readSubscriptionLink(sql,input.tenantId);
        if (!link?.externalSubscriptionId) throw new AlgoBackIntegrationError(409,
          'ALGOBACK_SUBSCRIPTION_NOT_LINKED','La suscripción todavía no está creada en AlgoBack.');
        if (!isCustomerSelectablePlan(link.requestedPlan)) {
          throw new AlgoBackIntegrationError(403,'ALGOBACK_PLAN_ADMIN_ONLY',
            'Esta suscripción solo puede ser administrada en AlgoBack.');
        }
        if(input.action==='cancelar' && link.externalStatus==='cancelada') return {alreadyCancelled:true as const,link,operation:null,body:null};
        const unresolved=await persistence.unresolvedSubscriptionCommand(sql,{
          tenantId:input.tenantId,subscriptionLinkId:link.id});
        if (unresolved) throw new AlgoBackIntegrationError(409,
          unresolved.status==='RECONCILIATION_REQUIRED'
            ? 'ALGOBACK_RECONCILIATION_REQUIRED':'ALGOBACK_COMMAND_IN_PROGRESS',
          'Ya existe un cambio de suscripción pendiente de resolución.');
        if (link.lastStage?.startsWith('STATE_') && link.lastStage.endsWith('_PENDING')) {
          throw new AlgoBackIntegrationError(409,'ALGOBACK_COMMAND_IN_PROGRESS',
            'El último cambio de estado todavía no ha sido confirmado.');
        }
        if (link.lastErrorCode && link.provisioningStatus==='RECONCILIATION_REQUIRED') {
          throw new AlgoBackIntegrationError(409,'ALGOBACK_RECONCILIATION_REQUIRED',
            'Existe una operación pendiente de reconciliación.');
        }
        if(input.action==='activar') {
          if(activationState==='activa') return {alreadyActive:true as const,link,operation:null,body:null};
          if(!['cancelada_pendiente','suspendida'].includes(activationState??''))
            throw new AlgoBackIntegrationError(409,'ALGOBACK_RESUME_STATE_NOT_ALLOWED',
              'AlgoBack no confirma una cancelación programada ni una suspensión reactivable. Actualiza el estado.');
          if(await this.cardDeletionWindowExpiresAt(sql,input.tenantId))
            throw new AlgoBackIntegrationError(409,'ALGOBACK_CARD_MANAGEMENT_IN_PROGRESS',
              'Espera a que venza la autorización de eliminación de tarjetas y actualiza el estado antes de reactivar.');
        }
        const body={accion:input.action,...(input.reason?{motivo:input.reason}:{})};
        const operation=await operations.prepareOperation(sql,{id:randomUUID(),tenantId:input.tenantId,
          subscriptionLinkId:link.id,command:'CHANGE_SUBSCRIPTION_STATE',correlationId,
          fingerprint:fingerprint({tenantId:input.tenantId,command:'CHANGE_SUBSCRIPTION_STATE',
            target:link.externalSubscriptionId,body})});
        if (!await operations.claimOperation(sql,operation)) throw new Error('ALGOBACK_UNCERTAIN');
        await persistence.auditTransition(sql,input.tenantId,correlationId,'ALGOBACK_STATE_REQUESTED',operation.id,
          {operationId:operation.id,requestedAction:input.action});
        await persistence.markPendingCommand(sql,{tenantId:input.tenantId,
          stage:`STATE_${input.action.toUpperCase()}_PENDING`});
        return {link,operation,body};
      });
      if('alreadyActive' in prepared) return {state:'activa' as const,confirmationPending:false,entitlement:null};
      if('alreadyCancelled' in prepared) return {state:'cancelada' as const,confirmationPending:false,entitlement:null};
      let response:AlgoBackResponse<'CHANGE_SUBSCRIPTION_STATE'>;
      try {
        response=await this.client.request({operation:'CHANGE_SUBSCRIPTION_STATE',
          tenantId:input.tenantId,correlationId,externalId:Number(prepared.link.externalSubscriptionId),
          body:prepared.body,beforeAttempt:async()=>operations.algobackRepository.withTenant(
            input.tenantId,sql=>operations.recordAttempt(sql,input.tenantId,prepared.operation.id))});
        if (response.data.suscripcion_id!==Number(prepared.link.externalSubscriptionId)) {
          throw new AlgoBackError('INVALID_RESPONSE','ALGOBACK_SUBSCRIPTION_ID_MISMATCH');
        }
        await operations.algobackRepository.withTenant(input.tenantId,async sql=>{
          await operations.finishOperation(sql,prepared.operation,'SUCCEEDED',{
            subscriptionId:response.data.suscripcion_id});
          await persistence.auditTransition(sql,input.tenantId,correlationId,
            input.action==='cancelar'?'ALGOBACK_CANCELLATION_REQUESTED':
              input.action==='activar'?'ALGOBACK_SUBSCRIPTION_ACTIVATED':'ALGOBACK_SUBSCRIPTION_SUSPENDED',
            prepared.link.id,{state:response.data.estado,operationId:prepared.operation.id,
              externalSubscriptionId:response.data.suscripcion_id});
        });
      } catch(error) {
        const safe=normalizeAlgoBackError(error); const status=failureStatus(safe);
        await operations.algobackRepository.withTenant(input.tenantId,async sql=>{
          const current=await operations.getOperation(sql,input.tenantId,prepared.operation.id);
          if (current?.status==='IN_FLIGHT') await operations.finishOperation(sql,current,status,{},safe.code,safe.httpStatus,safeDelay(safe));
          await persistence.markSubscriptionFailure(sql,{tenantId:input.tenantId,status,
            stage:`STATE_${input.action.toUpperCase()}_PENDING`,code:safe.code,correlationId});
        });
        if(input.action==='activar' && status==='FAILED_TERMINAL' && stateRejected(safe.httpStatus,safe.code))
          throw new AlgoBackIntegrationError(safe.httpStatus!,safe.code,
            safe.code==='SIN_TARJETA'||safe.code==='TARJETA_VENCIDA'
              ? 'AlgoBack rechazó la reactivación por el método de pago. Revisa tus tarjetas.'
              : 'AlgoBack rechazó la reactivación. Actualiza el estado antes de volver a solicitarla.');
        throw safe;
      }
      try {
        const entitlement=await this.syncSubscription(input.tenantId,correlationId);
        const finalCancellation=input.action==='cancelar' && response.data.estado==='cancelada'
          && entitlement.externalStatus==='expirada';
        return {state:entitlement.externalStatus,
          confirmationPending:!this.stateMatchesAction(input.action,entitlement.externalStatus) && !finalCancellation,entitlement};
      } catch (error) {
        const safe=normalizeAlgoBackError(error);
        await persistence.provisioningRepository.withTenant(input.tenantId,sql=>
          persistence.auditTransition(sql,input.tenantId,correlationId,
            'ALGOBACK_SUBSCRIPTION_SYNC_FAILED',prepared.link.id,
            {stage:'CONFIRM_STATE_CHANGE',code:safe.code})
        ).catch(()=>undefined);
        return {state:response.data.estado,confirmationPending:true as const,entitlement:null};
      }
    });
  }

  private async requireChargeablePaymentMethod(tenantId:string,externalTenantId:number,correlationId:string) {
    const paymentMethod=await this.client.request({operation:'GET_PAYMENT_METHOD',tenantId,correlationId,
      externalId:externalTenantId});
    if(paymentMethod.data.tenant_id!==externalTenantId) throw new AlgoBackIntegrationError(502,
      'ALGOBACK_TENANT_IDENTITY_MISMATCH','El servicio de pagos devolvió información de otra empresa.');
    if(!paymentMethod.data.apta_para_cobro) throw new AlgoBackIntegrationError(409,
      'ALGOBACK_PAYMENT_METHOD_REQUIRED','Agrega una tarjeta activa y vigente antes de contratar el plan.');
    return paymentMethod.data;
  }

  /** Read-only commercial summary. Null amounts are unknown, never zero tax. */
  async previewPlanSelection(input:{tenantId:string;localPlanId:string;cycle:Cycle;apply?:Apply}) {
    requireAlgoBack(); const correlationId=randomUUID();
    const catalog=await this.catalog.get({requireFresh:true,forceRefresh:true,correlationId});
    const plan=catalog.plans.find(item=>item.localPlanId===input.localPlanId
      && isCustomerSelectablePlan(item.externalPlanCode));
    if(!plan) throw new AlgoBackIntegrationError(409,'ALGOBACK_PLAN_MAPPING_NOT_FOUND','Plan no disponible.');
    const context=await persistence.provisioningRepository.withTenant(input.tenantId,async sql=>{
      const link=await persistence.readSubscriptionLink(sql,input.tenantId);
      return {link,tenant:await persistence.ensureTenantLink(sql,input.tenantId),
        intent:link?.externalSubscriptionId?null:await persistence.planIntent(sql,{
          tenantId:input.tenantId,localPlanId:input.localPlanId,cycle:input.cycle})};
    });
    const renewed=config.ALGOBACK_API_W_UPDATED_CONTRACT_ENABLED&&['cancelada','expirada'].includes(context.link?.externalStatus??'');
    const mode=context.link?.externalSubscriptionId&&!renewed?'CHANGE' as const:'CREATE' as const;
    const firstChargeOn=null;
    let updatedBlock:string|null=null;
    if(config.ALGOBACK_API_W_UPDATED_CONTRACT_ENABLED&&context.link) {
      try {
        if(mode==='CREATE')await persistence.provisioningRepository.withTenant(input.tenantId,sql=>this.requireSignupReady(sql,input.tenantId,context.link!));
        else if(context.link.externalStatus!=='activa'||context.link.pendingPlan||context.link.provisioningStatus!=='READY'
          ||await persistence.provisioningRepository.withTenant(input.tenantId,sql=>persistence.unresolvedSubscriptionCommand(sql,{tenantId:input.tenantId,subscriptionLinkId:context.link!.id})))
          updatedBlock='ALGOBACK_RECONCILIATION_REQUIRED';
        else if(stateConfirmationPendingStage(context.link.lastStage))
          updatedBlock='ALGOBACK_COMMAND_IN_PROGRESS';
        else if(input.apply==='proximo_ciclo'&&!context.link.nextBillingOn)
          updatedBlock='ALGOBACK_RENEWAL_UNCONFIRMED';
      } catch(error) {
        updatedBlock=error instanceof AlgoBackIntegrationError?error.code:'ALGOBACK_RECONCILIATION_REQUIRED';
      }
    }
    const blockedReason=config.ALGOBACK_API_W_UPDATED_CONTRACT_ENABLED?(!context.tenant?.externalTenantId?'ALGOBACK_TENANT_NOT_LINKED':updatedBlock)
      :mode==='CHANGE'?'ALGOBACK_PLAN_CHANGE_REVIEW_REQUIRED'

      :!context.tenant?.externalTenantId?'ALGOBACK_TENANT_NOT_LINKED'
      :context.link && !['PENDING','FAILED_RETRYABLE'].includes(context.link.provisioningStatus)
        ?'ALGOBACK_RECONCILIATION_REQUIRED':null;
    const method=blockedReason?null:await this.requireChargeablePaymentMethod(input.tenantId,
      Number(context.tenant?.externalTenantId),correlationId);
    return {mode,planId:plan.localPlanId,planName:plan.name,cycle:input.cycle,
      baseAmount:input.cycle==='YEARLY'?plan.priceYearly:plan.priceMonthly,currency:plan.currency,
      taxAmount:null,totalAmount:null,firstChargeOn,renewalOn:mode==='CHANGE'?context.link?.nextBillingOn??null:null,
      methodId:method?.tarjeta?.metodo_pago_id??null,
      paymentMethod:method?.tarjeta?.texto??context.link?.maskedRecurringCard??null,apply:input.apply??'inmediato',
      currentPlan:context.link?.requestedPlan??null,currentCycle:context.link?.requestedCycle??null,
      canSubmit:blockedReason===null,blockedReason};
  }

  /** Web selection must never infer a safe repricing/proration from a command response. */
  async confirmPlanSelection(input:{tenantId:string;localPlanId:string;cycle:Cycle;apply?:Apply;expectedSelection:PlanSelectionExpectation}) {
    const preview=await this.previewPlanSelection(input);
    if(!preview.canSubmit) throw new AlgoBackIntegrationError(409,preview.blockedReason!,
      preview.mode==='CHANGE'?'El cambio de plan necesita condiciones de facturación confirmadas antes de continuar.'
        :'La contratación necesita una fecha de primer cobro válida y revisión de facturación.');
    if(preview.baseAmount!==input.expectedSelection.baseAmount||preview.methodId!==input.expectedSelection.methodId)
      throw new AlgoBackIntegrationError(409,'ALGOBACK_SELECTION_CHANGED','Las condiciones cambiaron. Revisa nuevamente el resumen.');
    if(preview.mode==='CHANGE') {
      const change=await this.changePlan({...input,apply:input.apply??'inmediato'});
      return {...await this.billing(input.tenantId,undefined,false),planChangeResult:change};
    }
    return this.createSubscription(input);
  }

  async billing(tenantId:string,correlationId:string=randomUUID(),refresh=true,checkPaymentMethod=false) {
    requireAlgoBack();
    let link=await persistence.provisioningRepository.withTenant(tenantId,
      sql=>persistence.readSubscriptionLink(sql,tenantId));
    let freshness:'ABSENT'|'FRESH'|'STALE'|'EXPIRED'=link?.lastSyncedAt
      ? (dateAge(link.lastSyncedAt)<=config.ALGOBACK_PLAN_CATALOG_FRESH_MS?'FRESH':
        dateAge(link.lastSyncedAt)<=config.ALGOBACK_ENTITLEMENT_MAX_AGE_MS?'STALE':'EXPIRED'):'ABSENT';
    const unresolvedState=link && await persistence.provisioningRepository.withTenant(tenantId,sql=>persistence.unresolvedSubscriptionCommand(sql,{tenantId,subscriptionLinkId:link!.id}));
    const pendingPayment=link?.externalSubscriptionId && await persistence.provisioningRepository.withTenant(tenantId,async sql=>
      await persistence.requiresInitialPayment(sql,tenantId) && !await persistence.initialPaymentConfirmed(sql,tenantId));
    const hasUnconfirmedCommand=Boolean(unresolvedState) || Boolean(pendingPayment) || Boolean(link?.pendingPlan)
      || Boolean(link?.lastStage?.startsWith('STATE_') && link.lastStage.endsWith('_PENDING'));
    if (refresh && link?.externalSubscriptionId && (freshness!=='FRESH' || hasUnconfirmedCommand)) {
      try { await this.syncSubscription(tenantId,correlationId); }
      catch { /* read endpoint may use the last confirmed projection */ }
      link=await persistence.provisioningRepository.withTenant(tenantId,
        sql=>persistence.readSubscriptionLink(sql,tenantId));
      freshness=link?.lastSyncedAt
        ? (dateAge(link.lastSyncedAt)<=config.ALGOBACK_PLAN_CATALOG_FRESH_MS?'FRESH':
          dateAge(link.lastSyncedAt)<=config.ALGOBACK_ENTITLEMENT_MAX_AGE_MS?'STALE':'EXPIRED'):'ABSENT';
    }
    const target=await persistence.provisioningRepository.withTenant(tenantId,
      sql=>persistence.ensureTenantLink(sql,tenantId));
    // A link prepared before #21 is not a remote subscription. A rejected
    // precheck must leave the valid registration trial able to try again.
    if (link && !link.externalSubscriptionId && link.provisioningStatus==='PENDING'
        && await tenantInRegistrationTrial(tenantId)) link=null;
    let chargeStatus:{failedAttempts:number|null;lastError:string|null;lastPaymentStatus:string|null}|null=null;
    if (link?.externalSubscriptionId) {
      try {
        const observedGeneration=await persistence.provisioningRepository.withTenant(tenantId,sql=>persistence.currentCreationOperation(sql,tenantId));
        const remote=await this.client.request({operation:'GET_SUBSCRIPTION',tenantId,correlationId,
          externalId:Number(link.externalSubscriptionId)});
        if (remote.data.suscripcion_id===Number(link.externalSubscriptionId)
            && (remote.data.tenant_id===undefined || remote.data.tenant_id===Number(target?.externalTenantId))) {
          const previousProjection=link;
          {
            // A current-life payment can change without a plan/date change.
            // Persist the authenticated read before any optional follow-up fails.
            link=await persistence.provisioningRepository.withTenant(tenantId,sql=>persistence.saveSubscriptionProjection(sql,{
              tenantId,data:remote.data,correlationId,expectedGeneration:observedGeneration?.id??null}));
            freshness='FRESH';
          }
          if (remote.data.pagos_recientes) {
            chargeStatus={failedAttempts:remote.data.intentos_cobro_fallidos ?? null,
              lastError:remote.data.ultimo_error_cobro ?? null,
              lastPaymentStatus:remote.data.pagos_recientes?.[0]?.estado ?? null};
          }
          if (remote.data.estado!==previousProjection.externalStatus || remote.data.plan!==previousProjection.requestedPlan
              || remote.data.ciclo!==previousProjection.requestedCycle || remote.data.proximo_cobro!==previousProjection.nextBillingOn
              || remote.data.monto!==Number(previousProjection.externalAmount) || remote.data.moneda!==previousProjection.externalCurrency
              || (remote.data.tarjeta_recurrente!==undefined
                && remote.data.tarjeta_recurrente!==previousProjection.maskedRecurringCard)) {
            await this.syncSubscription(tenantId,correlationId);
            link=await persistence.provisioningRepository.withTenant(tenantId,
              sql=>persistence.readSubscriptionLink(sql,tenantId));
            freshness=link?.lastSyncedAt
              ? (dateAge(link.lastSyncedAt)<=config.ALGOBACK_PLAN_CATALOG_FRESH_MS?'FRESH':
                dateAge(link.lastSyncedAt)<=config.ALGOBACK_ENTITLEMENT_MAX_AGE_MS?'STALE':'EXPIRED'):'ABSENT';
          }
        }
      } catch { /* health remains unknown; the confirmed projection is still shown */ }
    }
    let selectedPaymentMethod:{brand:string;last4:string;expiresOn:string|null;chargeable:boolean}|undefined;
    let paymentMethodCheck:{chargeable:boolean|null;methodId:number|null}|undefined;
    if(checkPaymentMethod) {
      paymentMethodCheck={chargeable:null,methodId:null};
      if(target?.externalTenantId && subscriptionBillingMode(link?.requestedPlan ?? null)!=='INTERNAL') {
        try {
          const remote=await this.client.request({operation:'GET_PAYMENT_METHOD',tenantId,correlationId,
            externalId:Number(target.externalTenantId)});
          if(remote.data.tenant_id===Number(target.externalTenantId)) {
            // #21 proves chargeability/expiry, not verification or a subscription binding.
            if(remote.data.tarjeta) selectedPaymentMethod={brand:remote.data.tarjeta.marca,last4:remote.data.tarjeta.ultimos_4,expiresOn:remote.data.tarjeta.vence,chargeable:remote.data.apta_para_cobro};
            paymentMethodCheck={chargeable:remote.data.apta_para_cobro,
              methodId:remote.data.tarjeta?.metodo_pago_id ?? null};
          }
        } catch { /* Unknown is not an empty list and never enables contracting. */ }
      }
    }
    const recovery=await persistence.provisioningRepository.withTenant(tenantId,
      sql=>persistence.initialChargeOperation(sql,tenantId));
    const recoverable=recovery && ['PENDING','IN_FLIGHT','FAILED_RETRYABLE','RECONCILIATION_REQUIRED'].includes(recovery.status);
    const pending=link && await persistence.provisioningRepository.withTenant(tenantId,async sql=>
      await persistence.unresolvedSubscriptionCommand(sql,{tenantId,subscriptionLinkId:link!.id})??await persistence.pendingCreationOperation(sql,tenantId)
        ??(await sql.query<import('./algoback.types.js').OperationRow>(`SELECT * FROM algoback_operations
          WHERE tenant_id=$1 AND subscription_link_id=$2 AND command='CHARGE_SUBSCRIPTION'
          AND status IN ('PENDING','IN_FLIGHT','FAILED_RETRYABLE','RECONCILIATION_REQUIRED') ORDER BY created_at DESC,id DESC LIMIT 1`,[tenantId,link!.id])).rows[0]??null);
    const stateConfirmationPending=Boolean(pending)||Boolean(link?.pendingPlan&&link.pendingApply==='inmediato') || Boolean(link?.lastStage?.startsWith('STATE_') && link.lastStage.endsWith('_PENDING'));
    const pendingOperation=pending?{type:pending.command==='CHANGE_SUBSCRIPTION_STATE'?'STATE_CHANGE' as const:pending.command==='CREATE_SUBSCRIPTION'?'SIGNUP' as const:pending.command==='CHARGE_SUBSCRIPTION'?'PAYMENT' as const:'PLAN_CHANGE' as const,status:pending.status}:null;
    // This describes outstanding confirmation, not payment/access or card permission.
    // A terminal state cannot prove an unknown intent or a lost cancellation.
    const stateProof=pending?.command==='CHANGE_SUBSCRIPTION_STATE'
      && pending.status==='RECONCILIATION_REQUIRED' && freshness==='FRESH'
      && ['cancelada','expirada'].includes(link?.externalStatus??'')
      ? await persistence.provisioningRepository.withTenant(tenantId,sql=>
        this.stateCommandConfirmation(sql,tenantId,link!,pending,link!.externalStatus!)):null;
    const escalation=pending?await persistence.provisioningRepository.withTenant(tenantId,sql=>sql.query<{required:boolean}>(
      `SELECT COALESCE(started_at,created_at)<=clock_timestamp()-$3::int*interval '1 day' AS required FROM algoback_operations WHERE tenant_id=$1 AND id=$2`,
      [tenantId,pending.id,config.ALGOBACK_RECOVERY_ESCALATION_DAYS])):null;
    const reconciliation=pending?.command==='CREATE_SUBSCRIPTION'&&!link?.externalSubscriptionId
      ?{status:'BLOCKED' as const,reason:'EVIDENCE_REQUIRED' as const,missingEvidence:'EXTERNAL_SUBSCRIPTION_ID' as const}
      :stateProof && !stateProof.confirmed
      ? {status:'BLOCKED' as const,reason:'EVIDENCE_REQUIRED' as const,missingEvidence:stateProof.missingEvidence,...(escalation?.rows[0]?.required?{recoveryRequired:true}:{})}
      : stateConfirmationPending || recoverable || link?.provisioningStatus==='RECONCILIATION_REQUIRED'
        ? {status:'PENDING' as const,...(escalation?.rows[0]?.required?{recoveryRequired:true}:{}),reason:recoverable?'PAYMENT_CONFIRMATION_PENDING' as const:'REQUEST_CONFIRMATION_PENDING' as const}
        : {status:'COMPLETED' as const,reason:null};
    const registrationTrial=!link?.externalSubscriptionId && await tenantInRegistrationTrial(tenantId);
    // A legitimate registration trial may need its existing tenant-provisioning
    // flow before requesting the read token. A cancelled historical link never does.
    const listAllowed=registrationTrial
      ?!target || ['PENDING','TENANT_CREATED','WAITING_FISCAL_ID','FAILED_RETRYABLE','READY','LINKED'].includes(target.provisioningStatus)
      :Boolean(target?.externalTenantId && link?.externalSubscriptionId && !stateConfirmationPending
        && ['READY','PAYMENT_SETUP_PENDING'].includes(link.provisioningStatus)
        && ['activa','suspendida','vencida'].includes(link.externalStatus??''));
    const pendingMoney=link?await persistence.provisioningRepository.withTenant(tenantId,sql=>sql.query(`SELECT 1 FROM algoback_operations
      WHERE tenant_id=$1 AND subscription_link_id=$2 AND command='CHARGE_SUBSCRIPTION'
      AND status IN ('PENDING','IN_FLIGHT','FAILED_RETRYABLE','RECONCILIATION_REQUIRED') LIMIT 1`,[tenantId,link!.id])):null;
    const updatedCards=config.ALGOBACK_API_W_UPDATED_CONTRACT_ENABLED&&Boolean(target?.externalTenantId)&&subscriptionBillingMode(link?.requestedPlan??null)!=='INTERNAL';
    const paymentMethodActions={canList:updatedCards||listAllowed,canAdd:updatedCards||listAllowed,
      canDelete:updatedCards?Boolean(!stateConfirmationPending&&!recoverable&&!pendingMoney?.rowCount&&(!link?.externalSubscriptionId||['cancelada_pendiente','cancelada','expirada'].includes(link.externalStatus??''))):listAllowed&&!link?.externalSubscriptionId,
      canMakeDefault:updatedCards||listAllowed,...(config.ALGOBACK_API_W_UPDATED_CONTRACT_ENABLED?{canReplaceLinked:false}:{})};
    const cardDeletionWindowExpiresAt=this.contractEnabled&&target?.externalTenantId
      ? await persistence.provisioningRepository.withTenant(tenantId,sql=>this.cardDeletionWindowExpiresAt(sql,tenantId))
      : null;
    let canContract=false;
    let contractBlockedReason:'CARD_MANAGEMENT_IN_PROGRESS'|'RECONCILIATION_REQUIRED'|'EXISTING_SUBSCRIPTION'|null=null;
    if(config.ALGOBACK_API_W_UPDATED_CONTRACT_ENABLED&&target?.externalTenantId) {
      try {
        if(link)await persistence.provisioningRepository.withTenant(tenantId,sql=>this.requireSignupReady(sql,tenantId,link!));
        canContract=true;
      } catch(error) {
        contractBlockedReason=error instanceof AlgoBackIntegrationError&&error.code==='ALGOBACK_CARD_MANAGEMENT_IN_PROGRESS'?'CARD_MANAGEMENT_IN_PROGRESS'
          :error instanceof AlgoBackIntegrationError&&error.code==='YA_SUSCRITO'?'EXISTING_SUBSCRIPTION':'RECONCILIATION_REQUIRED';
      }
    }
    const cycleAmount=link?await persistence.provisioningRepository.withTenant(tenantId,sql=>sql.query<{amount:number|null}>(
      `SELECT (metadata->>'montoCiclo')::numeric::float8 AS amount FROM audit_logs WHERE tenant_id=$1 AND action='ALGOBACK_SUBSCRIPTION_SYNCED' AND metadata->>'externalSubscriptionId'=$2 ORDER BY created_at DESC,id DESC LIMIT 1`,
      [tenantId,link!.externalSubscriptionId])):null;
    return link?{
      authority:'ALGOBACK' as const,provisioningStatus:link.provisioningStatus,
      updatedContractEnabled:config.ALGOBACK_API_W_UPDATED_CONTRACT_ENABLED,canContract,contractBlockedReason,
      subscriptionLinked:Boolean(link.externalSubscriptionId),cardDeletionWindowExpiresAt,stateConfirmationPending,pendingOperation,reconciliation,paymentMethodActions,
      state:link.externalStatus,plan:link.requestedPlan,cycle:link.requestedCycle,
      billingMode:subscriptionBillingMode(link.requestedPlan),
      initialPayment:await persistence.provisioningRepository.withTenant(tenantId,sql=>persistence.initialPaymentState(sql,tenantId)),
      ...(recoverable?{initialChargeOperationId:recovery.id}:{}),
      amount:link.externalAmount,cycleAmount:cycleAmount?.rows[0]?.amount??null,currency:link.externalCurrency,nextBillingOn:link.nextBillingOn,
      billingDateStatus:!link.nextBillingOn?'UNKNOWN' as const:link.nextBillingOn<dominicanToday()?'OVERDUE' as const
        :link.nextBillingOn===dominicanToday()?'DUE' as const:'UPCOMING' as const,
      recurringCard:link.maskedRecurringCard,pendingChange:link.pendingPlan?{
        plan:link.pendingPlan,cycle:link.pendingCycle,apply:link.pendingApply}:null,
      freshness,lastConfirmedAt:link.lastSyncedAt,chargeStatus,
      ...(paymentMethodCheck?{paymentMethodCheck}:{}),...(selectedPaymentMethod?{selectedPaymentMethod}:{}),
      canChargeNow:Boolean((recoverable&&!await persistence.provisioningRepository.withTenant(tenantId,sql=>persistence.initialPaymentConfirmed(sql,tenantId))) || (isCustomerSelectablePlan(link.requestedPlan)
        && link.firstChargeOn && link.firstChargeOn>dominicanToday()
        && link.nextBillingOn && link.nextBillingOn>dominicanToday()
        && link.externalStatus==='activa' && link.maskedRecurringCard && chargeStatus
        && chargeStatus.lastPaymentStatus!=='completado' && chargeStatus.lastPaymentStatus!=='pendiente'))
    }:{authority:'ALGOBACK' as const,provisioningStatus:target?.provisioningStatus ?? 'PENDING',
      updatedContractEnabled:config.ALGOBACK_API_W_UPDATED_CONTRACT_ENABLED,canContract,contractBlockedReason,subscriptionLinked:false,freshness:'ABSENT' as const,paymentMethodActions,stateConfirmationPending,pendingOperation,reconciliation,
      ...(paymentMethodCheck?{paymentMethodCheck}:{}),...(selectedPaymentMethod?{selectedPaymentMethod}:{})};
  }

  async integrationStatus(tenantId:string) {
    requireAlgoBack();
    const [target,link]=await persistence.provisioningRepository.withTenant(tenantId,async sql=>{
      const target=await persistence.ensureTenantLink(sql,tenantId);
      return [target,await persistence.readSubscriptionLink(sql,tenantId)] as const;
    });
    return {
      authority:'ALGOBACK' as const,
      provisioningStatus:link?.provisioningStatus ?? target?.provisioningStatus ?? 'PENDING',
      tenantLinked:Boolean(target?.externalTenantId),subscriptionLinked:Boolean(link?.externalSubscriptionId),
      paymentSetupPending:link?.provisioningStatus==='PAYMENT_SETUP_PENDING',
      reconciliationRequired:(link?.provisioningStatus ?? target?.provisioningStatus)==='RECONCILIATION_REQUIRED',
      lastStage:link?.lastStage ?? target?.lastStage ?? null,
      lastErrorCode:link?.lastErrorCode ?? target?.lastErrorCode ?? null
    };
  }

  async payments(tenantId:string,input:{page:number;desde?:string;hasta?:string;q?:string;status?:string;method?:string},correlationId:string=randomUUID()) {
    requireAlgoBack(); const limit=25;
    const link=await persistence.provisioningRepository.withTenant(tenantId,
      sql=>persistence.readSubscriptionLink(sql,tenantId));
    if (!link?.externalSubscriptionId) throw new AlgoBackIntegrationError(409,
      'ALGOBACK_SUBSCRIPTION_NOT_LINKED','La suscripción todavía no está creada en AlgoBack.');
    let stale=false;
    let remotePage:{ids:number[];total:number}|undefined;
    const filtered=Boolean(input.q||input.status||input.method);
    if(!filtered) {
    try {
      const response=await this.client.request({operation:'GET_PAYMENTS',tenantId,correlationId,
        externalId:Number(link.externalSubscriptionId),query:{page:input.page,...(input.desde?{desde:input.desde}:{}),...(input.hasta?{hasta:input.hasta}:{})}});
      remotePage={ids:response.data.map(payment=>payment.pago_id),total:response.paginacion.total};
      await persistence.provisioningRepository.withTenant(tenantId,
        sql=>persistence.upsertPaymentMirrors(sql,{tenantId,subscriptionLinkId:link.id,
          payments:response.data}));
    } catch (error) {
      const safe=normalizeAlgoBackError(error);
      if (safe.code==='ALGOBACK_PAYMENT_IDENTITY_COLLISION') {
        await persistence.provisioningRepository.withTenant(tenantId,sql=>
          persistence.markSubscriptionFailure(sql,{tenantId,status:'RECONCILIATION_REQUIRED',
            stage:'PAYMENT_MIRROR',code:safe.code,correlationId})
        );
        throw new AlgoBackIntegrationError(409,'ALGOBACK_RECONCILIATION_REQUIRED',
          'El historial externo requiere reconciliación antes de continuar.');
      }
      stale=true;
    }
    }
    const result=await persistence.provisioningRepository.withTenant(tenantId,
      sql=>persistence.readPaymentMirrors(sql,{tenantId,...input,page:!filtered&&remotePage?1:input.page,limit,
        ...(!filtered&&remotePage?{paymentIds:remotePage.ids,desde:undefined,hasta:undefined}:{})}));
    if (stale && result.total===0) throw new AlgoBackIntegrationError(503,
      'ALGOBACK_PAYMENTS_UNAVAILABLE','No fue posible consultar el estado de cuenta.');
    return {...result,page:input.page,total:!filtered&&remotePage?remotePage.total:result.total,stale,
      scope:filtered||!remotePage?'CONFIRMED_MIRROR':'REMOTE_PAGE',
      ...(remotePage?{remoteTotal:remotePage.total}:{})};
  }

  private stateMatchesAction(action:StateAction,state:string):boolean {
    return action==='cancelar'?['cancelada','cancelada_pendiente'].includes(state)
      :state===(action==='activar'?'activa':'suspendida');
  }

  /** Shared proof reader: presentation must not call a live lock an evidence failure. */
  async stateCommandIntent(sql:PoolClient,tenantId:string,
    link:persistence.SubscriptionLinkRow,operation:import('./algoback.types.js').OperationRow):Promise<StateAction|undefined> {
    const audit=await sql.query<{action:StateAction}>(
      `SELECT metadata->>'requestedAction' AS action FROM audit_logs
       WHERE tenant_id=$1 AND action='ALGOBACK_STATE_REQUESTED' AND request_id=$2
         AND metadata->>'operationId'=$3 LIMIT 1`,[tenantId,operation.correlation_id,operation.id]);
    let action=audit.rows[0]?.action;
    if(!['cancelar','activar','suspender'].includes(action??'')) action=undefined;
    // Historical standard web payloads can be proved by their immutable
    // fingerprint. An unknown/custom reason is never guessed.
    if(!action) {
      for(const candidate of ['cancelar','activar','suspender'] as const) {
        const reason=candidate==='cancelar'?'Cancelación solicitada por el propietario.'
          :candidate==='activar'?'Reactivación solicitada por el propietario.':null;
        for(const body of [{accion:candidate},...(reason?[{accion:candidate,motivo:reason}]:[])]) {
          if(fingerprint({tenantId,command:'CHANGE_SUBSCRIPTION_STATE',target:link.externalSubscriptionId!,body})===operation.fingerprint) action=candidate;
        }
      }
    }
    return action;
  }

  private async stateCommandConfirmation(sql:PoolClient,tenantId:string,
    link:persistence.SubscriptionLinkRow,operation:import('./algoback.types.js').OperationRow,state:string) {
    const action=await this.stateCommandIntent(sql,tenantId,link,operation);
    if(!action) return {confirmed:false as const,missingEvidence:'REQUEST_INTENT' as const};
    let priorConfirmation:{id:string}|undefined;
    if(action==='cancelar' && state==='expirada') {
      // Expiry is not cancellation. Reuse a verified #4 observation
      // missed under a live lock, tied to its immutable entitlement,
      // exact tenant/link/external ID and a time after this request.
      const evidence=await sql.query<{id:string}>(
        `SELECT confirmed.id FROM audit_logs confirmed
         JOIN audit_logs entitlement ON entitlement.tenant_id=confirmed.tenant_id
           AND entitlement.request_id=confirmed.request_id
           AND entitlement.action='ALGOBACK_ENTITLEMENT_CONFIRMED'
         JOIN subscription_entitlement_snapshots snapshot
           ON snapshot.tenant_id=entitlement.tenant_id AND snapshot.id=entitlement.entity_id
         JOIN algoback_operations operation ON operation.tenant_id=confirmed.tenant_id AND operation.id=$2
         WHERE confirmed.tenant_id=$1 AND confirmed.action='ALGOBACK_SUBSCRIPTION_SYNCED'
           AND confirmed.entity_type='algoback_subscription' AND confirmed.metadata->>'state'='cancelada'
           AND entitlement.entity_type='subscription_entitlement'
           AND entitlement.metadata->>'externalStatus'='cancelada'
           AND entitlement.metadata->>'externalSubscriptionId'=$3
           AND snapshot.subscription_link_id=operation.subscription_link_id
           AND snapshot.external_status='cancelada'
           AND confirmed.created_at>=COALESCE(operation.started_at,operation.created_at)
           AND entitlement.created_at>=COALESCE(operation.started_at,operation.created_at)
         ORDER BY confirmed.created_at DESC LIMIT 1`,[tenantId,operation.id,link.externalSubscriptionId]);
      priorConfirmation=evidence.rows[0];
    }
    if(!this.stateMatchesAction(action,state) && !priorConfirmation) return {confirmed:false as const,
      missingEvidence:action==='cancelar' && state==='expirada'?'FINAL_CANCELLATION_CONFIRMATION' as const:'STATE_CONFIRMATION' as const};
    return {confirmed:true as const,action,priorConfirmation};
  }

  /**
   * An ended, never-paid contract permits #2 under the updated contract. Close
   * only the technical lock of a completed legacy #5/HTTP200 schema failure.
   * This does NOT prove the cancellation executed: preserve that unknown result.
   */
  private async reconcileUnpaidTerminalContract(tenantId:string,observedLink:persistence.SubscriptionLinkRow,
    observed:AlgoBackResponse<'GET_SUBSCRIPTION'>['data'],generationId:string|null,
    observationStartedAt:string,correlationId:string) {
    if(!config.ALGOBACK_API_W_UPDATED_CONTRACT_ENABLED||observed.estado!=='expirada'||observed.alta_pagada!==false
      ||observed.tenant_id===undefined||subscriptionBillingMode(observed.plan)==='INTERNAL')return;
    try {
      await operations.algobackRepository.withOperationLock(tenantId,'subscription-command',async()=>{
        const check=async(sql:PoolClient)=>{
          const link=await persistence.readSubscriptionLink(sql,tenantId);
          const tenant=await persistence.ensureTenantLink(sql,tenantId);
          const current=await persistence.currentCreationOperation(sql,tenantId);
          if(!link||link.id!==observedLink.id||link.externalSubscriptionId!==String(observed.suscripcion_id)
            ||link.externalStatus!=='expirada'||link.pendingPlan||link.provisioningStatus!=='RECONCILIATION_REQUIRED'
            ||Number(tenant?.externalTenantId)!==observed.tenant_id||(current?.id??null)!==generationId)return null;
          const operation=await persistence.unresolvedSubscriptionCommand(sql,{tenantId,subscriptionLinkId:link.id});
          if(!operation||operation.command!=='CHANGE_SUBSCRIPTION_STATE'||operation.status!=='RECONCILIATION_REQUIRED'
            ||operation.attempts!==1||await this.stateCommandIntent(sql,tenantId,link,operation)!=='cancelar')return null;
          const completed=await sql.query(`SELECT 1 FROM algoback_operations WHERE tenant_id=$1 AND id=$2
            AND last_http_status=200 AND last_error_code='ALGOBACK_RESPONSE_INVALID'
            AND finished_at IS NOT NULL AND started_at IS NOT NULL
            AND finished_at>=started_at AND finished_at<=$3::timestamptz`,[tenantId,operation.id,observationStartedAt]);
          if(!completed.rowCount)return null;
          const conflicts=await sql.query(`SELECT 1 FROM algoback_operations operation WHERE tenant_id=$1 AND id<>$2
            AND (result_outcome='APPROVED' OR (status IN ('PENDING','IN_FLIGHT','FAILED_RETRYABLE','RECONCILIATION_REQUIRED')
            AND NOT EXISTS (SELECT 1 FROM audit_logs resolution WHERE resolution.tenant_id=operation.tenant_id
              AND resolution.action IN ('ALGOBACK_STATE_RECONCILED','ALGOBACK_SIGNUP_RECONCILED')
              AND resolution.metadata->>'operationId'=operation.id::text))) LIMIT 1`,[tenantId,operation.id]);
          const payments=await sql.query('SELECT 1 FROM saas_billing_payment_mirrors WHERE tenant_id=$1 LIMIT 1',[tenantId]);
          if(conflicts.rowCount||payments.rowCount)return null;
          return {link,operation};
        };
        const candidate=await persistence.provisioningRepository.withTenant(tenantId,check);
        if(!candidate)return;
        // Only current, signed official reads. A cached/partial/failed ledger
        // cannot establish that this never-paid lifecycle is safe to replace.
        const ledger=await this.client.request({operation:'GET_PAYMENTS',tenantId,correlationId,externalId:observed.suscripcion_id});
        if(ledger.data.length!==0||ledger.paginacion.total!==0)return;
        const final=await this.client.request({operation:'GET_SUBSCRIPTION',tenantId,correlationId,externalId:observed.suscripcion_id});
        if(final.data.suscripcion_id!==observed.suscripcion_id||final.data.tenant_id!==observed.tenant_id
          ||final.data.estado!=='expirada'||final.data.alta_pagada!==false
          ||final.data.plan!==observed.plan||final.data.ciclo!==observed.ciclo
          ||final.data.pagos_recientes?.length)return;
        await persistence.provisioningRepository.withTenant(tenantId,async sql=>{
          const verified=await check(sql);
          if(!verified||verified.operation.id!==candidate.operation.id)return;
          await persistence.auditTransition(sql,tenantId,correlationId,'ALGOBACK_STATE_RECONCILED',verified.operation.id,{
            operationId:verified.operation.id,requestedAction:'cancelar',state:'expirada',
            resolutionSource:'TERMINAL_UNPAID_CONTRACT',cancellationExecutionConfirmed:false,
            externalSubscriptionId:observed.suscripcion_id,externalTenantId:observed.tenant_id,
            currentSignupPaid:false,paymentLedgerTotal:0,creationOperationId:generationId});
          // Resolve the blocking lifecycle, not the immutable outcome of #5.
          await sql.query(`UPDATE algoback_subscription_links SET provisioning_status='READY',
            last_stage='TERMINAL_UNPAID_CONTRACT_CONFIRMED',last_error_code=NULL WHERE tenant_id=$1 AND id=$2`,[tenantId,verified.link.id]);
          await sql.query(`UPDATE algoback_tenant_links SET provisioning_status='READY',
            last_stage='TERMINAL_UNPAID_CONTRACT_CONFIRMED',last_error_code=NULL WHERE tenant_id=$1`,[tenantId]);
        });
      });
    } catch(error) {
      // Missing evidence, network failure or a live command never unlocks signup.
      if(!(error instanceof AlgoBackError))throw error;
    }
  }

  /** Resolve only a proved intent against a validated #4, never replay #5. */
  private async reconcileStateCommands(tenantId:string,link:persistence.SubscriptionLinkRow,state:string,correlationId:string) {
    try {
      await operations.algobackRepository.withOperationLock(tenantId,'subscription-command',()=>
        persistence.provisioningRepository.withTenant(tenantId,async sql=>{
          const pending=await sql.query<import('./algoback.types.js').OperationRow>(
            `SELECT * FROM algoback_operations WHERE tenant_id=$1 AND subscription_link_id=$2
             AND command='CHANGE_SUBSCRIPTION_STATE' AND attempts>0
             AND status IN ('IN_FLIGHT','RECONCILIATION_REQUIRED','FAILED_RETRYABLE')
             AND NOT EXISTS (SELECT 1 FROM audit_logs resolution WHERE resolution.tenant_id=algoback_operations.tenant_id
               AND resolution.action='ALGOBACK_STATE_RECONCILED' AND resolution.metadata->>'operationId'=algoback_operations.id::text)
             FOR UPDATE`,[tenantId,link.id]);
          let resolved=false;
          for(const operation of pending.rows) {
            const proof=await this.stateCommandConfirmation(sql,tenantId,link,operation,state);
            if(!proof.confirmed) continue;
            const {action,priorConfirmation}=proof;
            // Migration 106 makes RECONCILIATION_REQUIRED immutable. Preserve
            // it and append authoritative resolution evidence in the canonical audit.
            if(operation.status!=='RECONCILIATION_REQUIRED') await operations.finishOperation(sql,operation,'SUCCEEDED');
            await persistence.auditTransition(sql,tenantId,correlationId,'ALGOBACK_STATE_RECONCILED',operation.id,
              {operationId:operation.id,requestedAction:action,state,
                ...(priorConfirmation?{confirmedState:'cancelada',confirmationAuditId:priorConfirmation.id}: {})});
            resolved=true;
          }
          if(!resolved && ['cancelada_pendiente','suspendida'].includes(state)) {
            const latest=await sql.query<{id:string;status:string;last_http_status:number|null;last_error_code:string|null;requested_action:string|null}>(
              `SELECT command.id,command.status,command.last_http_status,command.last_error_code,
                      intent.metadata->>'requestedAction' AS requested_action
                 FROM algoback_operations command
                 LEFT JOIN audit_logs intent ON intent.tenant_id=command.tenant_id
                  AND intent.action='ALGOBACK_STATE_REQUESTED' AND intent.metadata->>'operationId'=command.id::text
                WHERE command.tenant_id=$1 AND command.subscription_link_id=$2
                  AND command.command='CHANGE_SUBSCRIPTION_STATE' AND command.attempts>0
                ORDER BY command.created_at DESC,command.id DESC LIMIT 1`,[tenantId,link.id]);
            const rejection=latest.rows[0];
            if(rejection?.requested_action==='activar' && rejection.status==='FAILED_TERMINAL'
                && stateRejected(rejection.last_http_status,rejection.last_error_code)
                && !await persistence.unresolvedSubscriptionCommand(sql,{tenantId,subscriptionLinkId:link.id})) {
              const cleared=await sql.query(
                `UPDATE algoback_subscription_links SET provisioning_status=CASE WHEN masked_recurring_card IS NULL
                     THEN 'PAYMENT_SETUP_PENDING' ELSE 'READY' END,
                   last_stage='STATE_ACTIVAR_REJECTED',last_error_code=$4
                 WHERE tenant_id=$1 AND id=$2 AND external_status=$3 AND last_stage='STATE_ACTIVAR_PENDING'
                   AND provisioning_status='FAILED_TERMINAL' RETURNING provisioning_status`,
                [tenantId,link.id,state,rejection.last_error_code]);
              if(cleared.rowCount) {
                await sql.query(`UPDATE algoback_tenant_links SET provisioning_status=$2,
                    last_stage='STATE_ACTIVAR_REJECTED',last_error_code=$3 WHERE tenant_id=$1`,
                  [tenantId,cleared.rows[0].provisioning_status,rejection.last_error_code]);
                await persistence.auditTransition(sql,tenantId,correlationId,'ALGOBACK_STATE_REJECTION_CONFIRMED',
                  rejection.id,{operationId:rejection.id,requestedAction:'activar',state,code:rejection.last_error_code});
              }
            }
          }
          if(resolved && !await persistence.unresolvedSubscriptionCommand(sql,{tenantId,subscriptionLinkId:link.id})) {
            await sql.query(`UPDATE algoback_subscription_links SET provisioning_status='READY',last_stage='SUBSCRIPTION_SYNCED',last_error_code=NULL WHERE tenant_id=$1 AND id=$2`,[tenantId,link.id]);
            await sql.query(`UPDATE algoback_tenant_links SET provisioning_status='READY',last_stage='SUBSCRIPTION_SYNCED',last_error_code=NULL WHERE tenant_id=$1`,[tenantId]);
          }
        }));
    } catch(error) {
      if(!(error instanceof AlgoBackError && error.code==='ALGOBACK_OPERATION_IN_PROGRESS')) throw error;
      // A live command retains its own lock/result; a later read can reconcile.
    }
  }

  /**
   * Crea una credencial efímera para el navegador. El token nunca entra en la
   * base de AlgoCredito ni en la bitácora: solo atraviesa esta respuesta TLS.
   */
  async createPaymentSession(input:{tenantId:string;purpose:PaymentSessionPurpose;correlationId?:string}) {
    if(this.contractEnabled&&input.purpose==='eliminar_tarjeta')return operations.algobackRepository.withOperationLock(
      input.tenantId,'subscription-command',()=>this.issuePaymentSession(input));
    return this.issuePaymentSession(input);
  }

  private async issuePaymentSession(input:{tenantId:string;purpose:PaymentSessionPurpose;
    correlationId?:string}) {
    requireAlgoBack();
    const correlationId=input.correlationId ?? randomUUID();
    const read=()=>persistence.provisioningRepository.withTenant(input.tenantId,async sql=>{
      const tenant=await persistence.ensureTenantLink(sql,input.tenantId);
      const subscription=await persistence.readSubscriptionLink(sql,input.tenantId);
      const local=await sql.query<{status:string}>(
        'SELECT status FROM subscriptions WHERE tenant_id=$1',[input.tenantId]);
      return {tenant,subscription,localStatus:local.rows[0]?.status ?? null};
    });
    let target=await read();
    /*
     * Un tenant que se registró cuando el alta en AlgoBack no pudo completarse
     * (o que quedó en WAITING_FISCAL_ID con la regla anterior) se da de alta
     * aquí, igual que al contratar. provisionTenant respeta sus propios
     * estados finales: reconciliación o rechazo terminal no se reintentan.
     */
    if (!target.tenant?.externalTenantId) {
      await this.provisionTenant(input.tenantId,correlationId);
      target=await read();
    }
    if(target.subscription?.externalSubscriptionId && (!this.contractEnabled||input.purpose==='eliminar_tarjeta')) {
      await this.syncSubscription(input.tenantId,correlationId);
      target=await read();
    }
    const tenantId=target.tenant?.externalTenantId;
    const link=target.subscription;
    if (!tenantId) throw new AlgoBackIntegrationError(409,'ALGOBACK_TENANT_NOT_LINKED',
      'La empresa todavía no está vinculada con AlgoBack.');
    if(input.purpose==='eliminar_tarjeta') {
      const pendingCreation=await persistence.provisioningRepository.withTenant(input.tenantId,sql=>persistence.pendingCreationOperation(sql,input.tenantId));
      const pendingCommand=link?await persistence.provisioningRepository.withTenant(input.tenantId,sql=>persistence.unresolvedSubscriptionCommand(sql,{tenantId:input.tenantId,subscriptionLinkId:link.id})):null;
      const pendingMoney=await persistence.provisioningRepository.withTenant(input.tenantId,sql=>sql.query(`SELECT 1 FROM algoback_operations
        WHERE tenant_id=$1 AND command='CHARGE_SUBSCRIPTION'
          AND status IN ('PENDING','IN_FLIGHT','FAILED_RETRYABLE','RECONCILIATION_REQUIRED') LIMIT 1`,[input.tenantId]));
      if(pendingCreation||pendingCommand||pendingMoney.rowCount||link?.provisioningStatus==='SUBSCRIPTION_CREATING')
        throw new AlgoBackIntegrationError(409,'ALGOBACK_CARD_DELETE_REVIEW_REQUIRED','Una operación pendiente impide eliminar tarjetas.');
    }
    if(this.contractEnabled) {
      if(input.purpose==='eliminar_tarjeta'&&link?.externalSubscriptionId) {
        const pending=await persistence.provisioningRepository.withTenant(input.tenantId,sql=>persistence.unresolvedSubscriptionCommand(sql,{tenantId:input.tenantId,subscriptionLinkId:link.id}));
        const creation=await persistence.provisioningRepository.withTenant(input.tenantId,sql=>persistence.pendingCreationOperation(sql,input.tenantId));
        const money=await persistence.provisioningRepository.withTenant(input.tenantId,sql=>sql.query(`SELECT 1 FROM algoback_operations
          WHERE tenant_id=$1 AND subscription_link_id=$2 AND command='CHARGE_SUBSCRIPTION'
          AND status IN ('PENDING','IN_FLIGHT','FAILED_RETRYABLE','RECONCILIATION_REQUIRED') LIMIT 1`,[input.tenantId,link.id]));
        if(money.rowCount||creation||pending||!['cancelada_pendiente','cancelada','expirada'].includes(link.externalStatus??''))
          throw new AlgoBackIntegrationError(409,'ALGOBACK_CARD_DELETE_REVIEW_REQUIRED','La tarjeta puede estar vinculada a obligaciones vigentes.');
        const ledger=await this.client.request({operation:'GET_PAYMENTS',tenantId:input.tenantId,correlationId,externalId:Number(link.externalSubscriptionId)});
        if(ledger.paginacion.total>ledger.data.length||ledger.data.some(payment=>payment.estado==='pendiente'))
          throw new AlgoBackIntegrationError(409,'COBRO_EN_CURSO','Hay obligaciones pendientes de confirmar.');
      }
    } else if (input.purpose==='eliminar_tarjeta') {
      // #4 exposes a mask, not a binding ID or in-flight obligations. Do not
      // issue a deletion token for a linked contract without that authority.
      if(link?.externalSubscriptionId) throw new AlgoBackIntegrationError(409,
        'ALGOBACK_CARD_DELETE_REVIEW_REQUIRED','No pudimos confirmar que esta tarjeta esté libre de obligaciones.');
    } else if (!link?.externalSubscriptionId) {
      /*
       * Prueba del registro: el tenant ya existe en AlgoBack pero todavía no
       * hay suscripción remota. AlgoBack admite los propósitos
       * `elegir_tarjeta` (prevalidar métodos antes de contratar) y
       * `agregar_tarjeta` (alta de tarjeta) para el tenant ya provisionado.
       * Ambos se limitan a TRIALING y se rechazan si el alta de suscripción
       * está en curso o pendiente de reconciliación.
       */
      const creationUnresolved=link
        && ['SUBSCRIPTION_CREATING','RECONCILIATION_REQUIRED','FAILED_TERMINAL'].includes(link.provisioningStatus);
      if (target.localStatus!=='TRIALING' || creationUnresolved) {
        throw new AlgoBackIntegrationError(409,'ALGOBACK_SUBSCRIPTION_NOT_LINKED',
          'La suscripción todavía no está creada en AlgoBack.');
      }
    } else {
      if (!['PAYMENT_SETUP_PENDING','READY'].includes(link.provisioningStatus)) {
        throw new AlgoBackIntegrationError(409,'ALGOBACK_PAYMENT_SETUP_NOT_ALLOWED',
          'La suscripción no permite configurar un método de pago en su estado actual.');
      }
      if (!link.externalStatus || ['cancelada','cancelada_pendiente','expirada'].includes(link.externalStatus)) {
        throw new AlgoBackIntegrationError(409,'ALGOBACK_PAYMENT_SETUP_NOT_ALLOWED',
          'La suscripción no permite configurar un método de pago en su estado actual.');
      }
    }
    const response=await this.client.request({operation:'CREATE_PAYMENT_SESSION',
      tenantId:input.tenantId,correlationId,
      body:{tenant_id:Number(tenantId),proposito:input.purpose}});
    const modalBaseUrl=config.ALGOBACK_BILLING_MODAL_BASE_URL;
    if (!modalBaseUrl) throw new AlgoBackIntegrationError(503,'ALGOBACK_MODAL_NOT_CONFIGURED',
      'La gestión de tarjetas no está configurada.');
    if(this.contractEnabled&&input.purpose==='eliminar_tarjeta')await persistence.provisioningRepository.withTenant(input.tenantId,
      sql=>persistence.auditTransition(sql,input.tenantId,correlationId,'ALGOBACK_CARD_DELETION_WINDOW',input.tenantId,
        {expiresAt:response.data.expira_en})); // Capability lifetime only; never persist its token.
    return {token:response.data.token,expiresAt:response.data.expira_en,
      modalBaseUrl:new URL(modalBaseUrl).origin};
  }

  private async saveEntitlement(tenantId:string,link:persistence.SubscriptionLinkRow,
    plan:CatalogPlanProjection,data:{ciclo:'mensual'|'anual';estado:EntitlementSnapshot['externalStatus']|'pendiente_pago';proximo_cobro:string|null},
    correlationId:string,expectedGeneration?:string|null) {
    return saveEntitlement({tenantId,expectedGeneration,
      subscriptionId:link.subscriptionId,subscriptionLinkId:link.id,
      externalSubscriptionId:Number(link.externalSubscriptionId),plan,
      billingCycle:data.ciclo,externalStatus:data.estado,nextBillingOn:data.proximo_cobro,correlationId});
  }
}

export function provisioningJobKey(input:{tenantId:string;entityType?:string|null;taxIdType?:string|null;taxId?:string|null}):string {
  const identity=[input.tenantId,input.entityType ?? '',input.taxIdType ?? '',digits(input.taxId ?? null)].join('|');
  return `algoback-provisioning:${createHash('sha256').update(identity).digest('hex')}`;
}
