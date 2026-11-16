import type { PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';
import { repository } from '../../../core/database/repository.js';
import type { AlgoBackResponse } from './algoback.schemas.js';
import type { RequestOperation, OperationRow } from './algoback.types.js';
import { AlgoBackError } from './algoback.errors.js';
import type { ExternalPlanCode } from './algoback-catalog.types.js';
import { isCustomerSelectablePlan, subscriptionBillingMode } from '../plan-catalog.contract.js';
import type { ExternalCommercialPlanCode } from '../plan-catalog.contract.js';

export const provisioningRepository = repository;

export type TenantProvisioningStatus = 'PENDING' | 'WAITING_FISCAL_ID'
  | 'TENANT_CREATING' | 'TENANT_CREATED' | 'SUBSCRIPTION_CREATING'
  | 'PAYMENT_SETUP_PENDING' | 'READY' | 'FAILED_RETRYABLE'
  | 'FAILED_TERMINAL' | 'RECONCILIATION_REQUIRED' | 'LINKED' | 'IN_PROGRESS';

export interface ProvisioningTarget {
  linkId: string;
  tenantId: string;
  tenantExternalReference: string;
  externalTenantId: string | null;
  provisioningStatus: TenantProvisioningStatus;
  name: string;
  entityType: 'PERSON' | 'COMPANY';
  taxIdType: 'RNC' | 'CEDULA' | null;
  taxId: string | null;
  /** Cuándo el titular declaró su identidad (133); null en tenants anteriores. */
  identityDeclaredAt: string | null;
  notificationEmail: string | null;
  subscriptionId: string;
  lastStage: string | null;
  lastErrorCode: string | null;
}

export interface SubscriptionLinkRow {
  id: string;
  tenantId: string;
  tenantLinkId: string;
  subscriptionId: string;
  externalReference: string;
  externalSubscriptionId: string | null;
  provisioningStatus: 'PENDING' | 'SUBSCRIPTION_CREATING' | 'PAYMENT_SETUP_PENDING'
    | 'READY' | 'FAILED_RETRYABLE' | 'FAILED_TERMINAL' | 'RECONCILIATION_REQUIRED';
  requestedPlan: ExternalPlanCode | null;
  requestedCycle: 'mensual' | 'anual' | null;
  firstChargeOn: string | null;
  pendingPlan: ExternalPlanCode | null;
  pendingCycle: 'mensual' | 'anual' | null;
  pendingApply: 'inmediato' | 'proximo_ciclo' | null;
  externalStatus: string | null;
  externalAmount: number | null;
  externalCurrency: string | null;
  nextBillingOn: string | null;
  maskedRecurringCard: string | null;
  lastSyncedAt: string | null;
  paymentsLastSyncedAt: string | null;
  lastErrorCode: string | null;
  lastStage: string | null;
}

const SUBSCRIPTION_LINK_SELECT = `
  SELECT id,tenant_id AS "tenantId",tenant_link_id AS "tenantLinkId",
         subscription_id AS "subscriptionId",external_reference AS "externalReference",
         algoback_subscription_id AS "externalSubscriptionId",
         provisioning_status AS "provisioningStatus",requested_plan AS "requestedPlan",
         requested_cycle AS "requestedCycle",first_charge_on AS "firstChargeOn",
         pending_plan AS "pendingPlan",pending_cycle AS "pendingCycle",
         pending_apply AS "pendingApply",external_status AS "externalStatus",
         external_amount::float AS "externalAmount",external_currency AS "externalCurrency",
         next_billing_on AS "nextBillingOn",masked_recurring_card AS "maskedRecurringCard",
         last_synced_at AS "lastSyncedAt",payments_last_synced_at AS "paymentsLastSyncedAt",
         last_error_code AS "lastErrorCode",last_stage AS "lastStage"
    FROM algoback_subscription_links WHERE tenant_id=$1`;

export async function ensureTenantLink(client: PoolClient, tenantId: string): Promise<ProvisioningTarget | null> {
  const subscription = await client.query<{ id: string }>(
    `SELECT id FROM subscriptions
      WHERE tenant_id=$1 AND billing_authority='ALGOBACK' FOR UPDATE`, [tenantId]
  );
  if (!subscription.rows[0]) return null;
  await client.query(
    `INSERT INTO algoback_tenant_links(tenant_id,external_reference)
     VALUES($1,$1) ON CONFLICT(tenant_id) DO NOTHING`, [tenantId]
  );
  const result = await client.query<ProvisioningTarget>(
    `SELECT link.id AS "linkId",organization.id AS "tenantId",
            link.external_reference AS "tenantExternalReference",
            link.algoback_tenant_id AS "externalTenantId",
            link.provisioning_status AS "provisioningStatus",
            COALESCE(NULLIF(organization.legal_name,''),organization.name) AS name,
            organization.entity_type AS "entityType",
            organization.tax_id_type AS "taxIdType",organization.tax_id AS "taxId",
            organization.identity_declared_at AS "identityDeclaredAt",
            COALESCE(NULLIF(organization.contact_email,''),owner.email) AS "notificationEmail",
            $2::uuid AS "subscriptionId",link.last_stage AS "lastStage",
            link.last_error_code AS "lastErrorCode"
       FROM algoback_tenant_links link
       JOIN organizations organization ON organization.id=link.tenant_id
       LEFT JOIN LATERAL (
         SELECT users.email FROM memberships
         JOIN users ON users.id=memberships.user_id
         WHERE memberships.tenant_id=organization.id AND memberships.role='OWNER'
           AND memberships.is_active=true ORDER BY memberships.created_at LIMIT 1
       ) owner ON true
      WHERE link.tenant_id=$1 FOR UPDATE OF link`,
    [tenantId, subscription.rows[0].id]
  );
  return result.rows[0] ?? null;
}

export async function setTenantState(client: PoolClient, input: {
  tenantId: string; status: TenantProvisioningStatus; stage: string;
  code?: string | null; externalTenantId?: number; retryAfterMs?: number;
  correlationId: string;
}): Promise<void> {
  await client.query(
    `UPDATE algoback_tenant_links SET provisioning_status=$2::varchar,last_stage=$3,
       last_error_code=$4,algoback_tenant_id=COALESCE($5,algoback_tenant_id),
       attempt_count=attempt_count+CASE WHEN $2::varchar='TENANT_CREATING' THEN 1 ELSE 0 END,
       last_attempt_at=CASE WHEN $2::varchar='TENANT_CREATING' THEN CURRENT_TIMESTAMP ELSE last_attempt_at END,
       last_synced_at=CASE WHEN $2::varchar IN ('TENANT_CREATED','READY','PAYMENT_SETUP_PENDING')
         THEN CURRENT_TIMESTAMP ELSE last_synced_at END,
       next_retry_at=CASE WHEN $2::varchar='FAILED_RETRYABLE' THEN CURRENT_TIMESTAMP
         + ($6::double precision * interval '1 millisecond') ELSE NULL END
     WHERE tenant_id=$1`,
    [input.tenantId,input.status,input.stage,input.code ?? null,
      input.externalTenantId ?? null,input.retryAfterMs ?? 0]
  );
  await auditTransition(client,input.tenantId,input.correlationId,
    'ALGOBACK_PROVISIONING_STATE',input.status,{stage:input.stage,code:input.code ?? null});
}

export async function ensureSubscriptionLink(client: PoolClient, target: ProvisioningTarget): Promise<SubscriptionLinkRow> {
  await client.query(
    `INSERT INTO algoback_subscription_links(
       tenant_id,tenant_link_id,subscription_id,external_reference
     ) VALUES($1,$2,$3,$3) ON CONFLICT(tenant_id,subscription_id) DO NOTHING`,
    [target.tenantId,target.linkId,target.subscriptionId]
  );
  return (await readSubscriptionLink(client,target.tenantId))!;
}

export async function readSubscriptionLink(client: PoolClient, tenantId: string): Promise<SubscriptionLinkRow | null> {
  const result=await client.query<SubscriptionLinkRow>(`${SUBSCRIPTION_LINK_SELECT} FOR UPDATE`,[tenantId]);
  return result.rows[0] ?? null;
}

/** All commercial links, including historical/imported contracts, require
 * evidence of an approved payment. Reading this guard never repairs history. */
export async function requiresInitialPayment(client:PoolClient,tenantId:string):Promise<boolean> {
  const result=await client.query<{required:boolean}>(`SELECT EXISTS (
    SELECT 1 FROM algoback_subscription_links link
    LEFT JOIN subscription_entitlement_snapshots entitlement
      ON entitlement.tenant_id=link.tenant_id AND entitlement.subscription_link_id=link.id
      AND entitlement.superseded_at IS NULL
    WHERE link.tenant_id=$1 AND link.algoback_subscription_id IS NOT NULL
      AND COALESCE(entitlement.external_plan_code,link.requested_plan) IS DISTINCT FROM 'internal_full'
  ) AS required`,[tenantId]);
  return result.rows[0]?.required===true;
}

/** Local operation ID identifies the current signup even when AlgoBack reuses its ID. */
export async function currentCreationOperation(client:PoolClient,tenantId:string):Promise<OperationRow|null> {
  const row=await client.query<OperationRow>(`SELECT * FROM algoback_operations
    WHERE tenant_id=$1 AND command='CREATE_SUBSCRIPTION' ORDER BY created_at DESC,id DESC LIMIT 1`,[tenantId]);
  return row.rows[0]??null;
}

export async function pendingCreationOperation(client:PoolClient,tenantId:string):Promise<OperationRow|null> {
  const operation=await currentCreationOperation(client,tenantId);
  if(!operation||!['PENDING','IN_FLIGHT','FAILED_RETRYABLE','RECONCILIATION_REQUIRED'].includes(operation.status))return null;
  const resolved=await client.query(`SELECT 1 FROM audit_logs WHERE tenant_id=$1 AND action='ALGOBACK_SIGNUP_RECONCILED'
    AND metadata->>'operationId'=$2 LIMIT 1`,[tenantId,operation.id]);
  return resolved.rowCount?null:operation;
}

export async function initialPaymentConfirmed(client:PoolClient,tenantId:string):Promise<boolean> {
  const generation=await currentCreationOperation(client,tenantId);
  const proof=await client.query<{paid:boolean|null;generation:string|null}>(`SELECT
      (metadata->>'altaPagada')::boolean AS paid,metadata->>'creationOperationId' AS generation
    FROM audit_logs WHERE tenant_id=$1 AND action='ALGOBACK_SUBSCRIPTION_SYNCED'
      AND metadata->>'externalSubscriptionId'=(SELECT algoback_subscription_id::text FROM algoback_subscription_links WHERE tenant_id=$1)
    ORDER BY created_at DESC,id DESC LIMIT 1`,[tenantId]);
  const current=proof.rows[0];
  if(current?.paid!==null&&current?.paid!==undefined) {
    return current.paid && current.generation===(generation?.id??null)
      && (!generation||generation.attempts>0);
  }
  if(generation) {
    // A receipt from this atomic signup is authoritative; past payments are not.
    const atomic=await client.query(`SELECT 1 FROM audit_logs WHERE tenant_id=$1
      AND action='ALGOBACK_SIGNUP_RECEIPT' AND metadata->>'operationId'=$2
      AND metadata->>'approved'='true' LIMIT 1`,[tenantId,generation.id]);
    if(atomic.rowCount) return generation.status==='SUCCEEDED';
    const managed=await client.query(`SELECT 1 FROM audit_logs WHERE tenant_id=$1
      AND action='ALGOBACK_SIGNUP_INTENT' AND metadata->>'operationId'=$2 LIMIT 1`,[tenantId,generation.id]);
    if(managed.rowCount) return false;
  }
  const result=await client.query<{confirmed:boolean}>(`SELECT EXISTS (
    SELECT 1 FROM algoback_operations charge
    JOIN saas_billing_payment_mirrors payment ON payment.tenant_id=charge.tenant_id
      AND payment.subscription_link_id=charge.subscription_link_id
      AND payment.external_payment_id=charge.result_payment_id
    WHERE charge.tenant_id=$1 AND charge.command='CHARGE_SUBSCRIPTION'
      AND charge.status='SUCCEEDED' AND charge.result_outcome='APPROVED'
      AND payment.external_status='completado'
      AND ($2::uuid IS NULL OR charge.correlation_id=$2)
  ) AS confirmed`,[tenantId,generation?.correlation_id??null]);
  return result.rows[0]?.confirmed===true;
}

export async function initialPaymentState(client:PoolClient,tenantId:string):Promise<'APPROVED'|'DECLINED'|'PENDING'|undefined> {
  if(!await requiresInitialPayment(client,tenantId)) return undefined;
  if(await initialPaymentConfirmed(client,tenantId)) return 'APPROVED';
  const result=await client.query(`SELECT 1 FROM algoback_operations created
    JOIN algoback_operations charge ON charge.tenant_id=created.tenant_id
      AND charge.subscription_link_id=created.subscription_link_id AND charge.correlation_id=created.correlation_id
    WHERE created.tenant_id=$1 AND created.command='CREATE_SUBSCRIPTION'
      AND created.id=(SELECT id FROM algoback_operations WHERE tenant_id=$1 AND command='CREATE_SUBSCRIPTION' ORDER BY created_at DESC,id DESC LIMIT 1)
      AND charge.command='CHARGE_SUBSCRIPTION' AND charge.status='SUCCEEDED' AND charge.result_outcome='DECLINED'
    LIMIT 1`,[tenantId]);
  return result.rowCount?'DECLINED':'PENDING';
}

export async function initialChargeOperation(client:PoolClient,tenantId:string) {
  const result=await client.query<{id:string;status:string}>(`SELECT charge.id,charge.status
    FROM algoback_operations created JOIN algoback_operations charge
      ON charge.tenant_id=created.tenant_id AND charge.subscription_link_id=created.subscription_link_id
      AND charge.correlation_id=created.correlation_id AND charge.command='CHARGE_SUBSCRIPTION'
    WHERE created.tenant_id=$1 AND created.command='CREATE_SUBSCRIPTION' AND created.status='SUCCEEDED'
      AND created.id=(SELECT id FROM algoback_operations WHERE tenant_id=$1 AND command='CREATE_SUBSCRIPTION' ORDER BY created_at DESC,id DESC LIMIT 1)
    ORDER BY charge.created_at DESC LIMIT 1`,[tenantId]);
  return result.rows[0]??null;
}

export async function conflictingFirstCharge(client:PoolClient,input:{
  tenantId:string;subscriptionLinkId:string;operationId:string;
}):Promise<boolean> {
  const result=await client.query(
    `SELECT 1 FROM algoback_operations WHERE tenant_id=$1
       AND subscription_link_id=$2 AND command='CHARGE_SUBSCRIPTION'
       AND id<>$3 AND status IN ('IN_FLIGHT','FAILED_RETRYABLE','RECONCILIATION_REQUIRED','SUCCEEDED')
     LIMIT 1`,[input.tenantId,input.subscriptionLinkId,input.operationId]
  );
  return Boolean(result.rowCount);
}

export async function planIntent(client: PoolClient, input: {
  tenantId: string; localPlanId: string; cycle: 'MONTHLY' | 'YEARLY';
}): Promise<{externalPlan:ExternalCommercialPlanCode;externalCycle:'mensual'|'anual';firstChargeOn:string|null}> {
  const result=await client.query<{
    externalPlan:ExternalPlanCode;
  }>(
    `SELECT mapping.external_plan_code AS "externalPlan"
       FROM subscriptions subscription
       JOIN organizations organization ON organization.id=subscription.tenant_id
       JOIN algoback_plan_mappings mapping ON mapping.local_plan_id=$2 AND mapping.status='ACTIVE'
      WHERE subscription.tenant_id=$1 AND subscription.billing_authority='ALGOBACK'
      FOR UPDATE OF subscription`,[input.tenantId,input.localPlanId]
  );
  const row=result.rows[0];
  if (!row) throw new Error('ALGOBACK_PLAN_MAPPING_NOT_FOUND');
  if (!isCustomerSelectablePlan(row.externalPlan)) {
    throw new AlgoBackError('CONTRACT', 'ALGOBACK_PLAN_ADMIN_ONLY');
  }
  return {externalPlan:row.externalPlan,
    externalCycle:input.cycle==='MONTHLY'?'mensual':'anual',firstChargeOn:null};
}

export async function markSubscriptionCreating(client:PoolClient,input:{
  tenantId:string;plan:ExternalPlanCode;cycle:'mensual'|'anual';
  firstChargeOn:string|null;correlationId:string;
}):Promise<SubscriptionLinkRow> {
  await client.query(
    `UPDATE algoback_subscription_links SET provisioning_status='SUBSCRIPTION_CREATING',
       requested_plan=$2,requested_cycle=$3,first_charge_on=$4,last_stage='CREATE_SUBSCRIPTION',
       last_error_code=NULL,attempt_count=attempt_count+1 WHERE tenant_id=$1`,
    [input.tenantId,input.plan,input.cycle,input.firstChargeOn]
  );
  await client.query(
    `UPDATE algoback_tenant_links SET provisioning_status='SUBSCRIPTION_CREATING',
       last_stage='CREATE_SUBSCRIPTION',last_error_code=NULL WHERE tenant_id=$1`,[input.tenantId]
  );
  await auditTransition(client,input.tenantId,input.correlationId,'ALGOBACK_SUBSCRIPTION_CREATING',
    'SUBSCRIPTION_CREATING',{plan:input.plan,cycle:input.cycle});
  return (await readSubscriptionLink(client,input.tenantId))!;
}

export async function saveCreatedSubscription(client:PoolClient,input:{
  tenantId:string;externalSubscriptionId:number;externalTenantId:number;
  response:Pick<AlgoBackResponse<'CREATE_SUBSCRIPTION'>['data'],
    'plan'|'ciclo'|'estado'|'monto'|'moneda'|'proximo_cobro'>;correlationId:string;
}):Promise<void> {
  const changed=await client.query(
    `UPDATE algoback_subscription_links link SET
       algoback_subscription_id=$2,provisioning_status='PAYMENT_SETUP_PENDING',
       requested_plan=$4,requested_cycle=$5,external_status=$6,external_amount=$7,
       external_currency=$8,next_billing_on=$9,last_synced_at=CURRENT_TIMESTAMP,
       last_error_code=NULL,last_stage='SUBSCRIPTION_CREATED'
     FROM algoback_tenant_links tenant_link
     WHERE link.tenant_id=$1 AND tenant_link.tenant_id=link.tenant_id
       AND tenant_link.id=link.tenant_link_id AND tenant_link.algoback_tenant_id=$3`,
    [input.tenantId,input.externalSubscriptionId,input.externalTenantId,
      input.response.plan,input.response.ciclo,input.response.estado,input.response.monto,
      input.response.moneda,input.response.proximo_cobro]
  );
  if (!changed.rowCount) throw new Error('ALGOBACK_TENANT_ID_MISMATCH');
  await client.query(
    `UPDATE algoback_tenant_links SET provisioning_status='PAYMENT_SETUP_PENDING',
       last_stage='SUBSCRIPTION_CREATED',last_error_code=NULL,last_synced_at=CURRENT_TIMESTAMP
     WHERE tenant_id=$1`,[input.tenantId]
  );
  await auditTransition(client,input.tenantId,input.correlationId,'ALGOBACK_SUBSCRIPTION_CREATED',
    String(input.externalSubscriptionId),{plan:input.response.plan,cycle:input.response.ciclo});
}

export async function markSubscriptionFailure(client:PoolClient,input:{
  tenantId:string;status:'FAILED_RETRYABLE'|'FAILED_TERMINAL'|'RECONCILIATION_REQUIRED';
  stage:string;code:string;correlationId:string;
}):Promise<void> {
  await client.query(
    `UPDATE algoback_subscription_links SET provisioning_status=$2,last_stage=$3,last_error_code=$4
     WHERE tenant_id=$1`,[input.tenantId,input.status,input.stage,input.code]
  );
  await client.query(
    `UPDATE algoback_tenant_links SET provisioning_status=$2,last_stage=$3,last_error_code=$4
     WHERE tenant_id=$1`,[input.tenantId,input.status,input.stage,input.code]
  );
  await auditTransition(client,input.tenantId,input.correlationId,'ALGOBACK_PROVISIONING_FAILED',
    input.status,{stage:input.stage,code:input.code});
}

export async function rejectPlanChange(client:PoolClient,input:{
  tenantId:string;code:string;correlationId:string;
}):Promise<void> {
  await client.query(
    `UPDATE algoback_subscription_links SET pending_plan=NULL,pending_cycle=NULL,
       pending_apply=NULL,last_stage='CHANGE_PLAN_REJECTED',last_error_code=$2,
       provisioning_status=CASE WHEN masked_recurring_card IS NULL
         THEN 'PAYMENT_SETUP_PENDING' ELSE 'READY' END
     WHERE tenant_id=$1`,[input.tenantId,input.code]
  );
  await client.query(
    `UPDATE algoback_tenant_links SET last_stage='CHANGE_PLAN_REJECTED',
       last_error_code=$2,provisioning_status=(SELECT provisioning_status
         FROM algoback_subscription_links WHERE tenant_id=$1)
     WHERE tenant_id=$1`,[input.tenantId,input.code]
  );
  await auditTransition(client,input.tenantId,input.correlationId,
    'ALGOBACK_PLAN_CHANGE_REJECTED',input.code,{});
}

export async function saveSubscriptionProjection(client:PoolClient,input:{
  tenantId:string;data:AlgoBackResponse<'GET_SUBSCRIPTION'>['data'];correlationId:string;expectedGeneration?:string|null;
}):Promise<SubscriptionLinkRow> {
  await readSubscriptionLink(client,input.tenantId);
  if(input.expectedGeneration!==undefined && input.expectedGeneration!==((await currentCreationOperation(client,input.tenantId))?.id??null))
    throw new AlgoBackError('CONTRACT','ALGOBACK_GENERATION_CHANGED');
  // #5 is also an authoritative final cancellation receipt. #4 may already
  // report expiry after the provider's automatic terminal-state transition.
  // Match the accepted operation, tenant and exact link; expiry alone proves nothing.
  // Serialize with markPendingCommand: a concurrent new request must not have
  // its pending marker cleared using the receipt of an older operation.
  const pendingProjection=input.data.estado==='expirada' ? await client.query<{last_stage:string}>(
    `SELECT last_stage FROM algoback_subscription_links
     WHERE tenant_id=$1 AND algoback_subscription_id=$2 FOR UPDATE`,
    [input.tenantId,input.data.suscripcion_id]) : null;
  const cancellationReceipt=pendingProjection?.rows[0]?.last_stage==='STATE_CANCELAR_PENDING' ? await client.query(
    `SELECT receipt.id FROM algoback_operations operation
     JOIN algoback_subscription_links link ON link.tenant_id=operation.tenant_id
       AND link.id=operation.subscription_link_id
     JOIN audit_logs receipt ON receipt.tenant_id=operation.tenant_id
       AND receipt.request_id=operation.correlation_id AND receipt.entity_id=operation.tenant_id
       AND receipt.entity_type='algoback_subscription'
       AND receipt.action='ALGOBACK_CANCELLATION_REQUESTED'
       AND receipt.metadata->>'state'='cancelada'
     WHERE operation.tenant_id=$1 AND link.algoback_subscription_id=$2
       AND operation.command='CHANGE_SUBSCRIPTION_STATE' AND operation.status='SUCCEEDED'
       AND operation.attempts>0
       AND NOT EXISTS (SELECT 1 FROM algoback_operations newer
         WHERE newer.tenant_id=operation.tenant_id AND newer.subscription_link_id=operation.subscription_link_id
           AND newer.command='CHANGE_SUBSCRIPTION_STATE'
           AND (newer.created_at,newer.id)>(operation.created_at,operation.id))
       AND receipt.created_at>=COALESCE(operation.started_at,operation.created_at)
       AND (operation.result_subscription_id IS NULL OR operation.result_subscription_id=$2)
       AND (receipt.metadata->>'operationId' IS NULL OR receipt.metadata->>'operationId'=operation.id::text)
       AND (receipt.metadata->>'externalSubscriptionId' IS NULL OR receipt.metadata->>'externalSubscriptionId'=$2::text)
     LIMIT 1`,[input.tenantId,input.data.suscripcion_id]) : null;
  const inFlight=await client.query(`SELECT 1 FROM algoback_subscription_links link
    JOIN algoback_operations operation ON operation.tenant_id=link.tenant_id AND operation.subscription_link_id=link.id
    WHERE link.tenant_id=$1 AND link.pending_plan=$2 AND link.pending_cycle=$3
      AND operation.command='CHANGE_SUBSCRIPTION_PLAN' AND operation.status IN ('PENDING','IN_FLIGHT','RECONCILIATION_REQUIRED') LIMIT 1`,
    [input.tenantId,input.data.plan,input.data.ciclo]);
  if(inFlight.rowCount)throw new AlgoBackError('CONTRACT','ALGOBACK_PLAN_CHANGE_CONFIRMATION_REQUIRED');
  const planReceipt=await client.query<{metadata:{plan?:string;cycle?:string;apply?:string;effectiveOn?:string;prorationUnconfirmed?:boolean}}>(
    `SELECT metadata FROM audit_logs WHERE tenant_id=$1 AND action='ALGOBACK_PLAN_CHANGED'
       AND created_at>=COALESCE((SELECT max(created_at) FROM algoback_operations WHERE tenant_id=$1 AND command='CREATE_SUBSCRIPTION'),'-infinity'::timestamptz)
     ORDER BY created_at DESC,id DESC LIMIT 1`,[input.tenantId]);
  const receipt=planReceipt.rows[0]?.metadata;
  if(receipt?.plan===input.data.plan&&receipt.cycle===input.data.ciclo
    &&(receipt.prorationUnconfirmed||receipt.apply==='proximo_ciclo'&&(!receipt.effectiveOn||receipt.effectiveOn>new Intl.DateTimeFormat('en-CA',{timeZone:'America/Santo_Domingo',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date()))))
    throw new AlgoBackError('CONTRACT',receipt.prorationUnconfirmed?'ALGOBACK_PRORATION_CONFIRMATION_REQUIRED':'ALGOBACK_SCHEDULED_CHANGE_NOT_EFFECTIVE');
  const result=await client.query(
    `UPDATE algoback_subscription_links SET external_status=$2,requested_plan=$3::varchar,
       requested_cycle=$4::varchar,external_amount=$5,external_currency=$6,next_billing_on=$7,
       masked_recurring_card=$8::varchar,last_synced_at=CURRENT_TIMESTAMP,last_error_code=NULL,
       last_stage=CASE
         WHEN last_stage='STATE_ACTIVAR_PENDING' AND $2::varchar='activa'
           THEN 'SUBSCRIPTION_SYNCED'
         WHEN last_stage='STATE_SUSPENDER_PENDING' AND $2::varchar='suspendida'
           THEN 'SUBSCRIPTION_SYNCED'
         WHEN last_stage='STATE_CANCELAR_PENDING' AND $2::varchar IN ('cancelada_pendiente','cancelada')
           THEN 'SUBSCRIPTION_SYNCED'
         WHEN last_stage='STATE_CANCELAR_PENDING' AND $2::varchar='expirada' AND $11::boolean
           THEN 'SUBSCRIPTION_SYNCED'
         ELSE last_stage END,
       provisioning_status=CASE WHEN $10::boolean THEN 'READY' WHEN provisioning_status='PAYMENT_SETUP_PENDING'
         AND $8::varchar IS NOT NULL THEN 'READY' ELSE provisioning_status END,
       pending_plan=CASE WHEN pending_plan=$3::varchar AND pending_cycle=$4::varchar THEN NULL ELSE pending_plan END,
       pending_cycle=CASE WHEN pending_plan=$3::varchar AND pending_cycle=$4::varchar THEN NULL ELSE pending_cycle END,
       pending_apply=CASE WHEN pending_plan=$3::varchar AND pending_cycle=$4::varchar THEN NULL ELSE pending_apply END
     WHERE tenant_id=$1 AND algoback_subscription_id=$9 RETURNING id`,
    [input.tenantId,input.data.estado,input.data.plan,input.data.ciclo,input.data.monto,
      input.data.moneda,input.data.proximo_cobro,input.data.tarjeta_recurrente ?? null,
      input.data.suscripcion_id,subscriptionBillingMode(input.data.plan)==='INTERNAL',Boolean(cancellationReceipt?.rowCount)]
  );
  if (!result.rowCount) throw new Error('ALGOBACK_SUBSCRIPTION_ID_MISMATCH');
  await client.query(
    `UPDATE algoback_tenant_links SET provisioning_status=(
       SELECT provisioning_status FROM algoback_subscription_links WHERE tenant_id=$1
     ),last_stage='SUBSCRIPTION_SYNCED',last_error_code=NULL,last_synced_at=CURRENT_TIMESTAMP
     WHERE tenant_id=$1`,[input.tenantId]
  );
  const link=(await readSubscriptionLink(client,input.tenantId))!;
  // #4 confirma la suscripción; el ledger visible de pagos se proyecta
  // exclusivamente desde #8 para conservar una sola procedencia auditable.
  await auditTransition(client,input.tenantId,input.correlationId,'ALGOBACK_SUBSCRIPTION_SYNCED',
    String(input.data.suscripcion_id),{state:input.data.estado,plan:input.data.plan,cycle:input.data.ciclo,
      externalSubscriptionId:input.data.suscripcion_id,altaPagada:input.data.alta_pagada??null,montoCiclo:input.data.monto_ciclo??null,
      creationOperationId:(await currentCreationOperation(client,input.tenantId))?.id??null});
  return (await readSubscriptionLink(client,input.tenantId))!;
}

export async function markPendingCommand(client:PoolClient,input:{
  tenantId:string;plan?:ExternalPlanCode;
  cycle?:'mensual'|'anual';apply?:'inmediato'|'proximo_ciclo';stage:string;
}):Promise<SubscriptionLinkRow> {
  await client.query(
    `UPDATE algoback_subscription_links SET pending_plan=COALESCE($2,pending_plan),
       pending_cycle=COALESCE($3,pending_cycle),pending_apply=COALESCE($4,pending_apply),
       last_stage=$5,last_error_code=NULL WHERE tenant_id=$1`,
    [input.tenantId,input.plan ?? null,input.cycle ?? null,input.apply ?? null,input.stage]
  );
  return (await readSubscriptionLink(client,input.tenantId))!;
}

export async function unresolvedSubscriptionCommand(client:PoolClient,input:{
  tenantId:string;subscriptionLinkId:string;
}):Promise<OperationRow|null> {
  const result=await client.query<OperationRow>(
    `SELECT * FROM algoback_operations
      WHERE tenant_id=$1 AND subscription_link_id=$2
        AND command IN ('CHANGE_SUBSCRIPTION_PLAN','CHANGE_SUBSCRIPTION_STATE')
        AND status IN ('PENDING','IN_FLIGHT','RECONCILIATION_REQUIRED')
        AND NOT EXISTS (SELECT 1 FROM audit_logs resolution WHERE resolution.tenant_id=algoback_operations.tenant_id
          AND resolution.action='ALGOBACK_STATE_RECONCILED' AND resolution.metadata->>'operationId'=algoback_operations.id::text)
      ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
    [input.tenantId,input.subscriptionLinkId]
  );
  return result.rows[0] ?? null;
}

export async function upsertPaymentMirrors(client:PoolClient,input:{
  tenantId:string;subscriptionLinkId:string;
  payments:AlgoBackResponse<'GET_PAYMENTS'>['data'];
}):Promise<void> {
  for (const payment of input.payments) {
    const written=await client.query(
      `INSERT INTO saas_billing_payment_mirrors(
         tenant_id,subscription_link_id,external_payment_id,paid_at,amount,currency,
         source_amount,source_currency,exchange_rate,payment_method,external_status,encf
       ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       ON CONFLICT(external_payment_id) DO UPDATE SET
         paid_at=EXCLUDED.paid_at,amount=EXCLUDED.amount,currency=EXCLUDED.currency,
         source_amount=EXCLUDED.source_amount,source_currency=EXCLUDED.source_currency,
         exchange_rate=EXCLUDED.exchange_rate,payment_method=EXCLUDED.payment_method,
         external_status=EXCLUDED.external_status,encf=EXCLUDED.encf,last_seen_at=CURRENT_TIMESTAMP
       WHERE saas_billing_payment_mirrors.tenant_id=EXCLUDED.tenant_id
         AND saas_billing_payment_mirrors.subscription_link_id=EXCLUDED.subscription_link_id`,
      [input.tenantId,input.subscriptionLinkId,payment.pago_id,payment.fecha,payment.monto,
        payment.moneda,payment.monto_origen ?? null,payment.moneda_origen ?? null,
        payment.tasa ?? null,payment.metodo ?? null,payment.estado,payment.encf ?? null]
    );
    // external_payment_id es globalmente único. Si pertenece a otro tenant o
    // vínculo, el WHERE del UPSERT afecta cero filas: eso es una colisión de
    // identidad que exige reconciliación, nunca un sync exitoso silencioso.
    if (written.rowCount!==1) {
      throw new AlgoBackError('CONTRACT','ALGOBACK_PAYMENT_IDENTITY_COLLISION');
    }
  }
  await client.query(
    `UPDATE algoback_subscription_links SET payments_last_synced_at=CURRENT_TIMESTAMP
     WHERE tenant_id=$1 AND id=$2`,[input.tenantId,input.subscriptionLinkId]
  );
}

export async function readPaymentMirrors(client:PoolClient,input:{tenantId:string;page:number;limit:number;q?:string;status?:string;method?:string;desde?:string;hasta?:string;paymentIds?:number[]}) {
  const offset=(input.page-1)*input.limit;
  const values:unknown[]=[input.tenantId];
  const where=['tenant_id=$1'];
  const add=(sql:string,value:unknown)=>{values.push(value);where.push(sql.replace('?',`$${values.length}`));};
  const methodLabel="CASE WHEN lower(payment_method) IN ('tarjeta','card','credit_card','debit_card','azul') THEN 'Tarjeta' ELSE COALESCE(payment_method,'') END";
  if(input.q)add("(external_payment_id::text || ' ' || COALESCE(encf,'') || ' ' || COALESCE(payment_method,'') || ' ' || "+methodLabel+") ILIKE ?",'%'+input.q.replace(/[\\%_]/g,'\\$&')+'%');
  if(input.status)add('external_status=?',input.status);
  if(input.method)add("(COALESCE(payment_method,'') || ' ' || "+methodLabel+") ILIKE ?", '%'+input.method.replace(/[\\%_]/g,'\\$&')+'%');
  if(input.desde)add("(paid_at AT TIME ZONE 'America/Santo_Domingo') >= ?::date",input.desde);
  if(input.hasta)add("(paid_at AT TIME ZONE 'America/Santo_Domingo') < ?::date + interval '1 day'",input.hasta);
  if(input.paymentIds)add('external_payment_id=ANY(?::bigint[])',input.paymentIds);
  const predicate=where.join(' AND ');
  const limitParameter=values.length+1;

  const [items,total]=await Promise.all([
    client.query(
      `SELECT external_payment_id::float AS "paymentId",paid_at AS date,amount::float,
              currency,source_amount::float AS "sourceAmount",source_currency AS "sourceCurrency",
              exchange_rate::float AS "exchangeRate",payment_method AS method,
              external_status AS status,encf
         FROM saas_billing_payment_mirrors WHERE ${predicate}
        ORDER BY paid_at DESC,external_payment_id DESC LIMIT $${limitParameter} OFFSET $${limitParameter+1}`,
      [...values,input.limit,offset]
    ),
    client.query<{count:number}>(`SELECT COUNT(*)::int AS count FROM saas_billing_payment_mirrors WHERE ${predicate}`,values)
  ]);
  return {items:items.rows,page:input.page,limit:input.limit,total:total.rows[0]?.count ?? 0};
}

export async function auditTransition(client:PoolClient,tenantId:string,correlationId:string,
  action:string,_entityId:string,metadata:Record<string,unknown>):Promise<void> {
  await client.query(
    `INSERT INTO audit_logs(tenant_id,action,entity_type,entity_id,request_id,metadata)
     VALUES($1,$2,'algoback_subscription',$3,$4,$5::jsonb)`,
    [tenantId,action,tenantId,correlationId,JSON.stringify(metadata)]
  );
}

export function newOperationId():string { return randomUUID(); }
export type AlgoBackOperationResponse<O extends RequestOperation> = AlgoBackResponse<O>;
