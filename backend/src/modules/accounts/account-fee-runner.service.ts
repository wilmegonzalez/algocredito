import { getEffectiveEntitlements } from '../subscriptions/effective-entitlements.service.js';
import type { PoolClient } from 'pg';
import { accountsRepository as repository } from './accounts.repository.js';
import { runWithBranchContext } from '../../core/database/branch-request-context.js';
import { isDatabaseUnavailable } from '../../core/database/connection.js';
import { ensureFeeExecutor, ensureFeeExecutorMembership } from '../../shared/system-actors.js';
import { annotateWorkerContext, isShutdownNoise, workersAreStopping, reportWorkerIssue, workerErrorCode } from '../../shared/worker-lifecycle.js';
import { allocateCommercialNumber } from '../numbering/numbering.engine.js';
import * as accountingRepository from '../accounting/accounting.repository.js';
import { resolveCommercialAccess } from './account-gates.js';
import { autoDebitSchemaNotice, classifyAutoDebitSchema, type AutoDebitSchemaNotice, type AutoDebitSchemaState }
  from './account-autodebit.rules.js';
import { balanceSnapshot } from './account-ledger.service.js';
import { localToday } from './account-interest.service.js';
import { chargeMonth, FeeChanged, feeAccount, feeRoles } from './account-fee.service.js';
import { cents, FEE_REQUIRED_SCHEMA_VERSION, monthEndOf, monthStart, nextMonth } from './account-fee.rules.js';

/**
 * Cobro automático de la comisión de mantenimiento mensual (188), en segundo plano, con el
 * ejecutor técnico de 188 (sin credencial, membresía inactiva, rol sin permisos).
 *
 * 0. Antes de escribir nada —incluida la identidad del ejecutor— confirma que 188 está aplicada.
 * 1. Por empresa con una tarifa aprobada mayor que cero: cada cuenta abierta con meses cerrados
 *    sin registrar, desde el mes siguiente a su activación (o el de activación si fue el día 1)
 *    y desde la primera vigencia de la tarifa.
 * 2. Cada mes de cada cuenta va en su propia transacción: período contable de hoy → MOV (solo si
 *    se prevé cobrar) → cuenta `FOR UPDATE SKIP LOCKED` → se recalcula con la cuenta bloqueada.
 *    La base exige un registro por cuenta y mes: una pasada repetida o dos instancias nunca
 *    cobran dos veces.
 * 3. Sin licencia, sin cuentas contables o con el período cerrado no se escribe y se retoma en la
 *    siguiente pasada; los meses no se pierden.
 */

const BRANCH_CONTEXT = { mode: 'ALL' as const, branchId: null, canViewAll: true, allowedBranchIds: [], branches: [] };
const MAX_MONTHS_PER_ACCOUNT = 24;

function inTenant<T>(tenantId: string, work: (client: PoolClient) => Promise<T>) {
  return runWithBranchContext(BRANCH_CONTEXT, () => repository.withTenant(tenantId, work));
}

export interface FeeRunOptions { tenantId?: string; batchSize?: number; maxAccounts?: number }
export interface FeeRunSummary {
  tenants: number; accounts: number; charged: number; waived: number; notCharged: number; blocked: number;
  skipped?: Exclude<AutoDebitSchemaState, 'READY'>;
}

