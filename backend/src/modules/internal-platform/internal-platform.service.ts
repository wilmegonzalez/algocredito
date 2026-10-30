import {createHash} from 'node:crypto';
import {readStoredFile} from '../../shared/secure-file-storage.js';
import {financialOperatorOverview} from '../../core/policies/financial-operator.js';
import type { PoolClient } from 'pg';
import { refreshSubscriptionAccess } from '../subscriptions/subscription-policy.service.js';
import { AlgoBackEntitlementError } from '../subscriptions/algoback/algoback-catalog.service.js';
import { InternalPlatformError } from './internal-platform.errors.js';
import { AuthorizationError, verifyEnvelope } from '../accounts/regulatory-authorization.js';
import { importVerifiedAuthorization } from '../accounts/regulatory-import.repository.js';
import { internalPlatformRepository as repository } from './internal-platform.repository.js';
import type {
  InternalMachinePrincipal,
  InternalMutationContext,
  InternalMutationResult
} from './internal-platform.types.js';
import {
  operationalComponentHealth,
  operationalHealth,
  type OperationalComponent
} from './operational-health.service.js';
import type { ListTenantsInput } from './internal-platform.schemas.js';
import { config } from '../../core/config/environment.js';
import { AlgoBackProvisioningService } from '../subscriptions/algoback/algoback-provisioning.service.js';
import * as provisioning from '../subscriptions/algoback/algoback-provisioning.repository.js';
import { saveEntitlementWithClient } from '../subscriptions/algoback/algoback-catalog.repository.js';
import { cancellationRecoverySchema, type CancellationRecoveryInput } from './internal-platform.schemas.js';
import * as billingOperations from '../subscriptions/algoback/algoback.repository.js';
import type { OperationRow } from '../subscriptions/algoback/algoback.types.js';

interface RequestMetadata {
  requestId: string;
  ipAddress: string | null;
  userAgent: string | null;
}

interface MutationInput extends RequestMetadata {
  tenantId: string;
  principal: InternalMachinePrincipal;
  reason: string;
  metadata?: Record<string, unknown>;
}

async function freshSnapshot(client: PoolClient, tenantId: string) {
  try {
    await refreshSubscriptionAccess(client, tenantId);
  } catch (error) {
    // Internal Platform debe poder diagnosticar la ausencia de proyección sin
    // degradar a `plans`. Otros errores siguen propagándose.
    if (!(error instanceof AlgoBackEntitlementError)) throw error;
  }
  await repository.closeExpiredTrialPeriod(client, tenantId);
  return repository.tenantSnapshot(client, tenantId);
}

function mutationContext(input: MutationInput): InternalMutationContext {
  if (!input.principal.actorId || !input.principal.idempotencyKey) {
    throw new InternalPlatformError(
      400,
      'MUTATION_CONTEXT_REQUIRED',
      'Actor externo e Idempotency-Key son obligatorios.'
    );
  }
  return {
    clientId: input.principal.clientId,
    keyId: input.principal.keyId,
    correlationId: input.principal.correlationId,
    actorId: input.principal.actorId,
    idempotencyKey: input.principal.idempotencyKey,
    bodyHash: input.principal.bodyHash,
    requestId: input.requestId,
    ipAddress: input.ipAddress,
    userAgent: input.userAgent
  };
}

async function recordFailure(
  input: MutationInput,
  action: string,
  error: unknown
): Promise<void> {
  const auditInput = {
    tenantId: input.tenantId,
    clientId: input.principal.clientId,
    keyId: input.principal.keyId,
    actorId: input.principal.actorId,
    action,
    outcome: 'FAILURE' as const,
    reason: error instanceof InternalPlatformError ? error.code : 'UNEXPECTED_ERROR',
    idempotencyKey: input.principal.idempotencyKey,
    requestId: input.requestId,
    correlationId: input.principal.correlationId,
    ipAddress: input.ipAddress,
    userAgent: input.userAgent,
    metadata: { ...input.metadata, requestedTenantId: input.tenantId }
  };
  try {
    await repository.recordInternalAudit(auditInput);
  } catch (auditError) {
    if ((auditError as { code?: string }).code === '23503') {
      try {
        await repository.recordInternalAudit({ ...auditInput, tenantId: null });
        return;
      } catch (fallbackError) {
        console.error(
          `[${input.requestId}] no fue posible auditar fallo interno`,
          fallbackError
        );
        return;
      }
    }
    console.error(`[${input.requestId}] no fue posible auditar fallo interno`, auditError);
  }
}

