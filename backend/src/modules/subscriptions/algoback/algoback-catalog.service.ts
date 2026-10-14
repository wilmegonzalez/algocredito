import { randomUUID } from 'node:crypto';
import { config } from '../../../core/config/environment.js';
import { AlgoBackClient } from './algoback.client.js';
import { normalizeCatalog } from './algoback-catalog.mapper.js';
import * as persistence from './algoback-catalog.repository.js';
import type { CatalogFreshness, CatalogProjection, EntitlementSnapshot } from './algoback-catalog.types.js';
import { AlgoBackError, normalizeAlgoBackError } from './algoback.errors.js';
import { configuredAlgoBackClient } from './algoback.service.js';
import { EXTERNAL_PLAN_CODES } from '../plan-catalog.contract.js';

const SYSTEM_CATALOG_CONTEXT='00000000-0000-4000-8000-000000000000';
const CATALOG_JOIN_POLL_MS=200;

export class AlgoBackEntitlementError extends Error {
  readonly status=503;
  constructor(readonly code:string,message:string) { super(message); }
}

export function catalogFreshness(
  lastSuccessAt:string|null,
  planCount:number,
  now=Date.now(),
  freshMs=config.ALGOBACK_CATALOG_TTL_SECONDS*1000
):CatalogFreshness {
  if (!lastSuccessAt || planCount===0) return 'ABSENT';
  return now-new Date(lastSuccessAt).getTime() <= freshMs ? 'FRESH' : 'STALE';
}

export function entitlementFreshness(
  confirmedAt:string,
  now=Date.now(),
  freshMs=config.ALGOBACK_PLAN_CATALOG_FRESH_MS,
  maxAgeMs=config.ALGOBACK_ENTITLEMENT_MAX_AGE_MS
):'FRESH'|'STALE'|'EXPIRED' {
  const age=now-new Date(confirmedAt).getTime();
  if (!Number.isFinite(age) || age<0) return 'EXPIRED';
  if (age<=freshMs) return 'FRESH';
  return age<=maxAgeMs ? 'STALE' : 'EXPIRED';
}

export function entitlementAllowsWrites(snapshot:EntitlementSnapshot,now=Date.now()):boolean {
  if (entitlementFreshness(snapshot.confirmedAt,now)==='EXPIRED') return false;
  if (snapshot.externalStatus==='activa') return true;
  if (snapshot.externalStatus!=='cancelada_pendiente' || !snapshot.nextBillingOn) return false;
  return snapshot.nextBillingOn >= new Date(now).toISOString().slice(0,10);
}

/** Cubre cada timeout y el backoff máximo antes de permitir otro sincronizador. */
export function catalogLeaseMilliseconds(
  timeoutMs:number,
  maxRetries:number,
  backoffMs:number
):number {
  let backoffBudget=0;
  for (let retry=0;retry<maxRetries;retry+=1) {
    backoffBudget+=Math.min(backoffMs*2**retry,60_000);
  }
  return Math.max(30_000,timeoutMs*(maxRetries+1)+backoffBudget+5_000);
}

export class AlgoBackCatalogService {
  constructor(private readonly client:AlgoBackClient=configuredAlgoBackClient()) {}

  async read():Promise<CatalogProjection> {
    const [state,plans]=await Promise.all([
      persistence.readCatalogState(),persistence.readCatalogPlans()
    ]);
    return {
      plans,
      freshness:catalogFreshness(state.lastSuccessAt,plans.length),
      fingerprint:state.catalogFingerprint,
      lastSuccessAt:state.lastSuccessAt
    };
  }

