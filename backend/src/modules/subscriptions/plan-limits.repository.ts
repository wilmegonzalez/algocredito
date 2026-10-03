import type { PoolClient } from 'pg';
import { config } from '../../core/config/environment.js';
import { devSimulation } from './dev-subscription.service.js';
import type { LimitKey } from '../../shared/entitlements.contract.js';
import type { LimitDecision, LimitedResource } from './plan-limits.service.js';
import { recommendedExternalPlan } from './algoback/algoback-catalog.repository.js';
import { getEffectiveEntitlements } from './effective-entitlements.service.js';
import { assertWritableEntitlements, evaluateEntitlementLimit } from './effective-entitlements.policy.js';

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

const LIMIT_KEY: Record<LimitedResource, LimitKey> = {
  CLIENTS: 'clients', BRANCHES: 'branches', USERS: 'users', LOAN_PRODUCTS: 'loanProducts'
};
const PLAN_COLUMN: Record<LimitedResource, 'max_clients'|'max_branches'|'max_users'|'max_loan_products'> = {
  CLIENTS: 'max_clients', BRANCHES: 'max_branches', USERS: 'max_users', LOAN_PRODUCTS: 'max_loan_products'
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
  // Lock first, resolve and count in later statements with a fresh snapshot.
  await client.query('SELECT id FROM subscriptions WHERE tenant_id=$1 FOR UPDATE', [tenantId]);
  const entitlements = await getEffectiveEntitlements(client, tenantId);
  assertWritableEntitlements(entitlements);
  const counted = await client.query<{ usados: number }>(COUNT_SQL[resource], [tenantId]);
  const simulation = entitlements.source === 'DEVELOPMENT_SIMULATION'
    ? devSimulation(tenantId) : null;
  const usageKey = ({ CLIENTS: 'clients', BRANCHES: 'branches', USERS: 'users', LOAN_PRODUCTS: 'loanProducts' } as const)[resource];
  const used = Math.max(Number(counted.rows[0]?.usados ?? 0), simulation?.usage[usageKey] ?? 0);
  const decision = evaluateEntitlementLimit(entitlements, LIMIT_KEY[resource], used);
  return { ...decision, upgradeTo: decision.allowed ? null
    : entitlements.source === 'ALGOBACK_SUBSCRIPTION'
      ? await recommendedExternalPlan(client, { limitColumn: EXTERNAL_COLUMN[resource], used })
      : await cheapestPlanWithRoom(client, PLAN_COLUMN[resource], used) };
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