async function mutateTenant<T>(
  input: MutationInput,
  operation: string,
  action: string,
  work: (client: PoolClient, context: InternalMutationContext) => Promise<T>
): Promise<InternalMutationResult<T>> {
  const context = mutationContext(input);
  try {
    return await repository.withTenant(input.tenantId, (client) =>
      repository.executeIdempotent(
        client,
        input.tenantId,
        operation,
        context,
        async () => {
          const body = await work(client, context);
          await repository.recordInternalAudit({
            tenantId: input.tenantId,
            clientId: context.clientId,
            keyId: context.keyId,
            actorId: context.actorId,
            action,
            outcome: 'SUCCESS',
            reason: input.reason,
            idempotencyKey: context.idempotencyKey,
            requestId: context.requestId,
            correlationId: context.correlationId,
            ipAddress: context.ipAddress,
            userAgent: context.userAgent,
            metadata: input.metadata
          }, client);
          return body;
        }
      )
    );
  } catch (error) {
    await recordFailure(input, action, error);
    throw error;
  }
}

export async function listTenants(
  input: ListTenantsInput,
  principal: InternalMachinePrincipal,
  request: RequestMetadata
) {
  const prefetched=new Map<string,Awaited<ReturnType<typeof freshSnapshot>>>();
  let catalogFallback=false;
  let page:{ids:string[];total:number};
  try {
    page=await repository.listTenantIds(input);
  } catch (error) {
    if ((error as {code?:unknown}).code!=='42501') throw error;
    catalogFallback=true;
    const usesMetadataFilter=Boolean(input.status||input.plan||input.trial||input.subscription);
    if (!usesMetadataFilter) {
      page=await repository.listOrganizationIds({
        search:input.search,limit:input.limit,offset:input.offset
      });
    } else {
      const candidates=await repository.listOrganizationIds({
        search:input.search,limit:100_000,offset:0
      });
      const snapshots=[];
      for (let index=0;index<candidates.ids.length;index+=5) {
        snapshots.push(...await Promise.all(candidates.ids.slice(index,index+5).map((tenantId)=>
          repository.withTenant(tenantId,(client)=>freshSnapshot(client,tenantId))
        )));
      }
      const filtered=snapshots.filter((tenant)=>{
        const trial=tenant.trial?.active?'ACTIVE':tenant.trial?'EXPIRED':'NONE';
        return (!input.status||tenant.status===input.status)
          && (!input.plan||tenant.subscription?.plan?.code===input.plan)
          && (!input.trial||trial===input.trial)
          && (!input.subscription||(tenant.subscription?.status??'NONE')===input.subscription);
      });
      for (const tenant of filtered) prefetched.set(tenant.tenantId,tenant);
      page={
        ids:filtered.slice(input.offset,input.offset+input.limit).map((tenant)=>tenant.tenantId),
        total:filtered.length
      };
    }
  }
  const tenants=[];
  for (let index=0;index<page.ids.length;index+=5) {
    tenants.push(...await Promise.all(page.ids.slice(index,index+5).map((tenantId)=>
      prefetched.get(tenantId)
      ?? repository.withTenant(tenantId,(client)=>freshSnapshot(client,tenantId))
    )));
  }
  await repository.recordInternalAudit({
    clientId: principal.clientId,
    keyId: principal.keyId,
    action: 'PLATFORM_TENANTS_LISTED',
    outcome: 'SUCCESS',
    requestId: request.requestId,
    correlationId: principal.correlationId,
    ipAddress: request.ipAddress,
    userAgent: request.userAgent,
    metadata: {
      limit: input.limit, offset: input.offset, returned: tenants.length,
      filters: {
        search: input.search.length > 0, status: input.status ?? null,
        plan: input.plan ?? null, trial: input.trial ?? null,
        subscription: input.subscription ?? null,
        catalogFallback
      }
    }
  });
  return { items: tenants, limit: input.limit, offset: input.offset, total: page.total };
}

export async function getOperationalHealth(
  principal: InternalMachinePrincipal,
  request: RequestMetadata
) {
  const result = await operationalHealth();
  await repository.recordInternalAudit({
    clientId: principal.clientId,
    keyId: principal.keyId,
    action: 'PLATFORM_OPERATIONS_HEALTH_VIEWED',
    outcome: 'SUCCESS',
    requestId: request.requestId,
    correlationId: principal.correlationId,
    ipAddress: request.ipAddress,
    userAgent: request.userAgent,
    metadata: { status: result.status }
  });
  return result;
}

export async function getOperationalComponentHealth(
  component: OperationalComponent,
  principal: InternalMachinePrincipal,
  request: RequestMetadata
) {
  const result = await operationalComponentHealth(component);
  await repository.recordInternalAudit({
    clientId: principal.clientId,
    keyId: principal.keyId,
    action: 'PLATFORM_OPERATIONS_COMPONENT_VIEWED',
    outcome: 'SUCCESS',
    requestId: request.requestId,
    correlationId: principal.correlationId,
    ipAddress: request.ipAddress,
    userAgent: request.userAgent,
    metadata: { component, status: result.value.status }
  });
  return result;
}