export async function feeSchemaState(): Promise<AutoDebitSchemaState> {
  try {
    const observed = (await repository.query<{ ledger_covers: boolean; structure_present: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM schema_migrations applied
                       WHERE applied.version = $1
                          OR (applied.name ~ '^baseline_v[0-9]{3,}$' AND applied.version >= $1)) AS ledger_covers,
              to_regclass('public.account_product_fee_terms') IS NOT NULL
              AND to_regclass('public.customer_account_fee_charges') IS NOT NULL
              AND to_regprocedure('public.account_fee_executor_188()') IS NOT NULL AS structure_present`,
      [FEE_REQUIRED_SCHEMA_VERSION])).rows[0];
    return classifyAutoDebitSchema(observed ? { ledgerCovers: observed.ledger_covers, structurePresent: observed.structure_present } : null);
  } catch (error) {
    if (isShutdownNoise(error) || isDatabaseUnavailable(error)) throw error;
    return 'UNVERIFIED';
  }
}

let schemaNotice: AutoDebitSchemaNotice | null = null;
function reportSchemaState(state: AutoDebitSchemaState) {
  const { log, next } = autoDebitSchemaNotice(schemaNotice, state, Date.now());
  schemaNotice = next;
  if (log === 'info') console.info('Comisiones de cuentas: el schema requerido ya está aplicado; el worker reanuda.',
    { requiredSchemaVersion: FEE_REQUIRED_SCHEMA_VERSION });
  if (log === 'warn') console.warn('Comisiones de cuentas en pausa: no se confirmó el schema requerido; no se escribe nada.',
    { requiredSchemaVersion: FEE_REQUIRED_SCHEMA_VERSION, state });
}

export async function runFees(options: FeeRunOptions = {}): Promise<FeeRunSummary> {
  const schema = await feeSchemaState();
  reportSchemaState(schema);
  const summary: FeeRunSummary = { tenants: 0, accounts: 0, charged: 0, waived: 0, notCharged: 0, blocked: 0 };
  if (schema !== 'READY') return { ...summary, skipped: schema };
  await ensureFeeExecutor(repository);
  const tenants = options.tenantId ? [{ id: options.tenantId }]
    : (await repository.query<{ id: string }>('SELECT id FROM organizations WHERE is_active=true ORDER BY id')).rows;
  for (const tenant of tenants) {
    if (workersAreStopping()) break;
    annotateWorkerContext({ tenantId: tenant.id, operation: 'account-fees' });
    try {
      const result = await runTenant(tenant.id, options.batchSize ?? 100, options.maxAccounts ?? 5000);
      if (!result) continue;
      summary.tenants += 1;
      for (const key of ['accounts', 'charged', 'waived', 'notCharged', 'blocked'] as const) summary[key] += result[key];
    } catch (error) {
      if (isShutdownNoise(error)) break;
      if (isDatabaseUnavailable(error) || options.tenantId) throw error;
      reportWorkerIssue(error);
      console.error('No se pudieron procesar las comisiones de una empresa.', { tenantId: tenant.id, code: workerErrorCode(error) });
    }
  }
  return summary;
}

type Counters = Omit<FeeRunSummary, 'tenants' | 'skipped'>;

async function runTenant(tenantId: string, batchSize: number, maxAccounts: number): Promise<Counters | null> {
  const ready = await inTenant(tenantId, async client => {
    const terms = await client.query(`SELECT 1 FROM account_product_fee_terms WHERE tenant_id=$1 AND status='APPROVED'
      AND monthly_fee > 0 LIMIT 1`, [tenantId]);
    if (!terms.rowCount) return false;
    if (!(await getEffectiveEntitlements(client, tenantId)).canWrite || !(await resolveCommercialAccess(client, tenantId, 'RETURN')).available) return false;
    await ensureFeeExecutorMembership(client, tenantId);
    return true;
  });
  if (!ready) return null;
  const counters: Counters = { accounts: 0, charged: 0, waived: 0, notCharged: 0, blocked: 0 };
  let after = '00000000-0000-0000-0000-000000000000';
  while (counters.accounts < maxAccounts && !workersAreStopping()) {
    const page = await inTenant(tenantId, client => candidates(client, tenantId, after, batchSize));
    if (!page.length) break;
    for (const accountId of page) {
      if (workersAreStopping()) break;
      counters.accounts += 1;
      await processAccount(tenantId, accountId, counters);
    }
    after = page[page.length - 1]!;
    if (page.length < batchSize) break;
  }
  return counters;
}

/** Cuentas abiertas de productos con tarifa aprobada mayor que cero y vigente en un mes ya cerrado. */
async function candidates(client: PoolClient, tenantId: string, after: string, limit: number) {
  return (await client.query<{ id: string }>(`WITH clock AS (SELECT date_trunc('month', account_interest_today_173($1))::date AS month)
    SELECT a.id FROM customer_accounts a CROSS JOIN clock
     WHERE a.tenant_id=$1 AND a.id > $2::uuid AND a.status IN ('ACTIVE','SUSPENDED') AND a.activated_at IS NOT NULL
       AND EXISTS (SELECT 1 FROM account_product_fee_terms t WHERE t.tenant_id=a.tenant_id AND t.product_id=a.product_id
                    AND t.status='APPROVED' AND t.monthly_fee > 0 AND t.effective_from < clock.month)
     ORDER BY a.id LIMIT $3`, [tenantId, after, limit])).rows.map(row => row.id);
}

/** Meses cerrados de la cuenta todavía sin registro, en orden, con su tarifa vigente mayor que cero. */
async function pendingMonths(client: PoolClient, tenantId: string, accountId: string, today: string) {
  const info = (await client.query<{ product_id: string; activated_on: string; first_terms: string | null }>(
    `SELECT a.product_id, (a.activated_at AT TIME ZONE o.timezone)::date::text AS activated_on,
       (SELECT min(t.effective_from)::text FROM account_product_fee_terms t WHERE t.tenant_id=a.tenant_id AND t.product_id=a.product_id
         AND t.status='APPROVED' AND t.monthly_fee > 0) AS first_terms
     FROM customer_accounts a JOIN organizations o ON o.id=a.tenant_id WHERE a.tenant_id=$1 AND a.id=$2`, [tenantId, accountId])).rows[0];
  if (!info?.first_terms) return [];
  // El primer mes que se cobra es el primero completo: el de activación solo si fue el día 1.
  const activation = info.activated_on.endsWith('-01') ? info.activated_on : nextMonth(monthStart(info.activated_on));
  const done = new Set((await client.query<{ p: string }>(
    'SELECT period_start::text AS p FROM customer_account_fee_charges WHERE tenant_id=$1 AND account_id=$2', [tenantId, accountId]))
    .rows.map(row => row.p));
  const currentMonth = monthStart(today);
  const months: Array<{ start: string; terms: { id: string; monthly_fee: string; waiver_balance: string | null } }> = [];
  for (let month = activation > info.first_terms ? activation : info.first_terms;
    month < currentMonth && months.length < MAX_MONTHS_PER_ACCOUNT; month = nextMonth(month)) {
    if (done.has(month)) continue;
    const terms = (await client.query<{ id: string; monthly_fee: string; waiver_balance: string | null }>(
      `SELECT id, monthly_fee::text, waiver_balance::text FROM account_fee_terms_on_188($1,$2,$3::date)`,
      [tenantId, info.product_id, month])).rows[0];
    if (terms && cents(terms.monthly_fee) > 0n) months.push({ start: month, terms });
  }
  return months;
}

async function processAccount(tenantId: string, accountId: string, counters: Counters) {
  const plan = await inTenant(tenantId, async client => ({
    today: await localToday(client, tenantId),
    months: await pendingMonths(client, tenantId, accountId, await localToday(client, tenantId))
  }));
  for (const month of plan.months) {
    if (workersAreStopping()) return;
    try {
      const outcome = await inTenant(tenantId, async client => {
        const period = await accountingRepository.periodForDate(client, tenantId, plan.today);
        if (!period || !['OPEN', 'REOPENED'].includes(period.status)) return 'BLOCKED' as const;
        const peek = await feeAccount(client, tenantId, accountId);
        if (!peek) return 'BLOCKED' as const;
        const roles = await feeRoles(client, tenantId, peek.branch_id, peek.currency);
        if (!roles) return 'BLOCKED' as const;
        // Previsión sin bloquear: si se va a cobrar, el MOV se reserva antes de la cuenta.
        const closing = (await client.query<{ b: string }>('SELECT customer_account_ledger_balance_162($1,$2,$3::date)::numeric(20,2)::text AS b',
          [tenantId, accountId, monthEndOf(month.start)])).rows[0]!.b;
        const waived = month.terms.waiver_balance !== null && cents(closing) >= cents(month.terms.waiver_balance);
        const operable = peek.status === 'ACTIVE' && !['NO_DEBITS', 'TOTAL'].includes(peek.restriction);
        const available = operable && !waived
          ? cents((await balanceSnapshot(client, tenantId, accountId)).availableBalance ?? '0') >= cents(month.terms.monthly_fee) : false;
        const voucherNumber = available ? await allocateCommercialNumber(client, tenantId, 'ACCOUNT_VOUCHER', plan.today) : null;
        const account = await feeAccount(client, tenantId, accountId, true);
        if (!account) return 'BUSY' as const;
        return (await chargeMonth(client, { tenantId, account, periodStart: month.start, today: plan.today, terms: month.terms,
          roles, voucherNumber })).status;
      });
      if (outcome === 'BLOCKED' || outcome === 'BUSY') { counters.blocked += 1; return; }
      if (outcome === 'CHARGED') counters.charged += 1;
      else if (outcome === 'WAIVED') counters.waived += 1;
      else counters.notCharged += 1;
    } catch (error) {
      if (error instanceof FeeChanged) { counters.blocked += 1; return; }
      // Otro registro para el mismo mes (otra instancia): ya está hecho.
      if ((error as { code?: string }).code === '23505') return;
      if (isShutdownNoise(error) || isDatabaseUnavailable(error)) throw error;
      reportWorkerIssue(error);
      console.error('No se pudo registrar la comisión de una cuenta.', { tenantId, accountId, code: workerErrorCode(error) });
      counters.blocked += 1;
      return;
    }
  }
}
