import type { PoolClient } from 'pg';
import { devSimulation } from './dev-subscription.service.js';
import { config } from '../../core/config/environment.js';
import {
  evaluateResourceLimit,
  type LimitDecision,
  type LimitedResource
} from './plan-limits.service.js';
import {
  currentEntitlement,
  isAlgoBackRegistrationTrial,
  recommendedExternalPlan
} from './algoback/algoback-catalog.repository.js';
import {
  AlgoBackEntitlementError,
  entitlementAllowsWrites
} from './algoback/algoback-catalog.service.js';

/*
 * Cuántos hay ya y cuántos permite el plan, dentro de la transacción que va a
 * crear el siguiente.
 *
 * Son dos consultas, y el orden importa. Primero se toma el candado de la
 * suscripción; solo después se cuenta.
 *
 * Contar dentro de la misma sentencia que toma el candado no sirve: en READ
 * COMMITTED la sentencia trabaja con la instantánea del momento en que
 * empezó, y esperar el candado no la renueva. Las dos altas simultáneas
 * leerían «4 de 5», las dos decidirían que cabe, y la empresa acabaría con
 * seis. Al contar en una sentencia posterior, esa segunda sentencia toma una
 * instantánea nueva, ya con lo que la otra transacción confirmó.
 *
 * Está comprobado en `test/postgres-trial-limits.test.ts`, que es donde se
 * vio fallar la versión de una sola consulta.
 */
const COUNT_SQL: Record<LimitedResource, string> = {
  CLIENTS: `SELECT COUNT(*)::int AS usados FROM clients WHERE tenant_id = $1`,
  BRANCHES: `SELECT COUNT(*)::int AS usados FROM branches
              WHERE tenant_id = $1 AND archived_at IS NULL`,
  USERS: `SELECT COUNT(*)::int AS usados FROM memberships
           WHERE tenant_id = $1 AND is_active = true`,
  LOAN_PRODUCTS: `SELECT COUNT(*)::int AS usados FROM loan_products
                   WHERE tenant_id = $1 AND is_active = true`
};

const TRIAL_COLUMN: Record<LimitedResource, string | null> = {
  CLIENTS: 'trial_client_limit',
  BRANCHES: 'trial_branch_limit',
  USERS: 'trial_user_limit',
  // La prueba no acota los productos de préstamo por su cuenta: hereda el
  // cupo del plan sobre el que se apoya, que es el más barato.
  LOAN_PRODUCTS: null
};

const PLAN_COLUMN: Record<LimitedResource, string | null> = {
  CLIENTS: 'max_clients',
  BRANCHES: 'max_branches',
  USERS: 'max_users',
  LOAN_PRODUCTS: 'max_loan_products'
};

const ENTITLEMENT_LIMIT: Record<LimitedResource, keyof Pick<
  import('./algoback/algoback-catalog.types.js').EntitlementSnapshot,
  'maxClients' | 'maxBranches' | 'maxUsers' | 'maxLoanProducts'
>> = {
  CLIENTS: 'maxClients',
  BRANCHES: 'maxBranches',
  USERS: 'maxUsers',
  LOAN_PRODUCTS: 'maxLoanProducts'
};

const EXTERNAL_COLUMN: Record<LimitedResource,
  'max_clients'|'max_branches'|'max_users'|'max_loan_products'> = {
  CLIENTS: 'max_clients', BRANCHES: 'max_branches',
  USERS: 'max_users', LOAN_PRODUCTS: 'max_loan_products'
};

export interface ResourceAllowance extends LimitDecision {
  /** Plan más barato donde el recurso sí cabría, o `null` si no hay ninguno. */
  upgradeTo: { code: string; name: string } | null;
}