export async function getTenant(
  tenantId: string,
  principal: InternalMachinePrincipal,
  request: RequestMetadata
) {
  const tenant = await repository.withTenant(tenantId, async (client) => ({
    ...await freshSnapshot(client, tenantId),
    trialHistory: await repository.trialHistory(client, tenantId)
  }));
  await repository.recordInternalAudit({
    tenantId,
    clientId: principal.clientId,
    keyId: principal.keyId,
    action: 'PLATFORM_TENANT_VIEWED',
    outcome: 'SUCCESS',
    requestId: request.requestId,
    correlationId: principal.correlationId,
    ipAddress: request.ipAddress,
    userAgent: request.userAgent
  });
  return tenant;
}

export async function getTenantSubscription(
  tenantId: string,
  principal: InternalMachinePrincipal,
  request: RequestMetadata
) {
  const tenant = await repository.withTenant(
    tenantId,
    (client) => freshSnapshot(client, tenantId)
  );
  await repository.recordInternalAudit({
    tenantId,
    clientId: principal.clientId,
    keyId: principal.keyId,
    action: 'PLATFORM_SUBSCRIPTION_VIEWED',
    outcome: 'SUCCESS',
    requestId: request.requestId,
    correlationId: principal.correlationId,
    ipAddress: request.ipAddress,
    userAgent: request.userAgent
  });
  return { tenantId: tenant.tenantId, subscription: tenant.subscription };
}

export async function getTenantOverview(
  tenantId: string,
  principal: InternalMachinePrincipal,
  request: RequestMetadata
) {
  const result = await repository.withTenant(tenantId, async (client) => {
    const tenant = await freshSnapshot(client, tenantId);
    const overview = await repository.tenantOverview(client, tenantId);
    const criticalAlerts = overview.recentErrors.filter(
      (alert: { severity: string }) => alert.severity === 'CRITICAL'
    ).length;
    const warningAlerts = overview.recentErrors.length - criticalAlerts;
    const usageWarning = [overview.usage.users.percentage, overview.usage.activeLoans.percentage]
      .some((value) => value !== null && value >= 85);
    const reasons: string[] = [];
    if (tenant.status !== 'ACTIVE') reasons.push(`TENANT_${tenant.status}`);
    if (criticalAlerts) reasons.push('CRITICAL_OPERATIONAL_ALERTS');
    if (warningAlerts) reasons.push('RECENT_OPERATIONAL_ERRORS');
    if (usageWarning) reasons.push('PLAN_USAGE_HIGH');
    return {
      ...overview,
      overallStatus: tenant.status !== 'ACTIVE' || criticalAlerts
        ? 'CRITICAL'
        : warningAlerts || usageWarning
          ? 'WARNING'
          : 'HEALTHY',
      statusReasons: reasons
    };
  });
  await repository.recordInternalAudit({
    tenantId,
    clientId: principal.clientId,
    keyId: principal.keyId,
    action: 'PLATFORM_TENANT_OVERVIEW_VIEWED',
    outcome: 'SUCCESS',
    requestId: request.requestId,
    correlationId: principal.correlationId,
    ipAddress: request.ipAddress,
    userAgent: request.userAgent
  });
  return result;
}

export function suspend(input: MutationInput) {
  return mutateTenant(input, 'TENANT_SUSPEND', 'PLATFORM_TENANT_SUSPENDED', async (client, context) => {
    await repository.suspendTenant(client, input.tenantId, context.actorId, input.reason);
    return freshSnapshot(client, input.tenantId);
  });
}

export function reactivate(input: MutationInput) {
  return mutateTenant(input, 'TENANT_REACTIVATE', 'PLATFORM_TENANT_REACTIVATED', async (client) => {
    await repository.reactivateTenant(client, input.tenantId);
    return freshSnapshot(client, input.tenantId);
  });
}

export function extendTrial(input: MutationInput & { days: number }) {
  return mutateTenant(input, 'TRIAL_EXTEND', 'PLATFORM_TRIAL_EXTENDED', async (client) => {
    await repository.extendTrial(client, input.tenantId, input.days);
    return freshSnapshot(client, input.tenantId);
  });
}

export function grantTrial14Days(input: MutationInput) {
  return mutateTenant(input, 'TRIAL_GRANT_14_DAYS', 'PLATFORM_TRIAL_GRANTED', async (client, context) => {
    await repository.closeExpiredTrialPeriod(client, input.tenantId);
    await repository.grantTrial14Days(
      client,
      input.tenantId,
      context.actorId,
      input.reason
    );
    return freshSnapshot(client, input.tenantId);
  });
}

export function extendSubscription(input: MutationInput & { days: number }) {
  return mutateTenant(
    input,
    'SUBSCRIPTION_EXTEND',
    'PLATFORM_SUBSCRIPTION_EXTENDED',
    async (client) => {
      await refreshSubscriptionAccess(client, input.tenantId);
      await repository.extendSubscription(client, input.tenantId, input.days);
      return freshSnapshot(client, input.tenantId);
    }
  );
}

