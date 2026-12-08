import { getEffectiveEntitlements } from '../subscriptions/effective-entitlements.service.js';
import { hostname } from 'node:os';
import type { PoolClient } from 'pg';
import { accountsRepository as repository } from './accounts.repository.js';
import { runWithBranchContext } from '../../core/database/branch-request-context.js';
import { isDatabaseUnavailable } from '../../core/database/connection.js';
import { ensureInterestExecutor, ensureInterestExecutorMembership, INTEREST_EXECUTOR_ID } from '../../shared/system-actors.js';
import { annotateWorkerContext, isShutdownNoise, workersAreStopping, reportWorkerIssue, workerErrorCode } from '../../shared/worker-lifecycle.js';
import { legalClassAuthorized, interestClassAuthorized, resolveCommercialAccess } from './account-gates.js';
import { autoDebitSchemaNotice, classifyAutoDebitSchema, type AutoDebitSchemaNotice, type AutoDebitSchemaState }
  from './account-autodebit.rules.js';
import {
  accrualCursor, accrueSegment, creditable, creditAmount, creditPeriod, interestAccount, interestRoles, InterestBlocked,
  InterestChanged, localToday, lockAccountingDate, postingCursor, postingPeriodEnd, reserveVoucher, type InterestAccount
} from './account-interest.service.js';
import { addDays, INTEREST_REQUIRED_SCHEMA_VERSION, monthEnd, moneyMinor, minorText, type InterestBlockReason }
  from './account-interest.rules.js';

/**
 * Devengo y acreditación automáticos de intereses de ahorro (173), en segundo plano.
 *
 * Lo corre el worker del proceso API, sin navegador ni sesión, con el ejecutor
 * técnico de 173 (sin credencial, membresía inactiva, rol sin permisos).
 *
 * 0. Antes de cualquier escritura —incluida la identidad del ejecutor— confirma
 *    en `schema_migrations` que 173 está aplicada y que su estructura existe. Con
 *    un schema anterior o ambiguo la pasada termina sin escribir. Se revalida en
 *    cada pasada.
 * 1. Por empresa con condiciones remuneradas aprobadas: registra la pasada
 *    (`customer_account_interest_runs`) y busca cuentas con un mes cerrado sin
 *    devengar o un período de acreditación vencido.
 * 2. Cada paso de cada cuenta (un tramo mensual de devengo o un período de
 *    acreditación) va en su propia transacción: período contable compartido →
 *    cuenta `FOR UPDATE SKIP LOCKED` → se recalcula el paso con la cuenta
 *    bloqueada. La base exige tramos contiguos y únicos: dos instancias, un
 *    reinicio o una pasada repetida nunca devengan ni acreditan dos veces.
 * 3. Lo que no se puede hacer (licencia, autorización regulatoria, cuentas
 *    contables, período cerrado, cuenta que no admite créditos, cuenta ocupada)
 *    queda en el registro de la pasada; nada se omite en silencio y se retoma
 *    desde el cursor cuando el bloqueo desaparece, sin perder días.
 */

const WORKER_NAME = `account-interest@${hostname()}`.slice(0, 80);
const BRANCH_CONTEXT = { mode: 'ALL' as const, branchId: null, canViewAll: true, allowedBranchIds: [], branches: [] };
const MAX_STEPS_PER_ACCOUNT = 40;
const MAX_DETAILS = 200;

class AccountBusy extends Error {}

function inTenant<T>(tenantId: string, work: (client: PoolClient) => Promise<T>) {
  return runWithBranchContext(BRANCH_CONTEXT, () => repository.withTenant(tenantId, work));
}

export interface InterestRunOptions { tenantId?: string; batchSize?: number; maxAccounts?: number }
export interface InterestRunSummary {
  tenants: number; accounts: number; accruals: number; postings: number; blocked: number;
  /** Presente cuando la pasada se detuvo sin escribir porque el schema no está confirmado. */
  skipped?: Exclude<AutoDebitSchemaState, 'READY'>;
}