  /**
   * Catálogo de planes con last-known-good persistente.
   *
   * - Fresco (dentro de ALGOBACK_CATALOG_TTL_SECONDS): se sirve de la base sin
   *   llamar a AlgoBack.
   * - Vencido, o `forceRefresh`: se pide a AlgoBack, se valida, se normaliza,
   *   se persiste y se sirve el nuevo.
   * - Si ese refresh falla: sin `requireFresh` se sirve el último catálogo
   *   confirmado (nunca uno inventado); con `requireFresh` se falla cerrado.
   *
   * `forceRefresh` + `requireFresh` es lo que usa una operación comercial
   * (contratar o cambiar de plan): solo sigue con un catálogo que AlgoBack
   * acaba de confirmar, nunca con el de la caché.
   */
  async get(options:{requireFresh?:boolean;forceRefresh?:boolean;correlationId?:string}={}):Promise<CatalogProjection> {
    const current=await this.read();
    if (!options.forceRefresh && current.freshness==='FRESH') return current;
    const correlationId=options.correlationId ?? randomUUID();
    try {
      // Quien necesita un catálogo confirmado espera a una sincronización ya
      // en curso en vez de fallar; una lectura normal no espera a nadie.
      return options.forceRefresh || options.requireFresh
        ? await this.synchronizeOrJoin(correlationId,current.lastSuccessAt)
        : await this.synchronize(correlationId);
    } catch {
      const fallback=await this.read();
      if (!options.requireFresh && fallback.freshness!=='ABSENT') return fallback;
      throw new AlgoBackEntitlementError(
        fallback.freshness==='ABSENT' ? 'ALGOBACK_CATALOG_UNAVAILABLE' : 'ALGOBACK_CATALOG_STALE',
        fallback.freshness==='ABSENT'
          ? 'El catálogo de planes no está disponible en este momento.'
          : 'El catálogo de planes necesita una confirmación reciente antes de continuar.'
      );
    }
  }

  /**
   * Sincroniza, o se une a la sincronización que otro proceso ya tiene en
   * curso (el lease impide dos a la vez). Sirve el resultado de esa otra
   * solo si terminó con éxito después de `seenSuccessAt`, es decir, si
   * AlgoBack respondió mientras esta petición esperaba.
   */
  private async synchronizeOrJoin(correlationId:string,seenSuccessAt:string|null):Promise<CatalogProjection> {
    const deadline=Date.now()+catalogLeaseMilliseconds(
      config.ALGOBACK_BILLING_TIMEOUT_MS,
      config.ALGOBACK_BILLING_MAX_RETRIES,
      config.ALGOBACK_BILLING_BACKOFF_MS
    );
    const seen=seenSuccessAt ? new Date(seenSuccessAt).getTime() : null;
    for (;;) {
      try {
        return await this.synchronize(correlationId);
      } catch (error) {
        if (!(error instanceof AlgoBackError) || error.code!=='ALGOBACK_CATALOG_SYNC_IN_PROGRESS'
            || Date.now()>=deadline) throw error;
      }
      for (;;) {
        await new Promise(resolve => setTimeout(resolve,CATALOG_JOIN_POLL_MS));
        const state=await persistence.readCatalogState();
        const success=state.lastSuccessAt ? new Date(state.lastSuccessAt).getTime() : null;
        if (success!==null && success!==seen) return this.read();
        const leaseFree=!state.leaseOwner || !state.leaseExpiresAt
          || new Date(state.leaseExpiresAt).getTime()<=Date.now();
        if (leaseFree) break;
        if (Date.now()>=deadline) throw new AlgoBackError('CONTRACT','ALGOBACK_CATALOG_SYNC_IN_PROGRESS');
      }
    }
  }