export function changeSubscriptionPlan(input: MutationInput & { planCode: string }) {
  if (config.SUBSCRIPTION_BILLING_AUTHORITY === 'ALGOBACK') {
    throw new InternalPlatformError(
      409,
      'ALGOBACK_PLAN_CHANGE_REQUIRED',
      'El plan efectivo pertenece a AlgoBack; usa el lifecycle de suscripción y reconciliación.'
    );
  }
  return mutateTenant(
    input,
    'SUBSCRIPTION_CHANGE_PLAN',
    'PLATFORM_SUBSCRIPTION_PLAN_CHANGED',
    async (client) => {
      await repository.changeSubscriptionPlan(client, input.tenantId, input.planCode);
      return freshSnapshot(client, input.tenantId);
    }
  );
}

export async function linkAlgoBackSubscription(input: MutationInput & {externalSubscriptionId:number}) {
  mutationContext(input);
  // All remote reads finish before the idempotent database transaction begins.
  let remote:Awaited<ReturnType<AlgoBackProvisioningService['remoteSubscriptionForLink']>>;
  try {
    remote=await new AlgoBackProvisioningService().remoteSubscriptionForLink(
      input.tenantId,input.externalSubscriptionId,input.requestId);
  } catch(error) {
    await recordFailure(input,'PLATFORM_ALGOBACK_SUBSCRIPTION_LINKED',error);
    throw error;
  }
  return mutateTenant(input,'SUBSCRIPTION_ALGOBACK_LINK','PLATFORM_ALGOBACK_SUBSCRIPTION_LINKED',async client=>{
    const target=await provisioning.ensureTenantLink(client,input.tenantId);
    if (!target || target.externalTenantId!==remote.target.externalTenantId) {
      throw new InternalPlatformError(409,'ALGOBACK_TENANT_LINK_CHANGED','El vínculo del tenant cambió durante la confirmación.');
    }
    const link=await provisioning.ensureSubscriptionLink(client,target);
    if (link.externalSubscriptionId && Number(link.externalSubscriptionId)!==input.externalSubscriptionId) {
      throw new InternalPlatformError(409,'ALGOBACK_SUBSCRIPTION_ALREADY_LINKED','Ya existe otra suscripción remota vinculada.');
    }
    if (link.pendingPlan || await provisioning.unresolvedSubscriptionCommand(client,{
      tenantId:input.tenantId,subscriptionLinkId:link.id})) {
      throw new InternalPlatformError(409,'ALGOBACK_COMMAND_IN_PROGRESS','Hay un cambio comercial pendiente de resolución.');
    }
    input.metadata={...input.metadata,previousPlan:link.requestedPlan,previousStatus:link.externalStatus,
      confirmedPlan:remote.data.plan,confirmedStatus:remote.data.estado};
    await client.query(`UPDATE algoback_subscription_links SET algoback_subscription_id=$2,
      provisioning_status='READY',last_stage='ADMIN_REMOTE_LINK' WHERE tenant_id=$1`,
      [input.tenantId,input.externalSubscriptionId]);
    await provisioning.saveSubscriptionProjection(client,{tenantId:input.tenantId,data:remote.data,correlationId:input.requestId});
    await saveEntitlementWithClient(client,{tenantId:input.tenantId,
      subscriptionId:target.subscriptionId,subscriptionLinkId:link.id,
      externalSubscriptionId:input.externalSubscriptionId,plan:remote.plan,
      billingCycle:remote.data.ciclo,externalStatus:remote.data.estado,
      nextBillingOn:remote.data.proximo_cobro,correlationId:input.requestId});
    return freshSnapshot(client,input.tenantId);
  });
}