/** Ledger oficial (con cobertura de baseline) y estructura de 173. Solo lectura. */
export async function interestSchemaState(): Promise<AutoDebitSchemaState> {
  try {
    const observed = (await repository.query<{ ledger_covers: boolean; structure_present: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM schema_migrations applied
                       WHERE applied.version = $1
                          OR (applied.name ~ '^baseline_v[0-9]{3,}$' AND applied.version >= $1)) AS ledger_covers,
              to_regclass('public.account_product_interest_terms') IS NOT NULL
              AND to_regclass('public.customer_account_interest_accruals') IS NOT NULL
              AND to_regclass('public.customer_account_interest_postings') IS NOT NULL
              AND to_regclass('public.customer_account_interest_runs') IS NOT NULL
              AND to_regprocedure('public.account_interest_executor_173()') IS NOT NULL
              AND to_regprocedure('public.customer_account_interest_gross_173(uuid,uuid,date,date)') IS NOT NULL
              AS structure_present`,
      [INTEREST_REQUIRED_SCHEMA_VERSION])).rows[0];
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
  if (log === 'info') console.info('Intereses de ahorro: el schema requerido ya está aplicado; el worker reanuda.',
    { requiredSchemaVersion: INTEREST_REQUIRED_SCHEMA_VERSION });
  if (log === 'warn') console.warn(state === 'INCOMPATIBLE'
    ? 'Intereses de ahorro en pausa: la base no tiene aplicado el schema requerido; no se escribe nada.'
    : 'Intereses de ahorro en pausa: no se pudo confirmar el schema aplicado; no se escribe nada.',
  { requiredSchemaVersion: INTEREST_REQUIRED_SCHEMA_VERSION, state });
}

export async function runInterest(options: InterestRunOptions = {}): Promise<InterestRunSummary> {
  const schema = await interestSchemaState();
  reportSchemaState(schema);
  const summary: InterestRunSummary = { tenants: 0, accounts: 0, accruals: 0, postings: 0, blocked: 0 };
  if (schema !== 'READY') return { ...summary, skipped: schema };
  await ensureInterestExecutor(repository);
  const tenants = options.tenantId ? [{ id: options.tenantId }]
    : (await repository.query<{ id: string }>('SELECT id FROM organizations WHERE is_active=true ORDER BY id')).rows;
  for (const tenant of tenants) {
    if (workersAreStopping()) break;
    annotateWorkerContext({ tenantId: tenant.id, operation: 'savings-interest' });
    try {
      const result = await runTenant(tenant.id, options.batchSize ?? 100, options.maxAccounts ?? 5000);
      if (!result) continue;
      summary.tenants += 1;
      summary.accounts += result.accounts; summary.accruals += result.accruals;
      summary.postings += result.postings; summary.blocked += result.blocked;
    } catch (error) {
      // Una empresa con un problema no detiene a las demás; la base caída sí detiene la pasada.
      if (isShutdownNoise(error)) break;
      if (isDatabaseUnavailable(error) || options.tenantId) throw error;
      reportWorkerIssue(error);
      console.error('No se pudieron procesar los intereses de ahorro de una empresa.', {
        tenantId: tenant.id, code: workerErrorCode(error) });
    }
  }
  return summary;
}

interface RunCounters { accounts: number; accruals: number; postings: number; credited: bigint; blocked: number;
  details: Array<Record<string, string>> }

async function runTenant(tenantId: string, batchSize: number, maxAccounts: number) {
  const opening = await inTenant(tenantId, async client => {
    const remunerated = await client.query(`SELECT 1 FROM account_product_interest_terms WHERE tenant_id=$1
        AND status='APPROVED' AND remunerated LIMIT 1`, [tenantId]);
    if (!remunerated.rowCount) return null;
    await ensureInterestExecutorMembership(client, tenantId);
    const today = await localToday(client, tenantId);
    const run = await client.query<{ id: string }>(`INSERT INTO customer_account_interest_runs(tenant_id,worker,local_date)
      VALUES($1,$2,$3::date) RETURNING id`, [tenantId, WORKER_NAME, today]);
    return { runId: run.rows[0]!.id, today };
  });
  if (!opening) return null;
  const counters: RunCounters = { accounts: 0, accruals: 0, postings: 0, credited: 0n, blocked: 0, details: [] };
  let failure: string | null = null;
  try {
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
  } catch (error) {
    if (isShutdownNoise(error) || isDatabaseUnavailable(error)) throw error;
    reportWorkerIssue(error);
    failure = String((error as { code?: string }).code ?? 'UNKNOWN').slice(0, 80);
  } finally {
    await inTenant(tenantId, client => client.query(`UPDATE customer_account_interest_runs SET status=$3, accounts=$4,
        accruals=$5, postings=$6, credited_amount=$7::numeric, blocked=$8, details=$9::jsonb, error_code=$10
      WHERE tenant_id=$1 AND id=$2`, [tenantId, opening.runId, failure ? 'FAILED' : 'COMPLETED', counters.accounts,
      counters.accruals, counters.postings, minorText(counters.credited), counters.blocked,
      JSON.stringify(counters.details.slice(0, MAX_DETAILS)), failure])).catch(error => {
      if (isShutdownNoise(error) || isDatabaseUnavailable(error)) throw error;
      reportWorkerIssue(error);
      console.error('No se pudo cerrar el registro de la pasada de intereses.', { tenantId, code: workerErrorCode(error) });
    });
  }
  return counters;
}

/** Cuentas con un mes cerrado sin devengar o un período de acreditación ya vencido. */
async function candidates(client: PoolClient, tenantId: string, after: string, limit: number) {
  return (await client.query<{ id: string }>(`WITH clock AS (SELECT account_interest_today_173($1) AS today)
    SELECT a.id FROM customer_accounts a CROSS JOIN clock
     WHERE a.tenant_id=$1 AND a.id > $2::uuid AND a.status <> 'CLOSED' AND a.activated_at IS NOT NULL
       AND EXISTS (SELECT 1 FROM account_product_interest_terms t WHERE t.tenant_id=a.tenant_id AND t.product_id=a.product_id
                    AND t.status='APPROVED' AND t.remunerated AND t.effective_from < clock.today)
       AND (customer_account_interest_accrual_cursor_173(a.tenant_id, a.id) < date_trunc('month', clock.today)::date
         OR EXISTS (SELECT 1 FROM customer_account_interest_accruals x WHERE x.tenant_id=a.tenant_id AND x.account_id=a.id
                     AND x.status='ACCRUED'
                     AND customer_account_interest_period_end_173(a.tenant_id, a.product_id,
                           coalesce((SELECT max(p.period_end) + 1 FROM customer_account_interest_postings p
                                      WHERE p.tenant_id=a.tenant_id AND p.account_id=a.id),
                                    (SELECT min(y.period_start) FROM customer_account_interest_accruals y
                                      WHERE y.tenant_id=a.tenant_id AND y.account_id=a.id))) < clock.today))
     ORDER BY a.id LIMIT $3`, [tenantId, after, limit])).rows.map(row => row.id);
}

type Step = { kind: 'ACCRUE' | 'CREDIT'; start: string; end: string };
interface Plan { step: Step | null; creditBlocked: InterestBlockReason | null }

/**
 * Próximo paso de una cuenta: acreditar el período vencido si sus devengos lo
 * cubren y la cuenta admite créditos; si no, devengar el mes cerrado siguiente.
 * Una cuenta que no admite créditos sigue devengando; su acreditación espera.
 */
async function nextStep(client: PoolClient, tenantId: string, account: InterestAccount, today: string): Promise<Plan> {
  const yesterday = addDays(today, -1);
  const cursor = await accrualCursor(client, tenantId, account.id);
  const postingStart = await postingCursor(client, tenantId, account.id);
  let creditBlocked: InterestBlockReason | null = null;
  if (postingStart) {
    const end = await postingPeriodEnd(client, tenantId, account.product_id, postingStart);
    if (end <= yesterday && cursor && cursor > end) {
      if (!await interestClassAuthorized(client,tenantId,account.regulatory_class)) creditBlocked='FISCAL_TREATMENT_UNSUPPORTED';
      else if (creditable(account)) return { step: { kind: 'CREDIT', start: postingStart, end }, creditBlocked };
      else creditBlocked = 'ACCOUNT_NOT_CREDITABLE';
    }
  }
  if (cursor && monthEnd(cursor) <= yesterday) return { step: { kind: 'ACCRUE', start: cursor, end: monthEnd(cursor) }, creditBlocked };
  return { step: null, creditBlocked };
}

const sameStep = (a: Step | null, b: Step | null) => a?.kind === b?.kind && a?.start === b?.start && a?.end === b?.end;

function block(counters: RunCounters, accountId: string, step: Step | null, reason: string, code?: string) {
  counters.blocked += 1;
  if (counters.details.length < MAX_DETAILS) {
    counters.details.push({ accountId, reason, ...(step ? { step: step.kind, periodStart: step.start, periodEnd: step.end } : {}),
      ...(code ? { code } : {}) });
  }
}

/** Código acotado de un error: los de las guardas de la base viajan en el mensaje. */
function errorCode(error: unknown) {
  const candidate = error as { code?: string; message?: string };
  const code = candidate.code === 'P0001' || !candidate.code ? candidate.message : candidate.code;
  return String(code ?? 'UNKNOWN').replace(/[^A-Z0-9_]/gi, '_').slice(0, 80);
}

async function processAccount(tenantId: string, accountId: string, counters: RunCounters) {
  let creditBlockReported = false;
  for (let index = 0; index < MAX_STEPS_PER_ACCOUNT; index += 1) {
    if (workersAreStopping()) return;
    let step: Step | null = null;
    try {
      const outcome = await inTenant(tenantId, async client => {
        const today = await localToday(client, tenantId);
        const peek = await interestAccount(client, tenantId, accountId);
        if (!peek) return { kind: 'DONE' as const, creditBlocked: null };
        const plan = await nextStep(client, tenantId, peek, today);
        step = plan.step;
        if (!step) return { kind: 'DONE' as const, creditBlocked: plan.creditBlocked };
        if (!(await getEffectiveEntitlements(client, tenantId)).canWrite || !(await resolveCommercialAccess(client, tenantId, 'RETURN')).available) {
          return { kind: 'BLOCKED' as const, reason: 'COMMERCIAL_UNAVAILABLE' as const };
        }
        if (!(await legalClassAuthorized(client, tenantId, peek.regulatory_class))) {
          return { kind: 'BLOCKED' as const, reason: 'AUTHORIZATION_REQUIRED' as const };
        }
        const roles = await interestRoles(client, tenantId, peek.branch_id, peek.currency);
        if (!roles) return { kind: 'BLOCKED' as const, reason: 'ACCOUNTING_NOT_CONFIGURED' as const };
        await lockAccountingDate(client, tenantId, step.kind === 'ACCRUE' ? step.end : today);
        // Orden de los demás movimientos de la cuenta: período → MOV → cuenta (ver `reserveVoucher`).
        const expected = step.kind === 'CREDIT' ? await creditAmount(client, tenantId, accountId, step.start, step.end) : null;
        const voucherNumber = expected === null ? null : await reserveVoucher(client, tenantId, expected, today);
        const account = await interestAccount(client, tenantId, accountId, 'SKIP_LOCKED');
        // Ocupada: se deshace todo (también el MOV reservado) y se retoma en la siguiente pasada.
        if (!account) throw new AccountBusy();
        // Con la cuenta bloqueada el paso puede haber cambiado (otra instancia lo hizo): se vuelve a planificar.
        const locked = await nextStep(client, tenantId, account, today);
        if (!sameStep(step, locked.step)) throw new InterestChanged();
        if (step.kind === 'ACCRUE') {
          await accrueSegment(client, { tenantId, account, start: step.start, end: step.end, kind: 'REGULAR',
            actorId: INTEREST_EXECUTOR_ID, roles });
          return { kind: 'ACCRUED' as const, creditBlocked: locked.creditBlocked };
        }
        const posting = await creditPeriod(client, { tenantId, account, start: step.start, end: step.end, kind: 'REGULAR',
          actorId: INTEREST_EXECUTOR_ID, today, roles, voucherNumber });
        return { kind: 'CREDITED' as const, amount: posting.amount };
      });
      if (outcome.kind === 'BLOCKED') { block(counters, accountId, step, outcome.reason); return; }
      if ((outcome.kind === 'DONE' || outcome.kind === 'ACCRUED') && outcome.creditBlocked && !creditBlockReported) {
        creditBlockReported = true;
        block(counters, accountId, null, outcome.creditBlocked);
      }
      if (outcome.kind === 'DONE') return;
      if (outcome.kind === 'ACCRUED') { counters.accruals += 1; continue; }
      counters.postings += 1;
      counters.credited += moneyMinor(outcome.amount);
    } catch (error) {
      if (isShutdownNoise(error) || isDatabaseUnavailable(error)) throw error;
      if (error instanceof InterestChanged) continue;
      if (error instanceof AccountBusy) { block(counters, accountId, step, 'ACCOUNT_BUSY'); return; }
      if (error instanceof InterestBlocked) { block(counters, accountId, step, error.reason); return; }
      reportWorkerIssue(error);
      block(counters, accountId, step, 'ERROR', errorCode(error));
      return;
    }
  }
}
