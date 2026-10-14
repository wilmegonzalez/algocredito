import type { EffectiveEntitlements, EntitlementSource } from '../../shared/entitlements.contract.js';
import { resolveEffectiveEntitlements, unavailableEntitlements } from './effective-entitlements.policy.js';
import { requiresInitialPayment, initialPaymentConfirmed } from './algoback/algoback-provisioning.repository.js';
import { OPTIONAL_MODULE_KEYS } from './plan-limits.service.js';
import { devSimulation } from './dev-subscription.service.js';
import type { PoolClient } from 'pg';
import {
  currentEntitlement,
  isAlgoBackRegistrationTrial,
  recommendedExternalPlan
} from './algoback/algoback-catalog.repository.js';
import {
  AlgoBackEntitlementError,
  entitlementAllowsWrites,
  entitlementFreshness
} from './algoback/algoback-catalog.service.js';
import { LIVE_LOAN_STATUSES_SQL } from '../../shared/loan-status.js';

export type SubscriptionStatus =
  | 'TRIALING'
  | 'ACTIVE'
  | 'PAST_DUE'
  | 'GRACE_PERIOD'
  | 'SUSPENDED'
  | 'CANCELLED'
  | 'CANCELED'
  | 'EXPIRED';

export interface SubscriptionAccess {
  entitlements: EffectiveEntitlements;
  status: SubscriptionStatus;
  trialStartsAt: string;
  trialEndsAt: string | null;
  currentPeriodEndsAt: string | null;
  planCode: string;
  planName: string;
  priceMonthly: number;
  /** Total de un año pagado por adelantado, o `null` si el plan no lo ofrece. */
  priceYearly: number | null;
  /** Moneda del precio del plan (ISO 4217), no la de la cartera del inquilino. */
  currency: string;
  maxUsers: number | null;
  maxActiveLoans: number | null;
  maxClients: number | null;
  maxBranches: number | null;
  maxLoanProducts: number | null;
  includedModules: readonly string[];
  features: readonly string[];
  canWrite: boolean;
  readOnlyReason: 'TRIAL_EXPIRED' | 'PERIOD_EXPIRED' | 'SUBSCRIPTION_INACTIVE'
    | 'ENTITLEMENT_UNAVAILABLE' | null;
  daysRemaining: number;
  trialLoanUsage: {
    used: number;
    limit: number;
    remaining: number;
  };
  minimumPaidPlan: {
    code: string;
    name: string;
    priceMonthly: number;
  } | null;
  /**
   * El plan más barato que activa cada módulo bloqueado.
   *
   * Va aquí y no en la pantalla porque el catálogo vive en la base de datos:
   * cambiar qué incluye un plan es una decisión comercial y no debería
   * obligar a desplegar el frontend para que el mensaje deje de mentir.
   */
  moduleUpgrades: Readonly<Record<string, { code: string; name: string }>>;
  /**
   * Estado de la confirmación con AlgoBack. Solo existe con autoridad ALGOBACK.
   *
   * `PENDING`: la empresa está en la prueba del registro y todavía no contrató
   * nada en AlgoBack; rigen los cupos y módulos de la prueba local. No es un
   * error ni un bloqueo: la pantalla lo dice para que se sepa por qué no hay
   * datos de facturación. `CONFIRMED`: rige el entitlement de AlgoBack.
   */
  billingConfirmation?: 'CONFIRMED' | 'PENDING';
  /**
   * Lo que el plan contratado no incluye.
   *
   * Los módulos salen del plan, no del estado: antes solo se cerraban durante
   * la prueba y cualquier plan de pago abría todo. Los cupos siguen siendo
   * exclusivos de la prueba, y fuera de ella llegan en cero.
   */
  /**
   * Lo que el plan contratado no incluye y hasta dónde llega.
   *
   * `limits` ya no es exclusivo de la prueba: fuera de ella trae los cupos del
   * plan, y `null` significa sin límite, que es como se expresa el plan
   * Empresarial. Antes llegaba en cero fuera de la prueba y la pantalla no
   * podía distinguir «ninguno» de «sin tope».
   */
  planRestrictions: {
    active: boolean;
    blockedModules: readonly string[];
    scope: 'TRIAL' | 'PLAN';
    limits: {
      loans: number | null;
      clients: number | null;
      branches: number | null;
      users: number | null;
      loanProducts: number | null;
    };
    usage: {
      loans: number;
      clients: number;
      branches: number;
      users: number;
      loanProducts: number;
    };
  };
}

