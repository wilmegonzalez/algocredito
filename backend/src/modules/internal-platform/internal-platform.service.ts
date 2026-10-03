import type { PoolClient } from 'pg';
import { refreshSubscriptionAccess } from '../subscriptions/subscription-policy.service.js';
import { AlgoBackEntitlementError } from '../subscriptions/algoback/algoback-catalog.service.js';
import { InternalPlatformError } from './internal-platform.errors.js';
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