/** Tenant-scoped inspection of the original command and administrative proposals. */
export async function inspectAlgoBackCancellationRecovery(tenantId:string) {
  return repository.withTenant(tenantId,async client=>{
    const link=await provisioning.readSubscriptionLink(client,tenantId);
    if(!link?.externalSubscriptionId) throw new InternalPlatformError(404,'ALGOBACK_SUBSCRIPTION_NOT_LINKED','No existe un vínculo de facturación.');
    const rows=await client.query<OperationRow & {requested_at:string}>(
      `SELECT *,to_char(COALESCE(started_at,created_at) AT TIME ZONE 'UTC',
        'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS requested_at FROM algoback_operations operation
       WHERE tenant_id=$1 AND subscription_link_id=$2 AND command='CHANGE_SUBSCRIPTION_STATE'
         AND status='RECONCILIATION_REQUIRED' AND attempts>0
         AND NOT EXISTS (SELECT 1 FROM audit_logs resolution WHERE resolution.tenant_id=operation.tenant_id
           AND resolution.action='ALGOBACK_STATE_RECONCILED' AND resolution.metadata->>'operationId'=operation.id::text)
       ORDER BY created_at DESC LIMIT 1`,[tenantId,link.id]);
    const operation=rows.rows[0];
    const proposals=operation?await client.query<{id:string;actor_id:string;evidence_reference:string}>(
      `SELECT id,metadata->>'actorId' AS actor_id,metadata->'proposal'->'evidence'->>'reference' AS evidence_reference
       FROM audit_logs WHERE tenant_id=$1 AND action='ALGOBACK_CANCELLATION_RECOVERY_PROPOSED'
         AND metadata->'proposal'->>'operationId'=$2 ORDER BY created_at DESC LIMIT 5`,[tenantId,operation.id]):null;
    return {externalSubscriptionId:Number(link.externalSubscriptionId),currentState:link.externalStatus,
      operation:operation?{id:operation.id,status:operation.status,requestedAt:operation.requested_at,
        cancellationIntentConfirmed:await new AlgoBackProvisioningService().stateCommandIntent(client,tenantId,link,operation)==='cancelar'}:null,
      proposals:proposals?.rows??[]};
  });
}

