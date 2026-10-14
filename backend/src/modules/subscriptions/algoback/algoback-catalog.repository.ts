import type { PoolClient } from 'pg';
import { repository } from '../../../core/database/repository.js';
import type { ModuleKey } from '../plan-limits.service.js';
import type {
  CatalogPlanProjection,
  EntitlementSnapshot,
  ExternalPlanCode
} from './algoback-catalog.types.js';
import { AlgoBackError } from './algoback.errors.js';
import { EXTERNAL_PLAN_CODES } from '../plan-catalog.contract.js';

type CatalogStateRow = {
  syncStatus: 'NEVER' | 'SUCCEEDED' | 'FAILED';
  catalogFingerprint: string | null;
  fetchedAt: string | null;
  lastSuccessAt: string | null;
  lastErrorCode: string | null;
  leaseOwner: string | null;
  leaseExpiresAt: string | null;
};

export interface CatalogWritePlan {
  externalPlanCode: ExternalPlanCode;
  name: string;
  currency: 'USD';
  priceMonthly: number;
  priceYearly: number;
  priceYearlyPerMonth: number;
  maxUsers: number | null;
  maxClients: number | null;
  maxActiveLoans: number | null;
  maxBranches: number | null;
  maxLoanProducts: number | null;
  includedFeatures: readonly string[];
  enabledModules: readonly ModuleKey[];
}

const PLAN_SELECT = `
  SELECT catalog.external_plan_code AS "externalPlanCode",
         mapping.local_plan_id AS "localPlanId", local.code AS "localPlanCode",
         catalog.name, catalog.currency,
         catalog.price_monthly::float AS "priceMonthly",
         catalog.price_yearly::float AS "priceYearly",
         catalog.price_yearly_per_month::float AS "priceYearlyPerMonth",
         catalog.max_users AS "maxUsers", catalog.max_clients AS "maxClients",
         catalog.max_active_loans AS "maxActiveLoans",
         catalog.max_branches AS "maxBranches",
         catalog.max_loan_products AS "maxLoanProducts",
         catalog.included_features AS "includedFeatures",
         catalog.enabled_modules AS "enabledModules",
         catalog.catalog_fingerprint AS "catalogFingerprint",
         catalog.fetched_at AS "fetchedAt"
    FROM algoback_plan_catalog catalog
    JOIN algoback_plan_mappings mapping
      ON mapping.external_plan_code=catalog.external_plan_code
     AND mapping.status='ACTIVE'
    JOIN plans local ON local.id=mapping.local_plan_id
   WHERE catalog.is_active=true`;

/**
 * Crea la fila singleton del estado de sincronización si todavía no existe.
 *
 * Esa fila es arranque, no dato: nace en `NEVER`, sin huella, sin fecha y sin
 * arrendamiento, que es exactamente lo que significa «esta instalación nunca
 * ha hablado con AlgoBack». Por eso no viaja en el respaldo de instalación
 * limpia —copiarla arrastraría las marcas de sincronización de la base de
 * donde se generó el respaldo, y una instalación recién hecha parecería estar
 * al día con un catálogo que nunca pidió—.
 *
 * Sin ella, `acquireCatalogLease` no actualiza ninguna fila y devuelve falso
 * para siempre: la sincronización quedaría desactivada en silencio.
 */
export async function ensureCatalogState(): Promise<void> {
  await repository.query(
    `INSERT INTO algoback_plan_catalog_state(singleton, sync_status)
     VALUES (true, 'NEVER')
     ON CONFLICT (singleton) DO NOTHING`
  );
}

export async function readCatalogState(): Promise<CatalogStateRow> {
  await ensureCatalogState();
  const result = await repository.query<CatalogStateRow>(
    `SELECT sync_status AS "syncStatus",
            catalog_fingerprint AS "catalogFingerprint",
            fetched_at AS "fetchedAt", last_success_at AS "lastSuccessAt",
            last_error_code AS "lastErrorCode", lease_owner AS "leaseOwner",
            lease_expires_at AS "leaseExpiresAt"
       FROM algoback_plan_catalog_state WHERE singleton=true`
  );
  if (!result.rows[0]) throw new AlgoBackError('CONTRACT', 'ALGOBACK_CATALOG_STATE_MISSING');
  return result.rows[0];
}