  async synchronize(correlationId:string):Promise<CatalogProjection> {
    const owner=randomUUID();
    const leaseMs=catalogLeaseMilliseconds(
      config.ALGOBACK_BILLING_TIMEOUT_MS,
      config.ALGOBACK_BILLING_MAX_RETRIES,
      config.ALGOBACK_BILLING_BACKOFF_MS
    );
    if (!await persistence.acquireCatalogLease(owner,leaseMs)) {
      throw new AlgoBackError('CONTRACT','ALGOBACK_CATALOG_SYNC_IN_PROGRESS');
    }
    try {
      const response=await this.client.request({
        operation:'GET_PLANS',tenantId:SYSTEM_CATALOG_CONTEXT,correlationId
      });
      const normalized=normalizeCatalog(response.data);
      await persistence.saveCatalog({
        owner,fingerprint:normalized.fingerprint,
        plans:normalized.plans
      });
      const saved=await this.read();
      if (saved.plans.length!==normalized.plans.length
          || EXTERNAL_PLAN_CODES.some(code => !saved.plans.some(plan => plan.externalPlanCode === code))) {
        throw new AlgoBackError('CONTRACT','ALGOBACK_PLAN_MAPPING_INCOMPLETE');
      }
      return saved;
    } catch (error) {
      const safe=normalizeAlgoBackError(error);
      await persistence.recordCatalogFailure(owner,safe.code).catch(() => undefined);
      throw error;
    }
  }
}

export class AlgoBackEntitlementService {
  constructor(
    private readonly client:AlgoBackClient=configuredAlgoBackClient(),
    private readonly catalog=new AlgoBackCatalogService(client)
  ) {}

  async refreshIfNeeded(tenantId:string,correlationId:string=randomUUID()):Promise<EntitlementSnapshot|null> {
    const target=await persistence.entitlementTarget(tenantId);
    if (!target || target.billingAuthority!=='ALGOBACK') return target?.current ?? null;
    if (target.current && entitlementFreshness(target.current.confirmedAt)==='FRESH') {
      return target.current;
    }
    if (!target.subscriptionLinkId || !target.externalSubscriptionId) {
      if (target.current && entitlementFreshness(target.current.confirmedAt)!=='EXPIRED') return target.current;
      /*
       * Prueba del registro sin nada contratado en AlgoBack: no hay suscripción
       * remota que refrescar, y eso no es un error. Rigen los cupos de la
       * prueba local (refreshSubscriptionAccess la marca PENDING). Antes esto
       * lanzaba ALGOBACK_ENTITLEMENT_NOT_LINKED (503) en GET /subscription y
       * en cada escritura, y la pantalla de Suscripción no cargaba nunca.
       */
      if (!target.current && await persistence.tenantInRegistrationTrial(tenantId)) return null;
      throw new AlgoBackEntitlementError(
        'ALGOBACK_ENTITLEMENT_NOT_LINKED',
        'La suscripción todavía no tiene un vínculo confirmado con AlgoBack.'
      );
    }
    try {
      const catalog=await this.catalog.get({requireFresh:true,correlationId});
      const response=await this.client.request({
        operation:'GET_SUBSCRIPTION',externalId:Number(target.externalSubscriptionId),
        tenantId,correlationId
      });
      if (response.data.suscripcion_id!==Number(target.externalSubscriptionId)) {
        throw new AlgoBackError('INVALID_RESPONSE','ALGOBACK_SUBSCRIPTION_ID_MISMATCH');
      }
      const plan=catalog.plans.find(item => item.externalPlanCode===response.data.plan);
      if (!plan) throw new AlgoBackError('INVALID_RESPONSE','ALGOBACK_PLAN_MAPPING_INCOMPLETE');
      return await persistence.saveEntitlement({
        tenantId,subscriptionId:target.subscriptionId,
        subscriptionLinkId:target.subscriptionLinkId,
        externalSubscriptionId:Number(target.externalSubscriptionId),plan,
        billingCycle:response.data.ciclo,externalStatus:response.data.estado,
        nextBillingOn:response.data.proximo_cobro,correlationId,expectedGeneration:target.creationOperationId??null
      });
    } catch (error) {
      const current=(await persistence.entitlementTarget(tenantId))?.current;
      if (current && entitlementFreshness(current.confirmedAt)!=='EXPIRED') return current;
      if (error instanceof AlgoBackEntitlementError) throw error;
      throw new AlgoBackEntitlementError(
        'ALGOBACK_ENTITLEMENT_UNAVAILABLE',
        'No fue posible confirmar los límites de la suscripción con AlgoBack.'
      );
    }
  }
}