/** An audited administrative decision, never fabricated provider #4 evidence. */
export async function recoverAlgoBackCancellation(
  input:MutationInput & {data:CancellationRecoveryInput},
  billingService=new AlgoBackProvisioningService()
) {
  const context=mutationContext(input);
  if(config.SUBSCRIPTION_BILLING_AUTHORITY!=='ALGOBACK') throw new InternalPlatformError(
    409,'ALGOBACK_AUTHORITY_REQUIRED','La recuperación requiere facturación externa.');
  const data=cancellationRecoverySchema.parse(input.data);
  const proposal=data.stage==='PROPOSE'?null:await repository.withTenant(input.tenantId,async client=>{
    const row=await client.query<{metadata:Record<string,unknown>}>(
      `SELECT metadata FROM audit_logs WHERE tenant_id=$1 AND id=$2
       AND action='ALGOBACK_CANCELLATION_RECOVERY_PROPOSED'`,[input.tenantId,data.proposalId]);
    if(!row.rows[0]) throw new InternalPlatformError(404,'RECOVERY_PROPOSAL_NOT_FOUND','La revisión no existe para esta empresa.');
    return row.rows[0].metadata;
  });
  const proposed=data.stage==='PROPOSE'?data:cancellationRecoverySchema.parse(proposal?.['proposal']);
  if(proposed.stage!=='PROPOSE') throw new InternalPlatformError(409,'RECOVERY_EVIDENCE_INVALID','La evidencia de revisión no es válida.');
  if(data.stage==='APPROVE' && proposal?.['actorId']===context.actorId) throw new InternalPlatformError(
    409,'INDEPENDENT_REVIEW_REQUIRED','Otra persona autorizada debe revisar la evidencia.');
  if(data.stage==='APPROVE' && proposal?.['clientId']!==context.clientId) throw new InternalPlatformError(
    409,'RECOVERY_REVIEW_IDENTITY_MISMATCH','La revisión debe pertenecer a la misma autoridad administrativa.');
  // Only documented reads. Ownership is checked by the existing signed #4 path.
  const remote=await billingService.remoteSubscriptionForLink(input.tenantId,
    proposed.externalSubscriptionId,input.requestId);
  if(!['cancelada','expirada'].includes(remote.data.estado)) throw new InternalPlatformError(
    409,'RECOVERY_REMOTE_STATE_CONFLICT','El estado actual no permite confirmar esta recuperación.');
  return billingOperations.algobackRepository.withOperationLock(input.tenantId,'subscription-command',()=>
    mutateTenant(input,`CANCELLATION_RECOVERY_${data.stage}`,`PLATFORM_CANCELLATION_RECOVERY_${data.stage}`,async client=>{
      const link=await provisioning.readSubscriptionLink(client,input.tenantId);
      const target=await provisioning.ensureTenantLink(client,input.tenantId);
      if(!link || Number(link.externalSubscriptionId)!==proposed.externalSubscriptionId
        || !target || target.externalTenantId!==remote.target.externalTenantId) throw new InternalPlatformError(
          409,'RECOVERY_IDENTITY_MISMATCH','La evidencia no corresponde al vínculo actual.');
      const rows=await client.query<OperationRow & {evidence_time_valid:boolean}>(
        `SELECT *,($4::timestamptz>=COALESCE(started_at,created_at)
          AND $4::timestamptz<=clock_timestamp()) AS evidence_time_valid
         FROM algoback_operations WHERE tenant_id=$1 AND id=$2
         AND subscription_link_id=$3 AND command='CHANGE_SUBSCRIPTION_STATE'
         AND status='RECONCILIATION_REQUIRED' AND attempts>0 FOR UPDATE`,
        [input.tenantId,proposed.operationId,link.id,proposed.evidence.confirmedAt]);
      const operation=rows.rows[0];
      if(!operation || (await provisioning.unresolvedSubscriptionCommand(client,{
        tenantId:input.tenantId,subscriptionLinkId:link.id}))?.id!==operation.id) throw new InternalPlatformError(
          409,'RECOVERY_OPERATION_NOT_PENDING','La operación ya no está pendiente o no corresponde al vínculo.');
      if(await billingService.stateCommandIntent(client,input.tenantId,link,operation)!=='cancelar') throw new InternalPlatformError(
        409,'RECOVERY_CANCELLATION_INTENT_REQUIRED','No se acreditó la solicitud original de cancelación.');
      if(!operation.evidence_time_valid) throw new InternalPlatformError(
          409,'RECOVERY_EVIDENCE_TIME_INVALID','La confirmación debe ser posterior a la solicitud y no futura.');
      const newer=await client.query(`SELECT 1 FROM algoback_operations newer
        JOIN algoback_operations original ON original.tenant_id=newer.tenant_id AND original.id=$3
        WHERE newer.tenant_id=$1 AND newer.subscription_link_id=$2 AND newer.command='CHANGE_SUBSCRIPTION_STATE'
        AND (newer.created_at,newer.id)>(original.created_at,original.id) LIMIT 1`,
        [input.tenantId,link.id,operation.id]);
      if(newer.rowCount) throw new InternalPlatformError(409,'RECOVERY_OPERATION_SUPERSEDED','Existe una solicitud posterior que debe revisarse.');
      if(data.stage==='PROPOSE') {
        const inserted=await client.query<{id:string}>(`INSERT INTO audit_logs
          (tenant_id,action,entity_type,entity_id,request_id,metadata)
          VALUES($1,'ALGOBACK_CANCELLATION_RECOVERY_PROPOSED','algoback_subscription',$1,$2,$3::jsonb)
          RETURNING id`,[input.tenantId,input.requestId,JSON.stringify({actorId:context.actorId,
            clientId:context.clientId,proposal:proposed,remoteState:remote.data.estado})]);
        return {status:'REVIEW_REQUIRED' as const,proposalId:inserted.rows[0]!.id,
          operationId:operation.id,externalSubscriptionId:proposed.externalSubscriptionId};
      }
      input.metadata={operationId:operation.id,proposalId:data.proposalId,
        proposerActorId:proposal?.['actorId'],reviewerActorId:context.actorId,
        evidence:proposed.evidence,remoteState:remote.data.estado};
      await provisioning.auditTransition(client,input.tenantId,input.requestId,'ALGOBACK_STATE_RECONCILED',operation.id,
        {...input.metadata,requestedAction:'cancelar',resolutionSource:'ADMINISTRATIVE_REVIEW',
          confirmedState:'cancelada',state:remote.data.estado});
      // Preserve the immutable uncertain operation. Resolve only its blocking
      // marker and project the real current #4 through the existing authority.
      if(!await provisioning.unresolvedSubscriptionCommand(client,{tenantId:input.tenantId,subscriptionLinkId:link.id})) {
        await client.query(`UPDATE algoback_subscription_links SET provisioning_status='READY',
          last_stage='ADMIN_CANCELLATION_REVIEWED',last_error_code=NULL WHERE tenant_id=$1 AND id=$2`,[input.tenantId,link.id]);
      }
      await provisioning.saveSubscriptionProjection(client,{tenantId:input.tenantId,data:remote.data,correlationId:input.requestId});
      await saveEntitlementWithClient(client,{tenantId:input.tenantId,subscriptionId:link.subscriptionId,
        subscriptionLinkId:link.id,externalSubscriptionId:proposed.externalSubscriptionId,plan:remote.plan,
        billingCycle:remote.data.ciclo,externalStatus:remote.data.estado,
        nextBillingOn:remote.data.proximo_cobro,correlationId:input.requestId});
      return {status:'RESOLVED' as const,proposalId:data.proposalId,operationId:operation.id,
        externalSubscriptionId:proposed.externalSubscriptionId};
    }));
}

/**
 * 161: importa una autorización regulatoria firmada por la plataforma. El
 * backend verifica la firma Ed25519, la clave de confianza y la revocación; la
 * escritura la hace el rol regulatorio dedicado (nunca el runtime) y la base
 * valida tenant, instalación, identidad legal, clase, orden y vigencia. El
 * documento ya importado es idempotente; otro documento con el mismo
 * identificador se rechaza.
 */