export async function readCatalogPlans(): Promise<CatalogPlanProjection[]> {
  const result = await repository.query<CatalogPlanProjection>(
    `${PLAN_SELECT} ORDER BY catalog.price_monthly,catalog.external_plan_code`
  );
  return result.rows;
}

export async function acquireCatalogLease(owner: string, leaseMs: number): Promise<boolean> {
  await ensureCatalogState();
  const result = await repository.query(
    `UPDATE algoback_plan_catalog_state
        SET lease_owner=$1, lease_expires_at=CURRENT_TIMESTAMP
              + ($2::double precision * interval '1 millisecond'),
            last_attempt_at=CURRENT_TIMESTAMP
      WHERE singleton=true
        AND (lease_owner IS NULL OR lease_expires_at <= CURRENT_TIMESTAMP)
      RETURNING singleton`,
    [owner, leaseMs]
  );
  return Boolean(result.rowCount);
}

export async function saveCatalog(input: {
  owner: string;
  fingerprint: string;
  plans: readonly CatalogWritePlan[];
}): Promise<void> {
  const client = await repository.connect();
  try {
    await client.query('BEGIN');
    const lease = await client.query(
      `SELECT 1 FROM algoback_plan_catalog_state
        WHERE singleton=true AND lease_owner=$1
          AND lease_expires_at > CURRENT_TIMESTAMP FOR UPDATE`,
      [input.owner]
    );
    if (!lease.rowCount) throw new AlgoBackError('CONTRACT', 'ALGOBACK_CATALOG_LEASE_LOST');
    for (const plan of input.plans) {
      await client.query(
        `INSERT INTO algoback_plan_catalog(
           external_plan_code,name,currency,price_monthly,price_yearly,price_yearly_per_month,
           max_users,max_clients,max_active_loans,max_branches,max_loan_products,
           included_features,enabled_modules,catalog_fingerprint,fetched_at,is_active
         ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,CURRENT_TIMESTAMP,true)
         ON CONFLICT(external_plan_code) DO UPDATE SET
           name=EXCLUDED.name,currency=EXCLUDED.currency,
           price_monthly=EXCLUDED.price_monthly,
           price_yearly=EXCLUDED.price_yearly,
           price_yearly_per_month=EXCLUDED.price_yearly_per_month,
           max_users=EXCLUDED.max_users,max_clients=EXCLUDED.max_clients,
           max_active_loans=EXCLUDED.max_active_loans,
           max_branches=EXCLUDED.max_branches,
           max_loan_products=EXCLUDED.max_loan_products,
           included_features=EXCLUDED.included_features,
           enabled_modules=EXCLUDED.enabled_modules,
           catalog_fingerprint=EXCLUDED.catalog_fingerprint,
           fetched_at=EXCLUDED.fetched_at,is_active=true`,
        [
          plan.externalPlanCode,plan.name,plan.currency,plan.priceMonthly,
          plan.priceYearly,plan.priceYearlyPerMonth,plan.maxUsers,plan.maxClients,
          plan.maxActiveLoans,plan.maxBranches,plan.maxLoanProducts,
          plan.includedFeatures,plan.enabledModules,input.fingerprint
        ]
      );
    }
    await client.query(
      `UPDATE algoback_plan_catalog
          SET is_active=false
        WHERE external_plan_code <> ALL($1::varchar[])`,
      [input.plans.map(plan => plan.externalPlanCode)]
    );
    await client.query(
      `UPDATE algoback_plan_catalog_state SET sync_status='SUCCEEDED',
          catalog_fingerprint=$2,fetched_at=CURRENT_TIMESTAMP,
          last_success_at=CURRENT_TIMESTAMP,last_error_code=NULL,
          lease_owner=NULL,lease_expires_at=NULL
        WHERE singleton=true AND lease_owner=$1`,
      [input.owner,input.fingerprint]
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function recordCatalogFailure(owner: string, code: string): Promise<void> {
  await repository.query(
    `UPDATE algoback_plan_catalog_state SET sync_status='FAILED',
        last_error_code=$2,lease_owner=NULL,lease_expires_at=NULL
      WHERE singleton=true AND lease_owner=$1`,
    [owner,code]
  );
}

type EntitlementTarget = {
  creationOperationId?:string|null;
  subscriptionId: string;
  billingAuthority: 'LOCAL_LEGACY' | 'ALGOBACK';
  subscriptionLinkId: string | null;
  externalSubscriptionId: string | null;
  current: EntitlementSnapshot | null;
};

const ENTITLEMENT_SELECT = `
  SELECT entitlement.id,entitlement.tenant_id AS "tenantId",
         entitlement.subscription_id AS "subscriptionId",
         entitlement.subscription_link_id AS "subscriptionLinkId",
         entitlement.local_plan_id AS "localPlanId",local.code AS "localPlanCode",
         entitlement.external_plan_code AS "externalPlanCode",
         entitlement.plan_name AS "planName", entitlement.currency,
         entitlement.price_monthly::float AS "priceMonthly",
         entitlement.price_yearly::float AS "priceYearly",
         entitlement.price_yearly_per_month::float AS "priceYearlyPerMonth",
         entitlement.billing_cycle AS "billingCycle",
         entitlement.external_status AS "externalStatus",
         entitlement.next_billing_on AS "nextBillingOn",
         entitlement.max_users AS "maxUsers",
         entitlement.max_clients AS "maxClients",
         entitlement.max_active_loans AS "maxActiveLoans",
         entitlement.max_branches AS "maxBranches",
         entitlement.max_loan_products AS "maxLoanProducts",
         entitlement.included_features AS "includedFeatures",
         entitlement.enabled_modules AS "enabledModules",
         entitlement.catalog_fingerprint AS "catalogFingerprint",
         entitlement.confirmed_at AS "confirmedAt"
    FROM subscription_entitlement_snapshots entitlement
    JOIN plans local ON local.id=entitlement.local_plan_id
   WHERE entitlement.tenant_id=$1 AND entitlement.superseded_at IS NULL`;

export async function currentEntitlement(
  client: PoolClient,
  tenantId: string
): Promise<EntitlementSnapshot | null> {
  const result = await client.query<EntitlementSnapshot>(ENTITLEMENT_SELECT,[tenantId]);
  return result.rows[0] ?? null;
}

/**
 * ¿Está el tenant en la prueba del registro, sin nada contratado en AlgoBack?
 *
 * El entitlement lo confirma AlgoBack cuando existe una suscripción suya, y
 * esa suscripción solo nace al contratar un plan. Una empresa recién
 * registrada —o registrada mientras AlgoBack no respondía— está en su prueba
 * local (TRIALING, plan TRIAL) y todavía no tiene nada que confirmar.
 *
 * Antes se exigía entitlement igualmente: la sesión del registro fallaba con
 * «La información confirmada de la suscripción no está disponible
 * temporalmente» después de haber creado usuario y empresa, y el login
 * posterior fallaba igual, siempre. Para contratar hace falta sesión, así que
 * la cuenta no salía nunca de ahí.
 *
 * Un link PENDING vacío preparado antes del precheck no es un contrato.
 * Un ID remoto o cualquier operación de alta impiden ese fallback:
 * una suscripción confirmada/incierta sin entitlement falla cerrado.
 */
export async function isAlgoBackRegistrationTrial(
  client: PoolClient,
  tenantId: string,
  localStatus: string | null | undefined
): Promise<boolean> {
  if (localStatus !== 'TRIALING') return false;
  const result = await client.query<{ contracted: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM algoback_subscription_links WHERE tenant_id = $1
         AND (algoback_subscription_id IS NOT NULL OR provisioning_status <> 'PENDING')
     ) OR EXISTS (
       SELECT 1 FROM algoback_operations WHERE tenant_id = $1
         AND command = 'CREATE_SUBSCRIPTION'
     ) AS contracted`,
    [tenantId]
  );
  return result.rows[0]?.contracted === false;
}

/** isAlgoBackRegistrationTrial con su propia conexión y la suscripción del tenant. */
export async function tenantInRegistrationTrial(tenantId: string): Promise<boolean> {
  return repository.withTenant(tenantId, async client => {
    const result = await client.query<{ status: string }>(
      `SELECT status FROM subscriptions WHERE tenant_id = $1`, [tenantId]
    );
    return isAlgoBackRegistrationTrial(client, tenantId, result.rows[0]?.status);
  });
}

export async function entitlementTarget(tenantId: string): Promise<EntitlementTarget | null> {
  return repository.withTenant(tenantId,async client => {
    const result = await client.query<{
      subscriptionId: string;
      billingAuthority: 'LOCAL_LEGACY' | 'ALGOBACK';
      subscriptionLinkId: string | null;
      externalSubscriptionId: string | null;
      creationOperationId:string|null;
    }>(
      `SELECT subscription.id AS "subscriptionId",
              subscription.billing_authority AS "billingAuthority",
              link.id AS "subscriptionLinkId",
              link.algoback_subscription_id AS "externalSubscriptionId",
              (SELECT id FROM algoback_operations WHERE tenant_id=$1 AND command='CREATE_SUBSCRIPTION'
                ORDER BY created_at DESC,id DESC LIMIT 1) AS "creationOperationId"
         FROM subscriptions subscription
         LEFT JOIN algoback_subscription_links link
           ON link.tenant_id=subscription.tenant_id
          AND link.subscription_id=subscription.id
        WHERE subscription.tenant_id=$1`,
      [tenantId]
    );
    const row=result.rows[0];
    return row ? {...row,current:await currentEntitlement(client,tenantId)} : null;
  });
}

export interface SaveEntitlementInput {
  expectedGeneration?:string|null;
  tenantId: string;
  subscriptionId: string;
  subscriptionLinkId: string;
  externalSubscriptionId: number;
  plan: CatalogPlanProjection;
  billingCycle: 'mensual' | 'anual';
  externalStatus: EntitlementSnapshot['externalStatus']|'pendiente_pago';
  nextBillingOn: string | null;
  correlationId: string;
}

export async function saveEntitlement(input: SaveEntitlementInput): Promise<EntitlementSnapshot> {
  return repository.withTenant(input.tenantId, client => saveEntitlementWithClient(client,input));
}

export async function saveEntitlementWithClient(client: PoolClient, input: SaveEntitlementInput): Promise<EntitlementSnapshot> {
  if(input.externalStatus==='pendiente_pago') throw new AlgoBackError('CONTRACT','ALGOBACK_PAYMENT_CONFIRMATION_PENDING');
  const inFlight=await client.query(`SELECT 1 FROM algoback_subscription_links link
    JOIN algoback_operations operation ON operation.tenant_id=link.tenant_id AND operation.subscription_link_id=link.id
    WHERE link.tenant_id=$1 AND link.pending_plan=$2 AND link.pending_cycle=$3
      AND operation.command='CHANGE_SUBSCRIPTION_PLAN' AND operation.status IN ('PENDING','IN_FLIGHT','RECONCILIATION_REQUIRED') LIMIT 1`,
    [input.tenantId,input.plan.externalPlanCode,input.billingCycle]);
  if(inFlight.rowCount)throw new AlgoBackError('CONTRACT','ALGOBACK_PLAN_CHANGE_CONFIRMATION_REQUIRED');
  const change=await client.query<{blocked:boolean}>(`SELECT
    (COALESCE((metadata->>'prorationUnconfirmed')::boolean,false)
      OR metadata->>'apply'='proximo_ciclo' AND (metadata->>'effectiveOn' IS NULL
        OR (metadata->>'effectiveOn')::date>(clock_timestamp() AT TIME ZONE 'America/Santo_Domingo')::date)) AS blocked
    FROM audit_logs WHERE tenant_id=$1 AND action='ALGOBACK_PLAN_CHANGED'
      AND metadata->>'plan'=$2 AND metadata->>'cycle'=$3
      AND created_at>=COALESCE((SELECT max(created_at) FROM algoback_operations WHERE tenant_id=$1 AND command='CREATE_SUBSCRIPTION'),'-infinity'::timestamptz) ORDER BY created_at DESC,id DESC LIMIT 1`,
    [input.tenantId,input.plan.externalPlanCode,input.billingCycle]);
  if(change.rows[0]?.blocked)throw new AlgoBackError('CONTRACT','ALGOBACK_PLAN_CHANGE_CONFIRMATION_REQUIRED');

    const identity=await client.query(
      `SELECT 1 FROM subscriptions subscription
       JOIN algoback_subscription_links link
         ON link.tenant_id=subscription.tenant_id
        AND link.subscription_id=subscription.id
       WHERE subscription.tenant_id=$1 AND subscription.id=$2
         AND subscription.billing_authority='ALGOBACK'
         AND link.id=$3 AND link.algoback_subscription_id=$4
       FOR UPDATE OF subscription,link`,
      [input.tenantId,input.subscriptionId,input.subscriptionLinkId,input.externalSubscriptionId]
    );
    if (!identity.rowCount) throw new AlgoBackError('CONTRACT','ALGOBACK_LINK_CHANGED');
    if(input.expectedGeneration!==undefined) {
      const generation=await client.query<{id:string}>(`SELECT id FROM algoback_operations WHERE tenant_id=$1
        AND command='CREATE_SUBSCRIPTION' ORDER BY created_at DESC,id DESC LIMIT 1`,[input.tenantId]);
      if((generation.rows[0]?.id??null)!==input.expectedGeneration)throw new AlgoBackError('CONTRACT','ALGOBACK_GENERATION_CHANGED');
    }

    const previous=await currentEntitlement(client,input.tenantId);
    await client.query(
      `UPDATE subscription_entitlement_snapshots SET superseded_at=CURRENT_TIMESTAMP
        WHERE tenant_id=$1 AND superseded_at IS NULL`,
      [input.tenantId]
    );
    const inserted=await client.query<{id:string}>(
      `INSERT INTO subscription_entitlement_snapshots(
         tenant_id,subscription_id,subscription_link_id,local_plan_id,
         external_plan_code,plan_name,currency,price_monthly,price_yearly,price_yearly_per_month,
         billing_cycle,external_status,next_billing_on,
         max_users,max_clients,max_active_loans,max_branches,max_loan_products,
         included_features,enabled_modules,catalog_fingerprint,confirmed_at
       ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,CURRENT_TIMESTAMP)
       RETURNING id`,
      [
        input.tenantId,input.subscriptionId,input.subscriptionLinkId,
        input.plan.localPlanId,input.plan.externalPlanCode,input.plan.name,
        input.plan.currency,input.plan.priceMonthly,input.plan.priceYearly,input.plan.priceYearlyPerMonth,
        input.billingCycle,input.externalStatus,input.nextBillingOn,input.plan.maxUsers,
        input.plan.maxClients,input.plan.maxActiveLoans,input.plan.maxBranches,
        input.plan.maxLoanProducts,input.plan.includedFeatures,
        input.plan.enabledModules,input.plan.catalogFingerprint
      ]
    );
    await client.query(
      `INSERT INTO audit_logs(tenant_id,action,entity_type,entity_id,request_id,metadata)
       VALUES($1,'ALGOBACK_ENTITLEMENT_CONFIRMED','subscription_entitlement',$2,$3,$4::jsonb)`,
      [input.tenantId,inserted.rows[0]!.id,input.correlationId,JSON.stringify({
        externalPlanCode:input.plan.externalPlanCode,
        externalStatus:input.externalStatus,
        previousPlanCode:previous?.externalPlanCode ?? null,
        previousStatus:previous?.externalStatus ?? null,
        externalSubscriptionId:input.externalSubscriptionId,
        catalogFingerprint:input.plan.catalogFingerprint
      })]
    );
    return (await currentEntitlement(client,input.tenantId))!;
}

export async function recommendedExternalPlan(
  client: PoolClient,
  input: { limitColumn?: 'max_users'|'max_clients'|'max_active_loans'|'max_branches'|'max_loan_products'; used?: number; module?: ModuleKey }
): Promise<{code:string;name:string}|null> {
  const condition=input.module
    ? '$1::text = ANY(catalog.enabled_modules)'
    : `catalog.${input.limitColumn} IS NULL OR catalog.${input.limitColumn} > $1::int`;
  const value=input.module ?? input.used ?? 0;
  const result=await client.query<{code:string;name:string}>(
    `SELECT local.code,catalog.name FROM algoback_plan_catalog catalog
     JOIN algoback_plan_mappings mapping
       ON mapping.external_plan_code=catalog.external_plan_code AND mapping.status='ACTIVE'
     JOIN plans local ON local.id=mapping.local_plan_id
     WHERE catalog.is_active=true AND (${condition})
       AND catalog.external_plan_code=ANY($2::varchar[])
     ORDER BY catalog.price_monthly,catalog.external_plan_code LIMIT 1`,
    [value, EXTERNAL_PLAN_CODES]
  );
  return result.rows[0] ?? null;
}