export function subscriptionCanWrite(
  status: SubscriptionStatus,
  trialEndsAt: Date | string | null,
  currentPeriodEndsAt: Date | string | null,
  priceMonthly = 0,
  now = new Date()
): boolean {
  if (status === 'TRIALING') {
    return Boolean(trialEndsAt && new Date(trialEndsAt).getTime() > now.getTime());
  }
  if (status === 'ACTIVE') {
    return priceMonthly > 0 && (!currentPeriodEndsAt
      || new Date(currentPeriodEndsAt).getTime() > now.getTime());
  }
  if (status === 'GRACE_PERIOD') {
    return Boolean(currentPeriodEndsAt
      && new Date(currentPeriodEndsAt).getTime() > now.getTime());
  }
  return false;
}

export async function refreshSubscriptionAccess(
  client: PoolClient,
  tenantId: string,
  options: {
    /**
     * Los usos —préstamos vivos, clientes, sucursales, usuarios, productos—
     * se cuentan sobre tablas enteras. La comprobación de escritura de cada
     * petición solo necesita saber si se puede escribir: con `false` los
     * contadores salen en cero y no se recorre nada (medido: 8,5 ms por
     * escritura en una cartera de 30.000 préstamos).
     */
    includeUsage?: boolean;
    includeRecommendations?: boolean;
  } = {}
): Promise<SubscriptionAccess | null> {
  const includeUsage = options.includeUsage !== false;
  if (!devSimulation(tenantId)) await client.query(
    `UPDATE subscriptions
     SET status = 'PAST_DUE'
     WHERE tenant_id = $1
       AND billing_authority = 'LOCAL_LEGACY'
       AND (
         (status = 'TRIALING' AND (trial_ends_at IS NULL OR trial_ends_at <= CURRENT_TIMESTAMP))
         OR
         (status = 'ACTIVE' AND current_period_ends_at IS NOT NULL
          AND current_period_ends_at <= CURRENT_TIMESTAMP)
         OR
         (status = 'GRACE_PERIOD'
          AND COALESCE(grace_period_ends_at, current_period_ends_at) <= CURRENT_TIMESTAMP)
       )`,
    [tenantId]
  );

  const result = await client.query(
    `SELECT s.status, s.billing_authority AS "billingAuthority",
            s.created_at AS "trialStartsAt",
            s.trial_ends_at AS "trialEndsAt",
            s.current_period_ends_at AS "currentPeriodEndsAt",
            p.code AS "planCode", p.name AS "planName",
            p.price_monthly::float AS "priceMonthly",
            p.price_yearly::float AS "priceYearly",
            p.currency AS "currency",
            /*
             * El cupo de préstamos es de activos, no de originados. Antes
             * salía de trial_loan_usage, que es histórico: una empresa que
             * liquidaba todo seguía apareciendo al tope con la cartera vacía.
             */
            jsonb_build_object(
              'used', CASE WHEN $2::boolean THEN (
                SELECT COUNT(*)::int FROM loans
                WHERE loans.tenant_id = s.tenant_id
                  AND loans.status IN (${LIVE_LOAN_STATUSES_SQL})
              ) ELSE 0 END,
              'limit', s.trial_loan_limit,
              'remaining', GREATEST(
                s.trial_loan_limit - CASE WHEN $2::boolean THEN (
                  SELECT COUNT(*)::int FROM loans
                  WHERE loans.tenant_id = s.tenant_id
                    AND loans.status IN (${LIVE_LOAN_STATUSES_SQL})
                ) ELSE 0 END,
                0
              )
            ) AS "trialLoanUsage",
            CASE
              WHEN s.status = 'TRIALING' AND s.trial_ends_at > CURRENT_TIMESTAMP THEN true
              WHEN s.status = 'ACTIVE' AND p.price_monthly > 0
                AND (s.current_period_ends_at IS NULL OR s.current_period_ends_at > CURRENT_TIMESTAMP)
                THEN true
              WHEN s.status = 'GRACE_PERIOD' AND p.price_monthly > 0
                AND COALESCE(s.grace_period_ends_at, s.current_period_ends_at)
                    > CURRENT_TIMESTAMP
                THEN true
              ELSE false
            END AS "canWrite",
            CASE
              /*
               * Una prueba vencida se reconoce por no haber tenido nunca un
               * período de pago, no por el código del plan. Antes esto miraba
               * code = 'STARTER' porque ese era el plan gratuito; desde la
               * migración 097 STARTER se cobra y la condición señalaba a
               * empresas que sí habían pagado.
               */
              WHEN s.status = 'PAST_DUE'
                   AND s.current_period_ends_at IS NULL
                   AND s.trial_ends_at IS NOT NULL
                   AND s.trial_ends_at <= CURRENT_TIMESTAMP
                THEN 'TRIAL_EXPIRED'
              WHEN s.status = 'TRIALING' AND s.trial_ends_at <= CURRENT_TIMESTAMP
                THEN 'TRIAL_EXPIRED'
              WHEN s.status = 'ACTIVE' AND s.current_period_ends_at IS NOT NULL
                   AND s.current_period_ends_at <= CURRENT_TIMESTAMP
                THEN 'PERIOD_EXPIRED'
              WHEN s.status = 'ACTIVE' AND p.price_monthly <= 0
                THEN 'SUBSCRIPTION_INACTIVE'
              WHEN s.status IN ('PAST_DUE', 'SUSPENDED', 'CANCELLED', 'CANCELED', 'EXPIRED')
                THEN 'SUBSCRIPTION_INACTIVE'
              ELSE NULL
            END AS "readOnlyReason",
            CASE
              WHEN s.status = 'TRIALING' AND s.trial_ends_at > CURRENT_TIMESTAMP
                THEN CEIL(EXTRACT(EPOCH FROM (s.trial_ends_at - CURRENT_TIMESTAMP)) / 86400)::int
              WHEN s.status = 'ACTIVE'
                   AND s.current_period_ends_at > CURRENT_TIMESTAMP
                THEN CEIL(EXTRACT(EPOCH FROM (s.current_period_ends_at - CURRENT_TIMESTAMP)) / 86400)::int
              WHEN s.status = 'GRACE_PERIOD'
                   AND COALESCE(s.grace_period_ends_at, s.current_period_ends_at)
                       > CURRENT_TIMESTAMP
                THEN CEIL(EXTRACT(EPOCH FROM (
                  COALESCE(s.grace_period_ends_at, s.current_period_ends_at)
                  - CURRENT_TIMESTAMP
                )) / 86400)::int
              ELSE 0
            END AS "daysRemaining",
            (
              SELECT jsonb_build_object(
                'code', minimum_plan.code,
                'name', minimum_plan.name,
                'priceMonthly', minimum_plan.price_monthly::float
              )
              FROM plans minimum_plan
              WHERE minimum_plan.is_active = true
                AND minimum_plan.is_listed = true
              ORDER BY minimum_plan.price_monthly, minimum_plan.created_at
              LIMIT 1
            ) AS "minimumPaidPlan",
            s.trial_client_limit AS "trialClientLimit",
            s.trial_branch_limit AS "trialBranchLimit",
            s.trial_user_limit AS "trialUserLimit",
            p.max_clients AS "planClientLimit",
            p.max_branches AS "planBranchLimit",
            p.max_users AS "planUserLimit",
            p.max_active_loans AS "planLoanLimit",
            p.max_loan_products AS "planLoanProductLimit",
            p.included_modules AS "includedModules", p.features,
            jsonb_build_object(
              'clients', CASE WHEN $2::boolean THEN (
                SELECT COUNT(*)::int FROM clients
                WHERE clients.tenant_id = s.tenant_id
              ) ELSE 0 END,
              'branches', CASE WHEN $2::boolean THEN (
                SELECT COUNT(*)::int FROM branches
                WHERE branches.tenant_id = s.tenant_id
                  AND branches.archived_at IS NULL
              ) ELSE 0 END,
              'users', CASE WHEN $2::boolean THEN (
                SELECT COUNT(*)::int FROM memberships
                WHERE memberships.tenant_id = s.tenant_id
                  AND memberships.is_active = true
              ) ELSE 0 END,
              'loanProducts', CASE WHEN $2::boolean THEN (
                SELECT COUNT(*)::int FROM loan_products
                WHERE loan_products.tenant_id = s.tenant_id
                  AND loan_products.is_active = true
              ) ELSE 0 END
            ) AS "resourceUsage",
            (
              SELECT COALESCE(jsonb_object_agg(faltante, plan_minimo), '{}'::jsonb)
              FROM unnest($3::text[]) AS faltante
              CROSS JOIN LATERAL (
                SELECT jsonb_build_object('code', candidato.code, 'name', candidato.name)
                FROM plans candidato
                WHERE candidato.is_active = true
                  AND candidato.is_listed = true
                  AND faltante = ANY(candidato.included_modules)
                ORDER BY candidato.price_monthly, candidato.created_at
                LIMIT 1
              ) AS plan_minimo(plan_minimo)
              WHERE NOT (faltante = ANY(p.included_modules))
            ) AS "moduleUpgrades"
     FROM subscriptions s
     JOIN plans p ON p.id = s.plan_id
     WHERE s.tenant_id = $1`,
    [tenantId, includeUsage, options.includeRecommendations === false ? [] : OPTIONAL_MODULE_KEYS]
  );
  const row = result.rows[0];
  if (!row) return null;
  const simulation = devSimulation(tenantId);
  if (simulation && row.billingAuthority !== 'ALGOBACK') {
    Object.assign(row, {
      status: simulation.status, planCode: simulation.plan, planName: simulation.name,
      priceMonthly: simulation.priceMonthly, priceYearly: simulation.priceYearly, currency: simulation.currency,
      canWrite: simulation.status === 'ACTIVE',
      readOnlyReason: simulation.status === 'ACTIVE' ? null : 'SUBSCRIPTION_INACTIVE',
      planClientLimit: simulation.limits.clients, planBranchLimit: simulation.limits.branches,
      planUserLimit: simulation.limits.users, planLoanLimit: simulation.limits.loans,
      planLoanProductLimit: simulation.limits.loanProducts, includedModules: simulation.modules,
      features: simulation.features,
      resourceUsage: Object.fromEntries(Object.entries(simulation.usage).map(([key, value]) =>
        [key, Math.max(value, Number(row.resourceUsage?.[key] ?? 0))])),
      trialLoanUsage: { ...row.trialLoanUsage, used: Math.max(simulation.usage.loans, Number(row.trialLoanUsage?.used ?? 0)) }
    });
  }
  const enPrueba = row.status === 'TRIALING' && row.canWrite === true;
  const {
    trialClientLimit, trialBranchLimit, trialUserLimit,
    planClientLimit, planBranchLimit, planUserLimit, planLoanLimit,
    planLoanProductLimit,
    includedModules, resourceUsage, moduleUpgrades,
    ...access
  } = row;
  /*
   * Bloqueado es «no está en lo que incluye el plan», y se calcula siempre,
   * pague o no. Un plan sin módulos declarados los deja fuera todos; es el
   * caso de Emprendedor y de una base anterior a la migración 096.
   */
  const incluidos: readonly string[] = includedModules ?? [];
  const numero = (valor: unknown): number | null =>
    valor === null || valor === undefined ? null : Number(valor);
  const uso = resourceUsage ?? {};
  const localAccess = {
    ...access,
    maxUsers: numero(planUserLimit),
    maxActiveLoans: numero(planLoanLimit),
    maxClients: numero(planClientLimit),
    maxBranches: numero(planBranchLimit),
    maxLoanProducts: numero(planLoanProductLimit),
    includedModules: incluidos,
    features: Array.isArray(row.features) ? row.features : [],
    moduleUpgrades: moduleUpgrades ?? {},
    planRestrictions: {
      active: true,
      blockedModules: OPTIONAL_MODULE_KEYS.filter(
        (modulo) => !incluidos.includes(modulo)
      ),
      scope: enPrueba ? 'TRIAL' : 'PLAN',
      /*
       * Durante la prueba mandan los cupos de la prueba; fuera de ella, los
       * del plan. `null` es sin límite y la pantalla lo pinta como tal: antes
       * fuera de la prueba llegaba cero y no se distinguía de «no cabe
       * ninguno».
       */
      limits: enPrueba
        ? {
            loans: numero(access.trialLoanUsage?.limit),
            clients: numero(trialClientLimit),
            branches: numero(trialBranchLimit),
            users: numero(trialUserLimit),
            loanProducts: numero(planLoanProductLimit)
          }
        : {
            loans: numero(planLoanLimit),
            clients: numero(planClientLimit),
            branches: numero(planBranchLimit),
            users: numero(planUserLimit),
            loanProducts: numero(planLoanProductLimit)
          },
      usage: {
        loans: Number(access.trialLoanUsage?.used ?? 0),
        clients: Number(uso.clients ?? 0),
        branches: Number(uso.branches ?? 0),
        users: Number(uso.users ?? 0),
        loanProducts: Number(uso.loanProducts ?? 0)
      }
    }
  } as SubscriptionAccess;
  if (row.billingAuthority !== 'ALGOBACK') return withEffectiveEntitlements(localAccess,
    simulation ? 'DEVELOPMENT_SIMULATION' : 'LOCAL_LEGACY');

  const entitlement = await currentEntitlement(client, tenantId);
  if (!entitlement && await isAlgoBackRegistrationTrial(client, tenantId, row.status)) {
    return withEffectiveEntitlements({ ...localAccess, billingConfirmation: 'PENDING' }, 'REGISTRATION_TRIAL');
  }
  if (!entitlement) {
    throw new AlgoBackEntitlementError(
      'ALGOBACK_ENTITLEMENT_UNAVAILABLE',
      'La información confirmada de la suscripción no está disponible temporalmente.'
    );
  }
  // A confirmed billing projection may be newer than the entitlement snapshot
  // when a later catalog/state read fails. It can withdraw authorization; it
  // cannot grant different plan rights before that snapshot is confirmed.
  const projection=(await client.query<{state:string|null;plan:string|null;cycle:string|null}>(
    `SELECT external_status AS state,requested_plan AS plan,requested_cycle AS cycle
     FROM algoback_subscription_links WHERE tenant_id=$1`,[tenantId])).rows[0];
  const effectiveState=projection?.state??entitlement.externalStatus;
  const projectionMatches=(!projection?.state||projection.state===entitlement.externalStatus)
    &&(!projection?.plan||projection.plan===entitlement.externalPlanCode)
    &&(!projection?.cycle||projection.cycle===entitlement.billingCycle);
  // Provider #2/#4 may say activa before any initial charge. Preserve that
  // factual snapshot, but never turn it into paid authorization. This guard
  // also covers automatic refresh, cached snapshots and direct API requests.
  if (await requiresInitialPayment(client,tenantId) && !await initialPaymentConfirmed(client,tenantId)) {
    return {...localAccess,planCode:entitlement.localPlanCode,planName:entitlement.planName,
      priceMonthly:entitlement.priceMonthly,priceYearly:entitlement.priceYearly,currency:entitlement.currency,
      status:effectiveState==='cancelada'?'CANCELLED':effectiveState==='expirada'?'EXPIRED':'SUSPENDED',canWrite:false,
      readOnlyReason:'ENTITLEMENT_UNAVAILABLE',billingConfirmation:'PENDING',
      entitlements:unavailableEntitlements()};
  }
  const included = entitlement.enabledModules;
  const blocked = OPTIONAL_MODULE_KEYS.filter((module) => !included.includes(module));
  const externalModuleUpgrades: Record<string, {code:string;name:string}> = {};
  if (options.includeRecommendations !== false) for (const module of blocked) {
    const plan = await recommendedExternalPlan(client, { module });
    if (plan) externalModuleUpgrades[module] = plan;
  }
  const externalStates:Record<string,SubscriptionStatus>={
    activa: 'ACTIVE', suspendida: 'SUSPENDED', cancelada: 'CANCELLED',
    cancelada_pendiente: 'ACTIVE', expirada: 'EXPIRED', vencida: 'PAST_DUE'
  };
  const externalStatus=externalStates[effectiveState]??'SUSPENDED';
  const writes = projectionMatches&&entitlementAllowsWrites(entitlement);
  const daysRemaining = entitlement.nextBillingOn
    ? Math.max(0, Math.ceil((new Date(`${entitlement.nextBillingOn}T00:00:00Z`).getTime()
      - Date.now()) / 86_400_000))
    : 0;
  return withEffectiveEntitlements({
    ...localAccess,
    status: externalStatus,
    planCode: entitlement.localPlanCode,
    planName: entitlement.planName,
    priceMonthly: entitlement.priceMonthly,
    priceYearly: entitlement.priceYearly,
    currency: entitlement.currency,
    maxUsers: entitlement.maxUsers,
    maxActiveLoans: entitlement.maxActiveLoans,
    maxClients: entitlement.maxClients,
    maxBranches: entitlement.maxBranches,
    maxLoanProducts: entitlement.maxLoanProducts,
    includedModules: entitlement.enabledModules,
    features: entitlement.includedFeatures,
    canWrite: writes,
    readOnlyReason: writes ? null : entitlementFreshness(entitlement.confirmedAt) === 'EXPIRED'
      ? 'ENTITLEMENT_UNAVAILABLE' : 'SUBSCRIPTION_INACTIVE',
    daysRemaining,
    minimumPaidPlan: {
      code: entitlement.localPlanCode,
      name: entitlement.planName,
      priceMonthly: entitlement.priceMonthly
    },
    moduleUpgrades: externalModuleUpgrades,
    billingConfirmation: 'CONFIRMED',
    planRestrictions: {
      active: true,
      blockedModules: blocked,
      scope: 'PLAN',
      limits: {
        loans: entitlement.maxActiveLoans,
        clients: entitlement.maxClients,
        branches: entitlement.maxBranches,
        users: entitlement.maxUsers,
        loanProducts: entitlement.maxLoanProducts
      },
      usage: localAccess.planRestrictions.usage
    }
  }, 'ALGOBACK_SUBSCRIPTION', entitlement.confirmedAt);
}


/** Additive contract: legacy fields remain projections of the same resolved decision. */
function withEffectiveEntitlements(access: SubscriptionAccess, source: EntitlementSource, confirmedAt?: string): SubscriptionAccess {
  const limits = access.planRestrictions.limits;
  const entitlements = resolveEffectiveEntitlements({
    source, planCode: access.planCode, status: access.status,
    includedModules: access.includedModules,
    limits: { users: limits.users, clients: limits.clients, activeLoans: limits.loans,
      branches: limits.branches, loanProducts: limits.loanProducts },
    scope: access.planRestrictions.scope, canWrite: access.canWrite, readOnlyReason: access.readOnlyReason,
    ...(confirmedAt ? { confirmedAt, freshness: entitlementFreshness(confirmedAt) } : {})
  });
  return { ...access, entitlements, canWrite: entitlements.canWrite, readOnlyReason: entitlements.readOnlyReason };
}