export function recordAccountAuthorization(input: MutationInput & { data: import('./internal-platform.schemas.js').AccountAuthorizationInput }) {
  return mutateTenant(input, 'ACCOUNT_AUTHORIZATION_IMPORT', 'PLATFORM_ACCOUNT_AUTHORIZATION_IMPORTED',
    async (client, context) => {
      if (!context.actorId) {
        throw new InternalPlatformError(400, 'INTERNAL_ACTOR_REQUIRED', 'La autorización exige identificar a la persona de la plataforma.');
      }
      let verified;
      try {
        verified = verifyEnvelope(input.data.envelope);
      } catch (error) {
        if (error instanceof AuthorizationError) throw new InternalPlatformError(error.status, error.code, 'Documento de autorización rechazado.');
        throw error;
      }
      if (verified.document.tenantId !== input.tenantId) {
        throw new InternalPlatformError(422, 'ACCOUNT_AUTHORIZATION_TENANT_MISMATCH', 'El documento corresponde a otra empresa.');
      }
      try {
        await importVerifiedAuthorization({ tenantId: input.tenantId, verified, via: 'PLATFORM_API',
          importedBy: `platform:${context.clientId}:${context.actorId}` });
      } catch (error) {
        if (error instanceof AuthorizationError) throw new InternalPlatformError(error.status, error.code, 'Documento de autorización rechazado.');
        throw error;
      }
      return accountAuthorizations(client, input.tenantId);
    });
}

async function accountAuthorizations(client: PoolClient, tenantId: string) {
  const signed = await client.query(`SELECT regulatory_class AS "regulatoryClass", sequence, action, authorization_id AS "authorizationId",
      authority, license_reference AS "licenseReference", valid_from::text AS "validFrom", valid_until::text AS "validUntil",
      legal_valid_until::text AS "legalValidUntil", key_id AS "keyId", document_sha256 AS "documentSha256",
      imported_via AS "importedVia", imported_at AS "importedAt",
      account_class_authorized_161(tenant_id, regulatory_class) AS "currentInDatabase"
    FROM account_signed_authorizations WHERE tenant_id=$1 ORDER BY regulatory_class, sequence`, [tenantId]);
  // Las autorizaciones sin firma de la 160 se conservan como evidencia y no habilitan.
  const legacy = await client.query(`SELECT regulatory_class AS "regulatoryClass", sequence, action, authority,
      license_reference AS "licenseReference", valid_from::text AS "validFrom", valid_until::text AS "validUntil",
      created_at AS "createdAt"
    FROM account_regulatory_authorizations WHERE tenant_id=$1 ORDER BY regulatory_class, sequence`, [tenantId]);
  return { tenantId, items: signed.rows, legacyUnsigned: legacy.rows.map(row => ({ ...row, trusted: false })) };
}

async function institutionLinks(client: PoolClient, tenantId: string) {
  const links = await client.query(`SELECT id, legal_name AS "legalName", tax_id AS "taxId", representative_role AS "representativeRole",
      status, version, representation_valid_until::text AS "representationValidUntil",document_snapshot AS "documents", requested_by AS "requestedBy", requested_by_name AS "requestedByName",
      requested_at AS "requestedAt", reviewed_by_platform AS "reviewedBy", reviewed_at AS "reviewedAt", review_reason AS "reviewReason",
      ended_at AS "endedAt", end_reason AS "endReason", terms_version AS "termsVersion", terms_text AS "termsText"
    FROM account_institution_links WHERE tenant_id=$1 ORDER BY requested_at DESC`, [tenantId]);
  const company = (await client.query(`SELECT legal_name AS "legalName", tax_id AS "taxId", entity_type AS "entityType"
    FROM organizations WHERE id=$1`, [tenantId])).rows[0] ?? null;
  return { tenantId, subscriber: company,financialOperator:await financialOperatorOverview(client,tenantId,true), items: links.rows };
}

/** Vinculaciones de institución operadora de una empresa, con su evidencia, para la revisión de plataforma. */
export async function getInstitutionLinks(tenantId: string) {
  return repository.withTenant(tenantId, client => institutionLinks(client, tenantId));
}

/** Documento de representación de una vinculación; la plataforma lo revisa antes de decidir. */
export async function getInstitutionLinkDocument(tenantId: string, documentId: string) {
  return repository.withTenant(tenantId, async client => {
    const row = (await client.query(`SELECT f.storage_key AS "storageKey", f.mime_type AS "mimeType", d.sha256
      FROM account_enablement_documents d JOIN stored_files f ON f.id=d.file_id AND f.tenant_id=d.tenant_id
      WHERE d.tenant_id=$1 AND d.id=$2
        AND EXISTS (SELECT 1 FROM account_institution_links l WHERE l.tenant_id=d.tenant_id AND d.id=ANY(l.document_ids))`,
      [tenantId, documentId])).rows[0];
    if (!row) throw new InternalPlatformError(404, 'DOCUMENT_NOT_FOUND', 'Documento no encontrado.');
    return row as { storageKey: string; mimeType: string; sha256: string };
  });
}