export async function evaluatePlanResource(
  client: PoolClient,
  tenantId: string,
  resource: LimitedResource
): Promise<ResourceAllowance> {
  // En una instalación propia no hay suscripción que limitar.
  if (!config.DEPLOYMENT.subscriptionsEnabled) {
    return { allowed: true, used: 0, limit: null, scope: 'PLAN', upgradeTo: null };
  }
  const trialColumn = TRIAL_COLUMN[resource];
  const planColumn = PLAN_COLUMN[resource];
  const suscripcion = await client.query<{
    status: string;
    billing_authority: 'LOCAL_LEGACY' | 'ALGOBACK';
    trial_limit: number | null;
    plan_limit: number | null;
  }>(
    `SELECT s.status, s.billing_authority,
            ${trialColumn ? `s.${trialColumn}` : 'NULL::int'} AS trial_limit,
            ${planColumn ? `p.${planColumn}` : 'NULL::int'} AS plan_limit
       FROM subscriptions s
       JOIN plans p ON p.id = s.plan_id
      WHERE s.tenant_id = $1
        FOR UPDATE OF s`,
    [tenantId]
  );
  const fila = suscripcion.rows[0];
  if (!fila) {
    return { allowed: true, used: 0, limit: null, scope: 'PLAN', upgradeTo: null };
  }
  const conteo = await client.query<{ usados: number }>(
    COUNT_SQL[resource],
    [tenantId]
  );
  const entitlement = fila.billing_authority === 'ALGOBACK'
    ? await currentEntitlement(client, tenantId)
    : null;
  // Prueba del registro sin nada contratado en AlgoBack: mandan los cupos de
  // la prueba local, igual que en la sesión (isAlgoBackRegistrationTrial).
  const pruebaDeRegistro = fila.billing_authority === 'ALGOBACK' && !entitlement
    && await isAlgoBackRegistrationTrial(client, tenantId, fila.status);
  if (fila.billing_authority === 'ALGOBACK' && !pruebaDeRegistro) {
    if (!entitlement || !entitlementAllowsWrites(entitlement)) {
      throw new AlgoBackEntitlementError(
        'ALGOBACK_ENTITLEMENT_UNAVAILABLE',
        'No hay un entitlement vigente confirmado para autorizar esta operación.'
      );
    }
    const used = Number(conteo.rows[0]?.usados ?? 0);
    const limit = entitlement[ENTITLEMENT_LIMIT[resource]];
    const decision: LimitDecision = {
      allowed: limit === null || used < limit,
      used,
      limit,
      scope: 'PLAN'
    };
    return {
      ...decision,
      upgradeTo: decision.allowed ? null : await recommendedExternalPlan(client, {
        limitColumn: EXTERNAL_COLUMN[resource], used
      })
    };
  }
  const simulation = devSimulation(tenantId);
  const key = ({CLIENTS:'clients',BRANCHES:'branches',USERS:'users',LOAN_PRODUCTS:'loanProducts'} as const)[resource];
  const decision = evaluateResourceLimit({
    subscriptionStatus: simulation?.status ?? fila.status,
    current: Math.max(Number(conteo.rows[0]?.usados ?? 0), simulation?.usage[key] ?? 0),
    trialLimit: fila.trial_limit === null ? null : Number(fila.trial_limit),
    planLimit: simulation ? simulation.limits[key] : fila.plan_limit === null ? null : Number(fila.plan_limit)
  });
  if (decision.allowed) return { ...decision, upgradeTo: null };
  return {
    ...decision,
    upgradeTo: await cheapestPlanWithRoom(client, planColumn, decision.used)
  };
}

/**
 * El plan más barato **contratable** en el que cabría uno más.
 *
 * Se compara contra lo que la empresa ya tiene, no contra su cupo actual: si
 * tiene 100 clientes, ofrecerle un plan de 100 sería ofrecerle el mismo muro.
 *
 * `is_listed` no es un adorno: sin él, el plan más barato sería siempre la
 * prueba gratuita, que cuesta cero, y el mensaje diría «sube al plan Prueba
 * gratuita» a alguien que acaba de agotarla.
 */
export async function cheapestPlanWithRoom(
  client: PoolClient,
  planColumn: string | null,
  used: number
): Promise<{ code: string; name: string } | null> {
  if (!planColumn) return null;
  const result = await client.query<{ code: string; name: string }>(
    `SELECT code, name FROM plans
      WHERE is_active = true AND is_listed = true
        AND (${planColumn} IS NULL OR ${planColumn} > $1)
      ORDER BY price_monthly, created_at
      LIMIT 1`,
    [used]
  );
  return result.rows[0] ?? null;
}

/** El plan más barato **contratable** que incluye un módulo. */
export async function cheapestPlanWithModule(
  client: PoolClient,
  moduleKey: string
): Promise<{ code: string; name: string } | null> {
  const result = await client.query<{ code: string; name: string }>(
    `SELECT code, name FROM plans
      WHERE is_active = true AND is_listed = true
        AND $1 = ANY(included_modules)
      ORDER BY price_monthly, created_at
      LIMIT 1`,
    [moduleKey]
  );
  return result.rows[0] ?? null;
}