/**
 * Decisión de plataforma sobre una vinculación (176): aprobar o rechazar una solicitud en
 * revisión, o revocar una aprobada. Revisa una persona de la plataforma identificada, que la
 * base exige distinta de quien la solicitó y ajena a la empresa. Aprobar no habilita ningún
 * tipo de cuenta: solo reconoce a la institución operadora.
 */
export function decideInstitutionLink(input: MutationInput & { linkId: string; data: import('./internal-platform.schemas.js').InstitutionLinkDecisionInput }) {
  const action = { APPROVE: 'PLATFORM_ACCOUNT_INSTITUTION_LINK_APPROVED', REJECT: 'PLATFORM_ACCOUNT_INSTITUTION_LINK_REJECTED',
    REVOKE: 'PLATFORM_ACCOUNT_INSTITUTION_LINK_REVOKED' }[input.data.decision];
  return mutateTenant(input, 'ACCOUNT_INSTITUTION_LINK_DECISION', action, async (client, context) => {
    if (!context.actorId) {
      throw new InternalPlatformError(400, 'INTERNAL_ACTOR_REQUIRED', 'La revisión exige identificar a la persona de la plataforma.');
    }
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('account-institution:'||$1::text,176))", [input.tenantId]);
    const link = (await client.query('SELECT status, version FROM account_institution_links WHERE tenant_id=$1 AND id=$2 FOR UPDATE',
      [input.tenantId, input.linkId])).rows[0];
    if (!link) throw new InternalPlatformError(404, 'ACCOUNT_INSTITUTION_LINK_NOT_FOUND', 'Vinculación no encontrada.');
    if (link.version !== input.data.expectedVersion) {
      throw new InternalPlatformError(409, 'ACCOUNT_INSTITUTION_LINK_STALE', 'La vinculación cambió. Vuelve a consultarla.');
    }
    const expected = input.data.decision === 'REVOKE' ? 'APPROVED' : 'PENDING_REVIEW';
    if (link.status !== expected) {
      throw new InternalPlatformError(409, 'ACCOUNT_INSTITUTION_LINK_TRANSITION_INVALID', 'La vinculación no admite esta decisión.');
    }
    if(input.data.decision==='APPROVE'){
      const documents=(await client.query(`SELECT d.sha256,f.storage_key FROM account_institution_links l
        JOIN account_enablement_documents d ON d.tenant_id=l.tenant_id AND d.id=ANY(l.document_ids)
        JOIN stored_files f ON f.tenant_id=d.tenant_id AND f.id=d.file_id AND f.sha256=d.sha256
        WHERE l.tenant_id=$1 AND l.id=$2`,[input.tenantId,input.linkId])).rows;
      if(!documents.length)throw new InternalPlatformError(409,'DOCUMENT_INTEGRITY_FAILED','La representación necesita evidencia íntegra antes de aprobarse.');
      for(const file of documents){
        let bytes:Buffer;
        try{bytes=await readStoredFile(file.storage_key);}catch{throw new InternalPlatformError(409,'DOCUMENT_INTEGRITY_FAILED','No se pudo leer el respaldo privado de la representación.');}
        if(createHash('sha256').update(bytes).digest('hex')!==file.sha256)
          throw new InternalPlatformError(409,'DOCUMENT_INTEGRITY_FAILED','No se pudo confirmar la integridad del respaldo de representación.');
      }
    }
    try {
      if (input.data.decision === 'REVOKE') {
        await client.query(`UPDATE account_institution_links SET status='REVOKED', ended_by_platform=$3, end_reason=$4, version=version+1
          WHERE tenant_id=$1 AND id=$2`, [input.tenantId, input.linkId, context.actorId, input.data.reason]);
      } else {
        await client.query(`UPDATE account_institution_links SET status=$3, reviewed_by_platform=$4, review_reason=$5, version=version+1
          WHERE tenant_id=$1 AND id=$2`, [input.tenantId, input.linkId, input.data.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED',
          context.actorId, input.data.reason]);
      }
    } catch (error) {
      const message = (error as { message?: string }).message ?? '';
      if (message === 'ACCOUNT_INSTITUTION_SELF_REVIEW') {
        throw new InternalPlatformError(409, message, 'Quien solicitó la vinculación, o un miembro de la empresa, no puede revisarla.');
      }
      if (message.startsWith('FINANCIAL_OPERATOR_')) throw new InternalPlatformError(409,message,'La institución no puede sustituir a la operadora fijada o su representación no está vigente.');
      if (message.startsWith('ACCOUNT_INSTITUTION_')) throw new InternalPlatformError(422, message, 'La vinculación no admite esta decisión.');
      throw error;
    }
    return institutionLinks(client, input.tenantId);
  });
}

export async function getAccountAuthorizations(tenantId: string) {
  return repository.withTenant(tenantId, client => accountAuthorizations(client, tenantId));
}
