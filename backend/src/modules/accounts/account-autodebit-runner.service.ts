import { includesCustomerAccounts } from '../../shared/entitlements.contract.js';
import { getEffectiveEntitlements } from '../subscriptions/effective-entitlements.service.js';
import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import type { PoolClient } from 'pg';
import { accountsRepository as repository } from './accounts.repository.js';
import { runWithBranchContext } from '../../core/database/branch-request-context.js';
import { isLiveLoanStatus } from '../../shared/loan-status.js';
import { audit } from '../../shared/utils.js';
import { minorToMoneyText, moneyToMinor } from '../../shared/money.js';
import { ensureAutoDebitExecutor, ensureAutoDebitExecutorMembership } from '../../shared/system-actors.js';
import { annotateWorkerContext, isShutdownNoise, workersAreStopping, reportWorkerIssue, workerErrorCode } from '../../shared/worker-lifecycle.js';
import { isDatabaseUnavailable } from '../../core/database/connection.js';
import { computePaymentDueContext } from '../payments/payment-due-context.service.js';
import { classAuthorized, resolveCommercialAccess } from './account-gates.js';
import { autoDebitAlertsSchemaState, runAutoDebitAlertScan } from './account-autodebit-alerts.service.js';
import {
  AUTODEBIT_EXECUTOR_ID, availableFor, executeMandateDebit, holderIdentified, liabilityConfigured, lockForPayment
} from './account-loan-payment.service.js';
import {
  addDays, AUTODEBIT_REQUIRED_SCHEMA_VERSION, autoDebitSchemaNotice, classifyAutoDebitSchema, insideWindow,
  nextExecutionStatus, outcomeForError, scheduledFor, type AttemptOutcome, type AutoDebitSchemaNotice,
  type AutoDebitSchemaState
} from './account-autodebit.rules.js';

/**
 * Ejecución de los débitos automáticos de cuotas (171), en segundo plano.
 *
 * No depende de navegador, sesión ni usuario conectado: lo corre el worker del
 * proceso API con un ejecutor técnico sin credencial ni membresía (nunca un
 * usuario humano). Para cada empresa con la función habilitada:
 *
 * 1. Planifica: por cada mandato ACTIVO, la obligación es la fecha de
 *    vencimiento de una cuota no pagada dentro de la vigencia del mandato, ya
 *    exigible en la fecha local de la empresa (zona de `organizations.timezone`)
 *    y no más antigua que el margen de recuperación. Una fila por mandato y
 *    obligación (UNIQUE): los reintentos nunca crean otra obligación.
 * 2. Dentro de la ventana local configurada, reclama ejecuciones vencidas una a
 *    una con `FOR UPDATE SKIP LOCKED` (dos instancias nunca toman la misma) y, en
 *    una sola transacción: bloquea mandato → préstamo → período → cuenta,
 *    revalida mandato, licencia, autorización, préstamo y cuenta, pide el importe
 *    exigible al motor de préstamos y, si hay fondos para el total, cobra con el
 *    motor de 2F (REC, MOV, contabilidad). Cobro completo o ninguno; sin sobregiro.
 * 3. Cada intento queda registrado con su resultado; los transitorios se
 *    reintentan hasta el máximo configurado, nunca sin límite.
 *
 * 4. Al terminar la pasada de cada empresa, en una transacción aparte, revisa las
 *    alertas operativas (172; ver `account-autodebit-alerts.service.ts`). Un fallo
 *    ahí se registra y no deshace ni detiene cobros.
 *
 * 0. Antes de cualquier escritura (incluida la identidad del ejecutor),
 *    confirma en el ledger de migraciones que 171 está aplicada y que su
 *    estructura existe. Se revalida en cada pasada, así que un backend que sigue
 *    corriendo mientras se actualiza la base empieza a cobrar solo después.
 *
 * `asOf` solo existe para pruebas con reloj controlado de la planificación, la
 * ventana y los reintentos; las fechas financieras siempre son las reales.
 */

const WORKER_NAME = `account-autodebit@${hostname()}`.slice(0, 80);
const BRANCH_CONTEXT = { mode: 'ALL' as const, branchId: null, canViewAll: true, allowedBranchIds: [], branches: [] };

/** Identidad técnica del ejecutor: sin contraseña utilizable, inactiva para el acceso y sin membresía. */
function inTenant<T>(tenantId: string, work: (client: PoolClient) => Promise<T>) {
  return runWithBranchContext(BRANCH_CONTEXT, () => repository.withTenant(tenantId, work));
}

interface TenantClock { enabled: boolean; localDate: string; localTime: string; settings: SettingsRow | null }
interface SettingsRow {
  enabled: boolean; window_start: string; window_end: string; retry_interval_minutes: number; max_attempts: number;
  weekend_policy: 'SAME_DAY' | 'NEXT_BUSINESS_DAY'; include_overdue: boolean; max_catch_up_days: number;
}

export interface AutoDebitRunOptions { asOf?: Date; tenantId?: string; batchSize?: number }
export interface AutoDebitRunSummary {
  tenants: number; planned: number; attempted: number; succeeded: number; failed: number;
  /** Presente cuando la pasada se detuvo sin escribir porque el schema no está confirmado. */
  skipped?: Exclude<AutoDebitSchemaState, 'READY'>;
}

/**
 * Lee el ledger oficial (`schema_migrations`, con la misma cobertura de baseline
 * que la verificación de arranque) y la estructura de 171. Solo lectura; un error
 * que no sea de disponibilidad de la base se trata como no verificado.
 */
export async function autoDebitSchemaState(): Promise<AutoDebitSchemaState> {
  try {
    const observed = (await repository.query<{ ledger_covers: boolean; structure_present: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM schema_migrations applied
                       WHERE applied.version = $1
                          OR (applied.name ~ '^baseline_v[0-9]{3,}$' AND applied.version >= $1)) AS ledger_covers,
              to_regclass('public.customer_account_autodebit_executions') IS NOT NULL
              AND to_regclass('public.customer_account_autodebit_mandates') IS NOT NULL
              AND to_regprocedure('public.account_autodebit_executor_171()') IS NOT NULL AS structure_present`,
      [AUTODEBIT_REQUIRED_SCHEMA_VERSION])).rows[0];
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
  if (log === 'info') console.info('Débitos automáticos: el schema requerido ya está aplicado; el worker reanuda.',
    { requiredSchemaVersion: AUTODEBIT_REQUIRED_SCHEMA_VERSION });
  if (log === 'warn') console.warn(state === 'INCOMPATIBLE'
    ? 'Débitos automáticos en pausa: la base no tiene aplicado el schema requerido; no se escribe nada.'
    : 'Débitos automáticos en pausa: no se pudo confirmar el schema aplicado; no se escribe nada.',
  { requiredSchemaVersion: AUTODEBIT_REQUIRED_SCHEMA_VERSION, state });
}

export async function runAutoDebits(options: AutoDebitRunOptions = {}): Promise<AutoDebitRunSummary> {
  const schema = await autoDebitSchemaState();
  reportSchemaState(schema);
  if (schema !== 'READY') return { tenants: 0, planned: 0, attempted: 0, succeeded: 0, failed: 0, skipped: schema };
  await ensureAutoDebitExecutor(repository);
  // Las alertas (172) se escriben solo con su schema confirmado; sin él, los cobros siguen.
  const alertsReady = (await autoDebitAlertsSchemaState()) === 'READY';
  const tenants = options.tenantId ? [{ id: options.tenantId }]
    : (await repository.query<{ id: string }>('SELECT id FROM organizations WHERE is_active=true ORDER BY id')).rows;
  const summary: AutoDebitRunSummary = { tenants: 0, planned: 0, attempted: 0, succeeded: 0, failed: 0 };
  for (const tenant of tenants) {
    if (workersAreStopping()) break;
    annotateWorkerContext({ tenantId: tenant.id, operation: 'autodebit' });
    let result: Awaited<ReturnType<typeof runTenant>> = null;
    try {
      result = await runTenant(tenant.id, options.asOf ?? null, options.batchSize ?? 50);
    } catch (error) {
      // Una empresa con un problema no detiene a las demás; la base caída sí detiene la pasada.
      if (isShutdownNoise(error)) break;
      if (isDatabaseUnavailable(error) || options.tenantId) throw error;
      reportWorkerIssue(error);
      console.error('No se pudieron procesar los débitos automáticos de una empresa.', {
        tenantId: tenant.id, code: workerErrorCode(error) });
      continue;
    }
    if (!result) continue;
    if (alertsReady) await runAutoDebitAlertScan(tenant.id, options.asOf ?? null);
    summary.tenants += 1;
    summary.planned += result.planned; summary.attempted += result.attempted;
    summary.succeeded += result.succeeded; summary.failed += result.failed;
  }
  return summary;
}

async function tenantClock(client: PoolClient, tenantId: string, asOf: Date | null): Promise<TenantClock> {
  const settings = (await client.query<SettingsRow>(`SELECT enabled, to_char(window_start,'HH24:MI') AS window_start,
      to_char(window_end,'HH24:MI') AS window_end, retry_interval_minutes, max_attempts, weekend_policy, include_overdue,
      max_catch_up_days FROM customer_account_autodebit_settings WHERE tenant_id=$1`, [tenantId])).rows[0] ?? null;
  const local = (await client.query<{ d: string; t: string }>(`SELECT (coalesce($2::timestamptz, CURRENT_TIMESTAMP) AT TIME ZONE timezone)::date::text AS d,
      to_char(coalesce($2::timestamptz, CURRENT_TIMESTAMP) AT TIME ZONE timezone, 'HH24:MI') AS t FROM organizations WHERE id=$1`,
  [tenantId, asOf?.toISOString() ?? null])).rows[0]!;
  return { enabled: settings?.enabled === true, localDate: local.d, localTime: local.t, settings };
}

async function runTenant(tenantId: string, asOf: Date | null, batchSize: number) {
  const planning = await inTenant(tenantId, async client => {
    await client.query('SELECT customer_account_autodebit_mandates_expire_171($1, 100)', [tenantId]);
    const clock = await tenantClock(client, tenantId, asOf);
    if (!clock.enabled || !clock.settings) return null;
    return { clock, planned: await plan(client, tenantId, clock, asOf) };
  });
  if (!planning) return null;
  const { clock } = planning;
  const settings = clock.settings!;
  const outcome = { planned: planning.planned, attempted: 0, succeeded: 0, failed: 0 };
  // Fuera de la ventana local de la empresa no se cobra; la planificación sí avanza.
  if (!insideWindow(clock.localTime, settings.window_start, settings.window_end)) return outcome;
  await inTenant(tenantId, client => ensureAutoDebitExecutorMembership(client, tenantId));
  for (let index = 0; index < batchSize; index += 1) {
    if (workersAreStopping()) break;
    const processed = await inTenant(tenantId, client => processNext(client, tenantId, asOf, settings));
    if (!processed) break;
    outcome.attempted += 1;
    if (processed === 'SUCCEEDED') outcome.succeeded += 1; else if (processed !== 'NOTHING_DUE') outcome.failed += 1;
  }
  return outcome;
}

/** Crea las obligaciones exigibles de cada mandato activo; nunca duplica una. */
async function plan(client: PoolClient, tenantId: string, clock: TenantClock, asOf: Date | null) {
  const settings = clock.settings!;
  // La fecha programada puede ser hasta dos días posterior al vencimiento (fin de semana).
  const oldest = addDays(clock.localDate, -(settings.max_catch_up_days + 2));
  const candidates = (await client.query<{ mandate_id: string; loan_id: string; account_id: string; due_date: string }>(
    `SELECT m.id AS mandate_id, m.loan_id, m.account_id, i.due_date::text AS due_date
       FROM customer_account_autodebit_mandates m
       JOIN loans l ON l.tenant_id=m.tenant_id AND l.id=m.loan_id AND l.status::text IN ('DISBURSED','ACTIVE','DEFAULTED')
       JOIN installments i ON i.tenant_id=m.tenant_id AND i.loan_id=m.loan_id AND i.is_active AND i.status <> 'PAID'
      WHERE m.tenant_id=$1 AND m.status='ACTIVE' AND i.due_date >= m.start_date AND i.due_date >= $2::date
        AND i.due_date <= $3::date AND (m.end_date IS NULL OR i.due_date <= m.end_date)
      GROUP BY m.id, m.loan_id, m.account_id, i.due_date ORDER BY i.due_date`,
    [tenantId, oldest, clock.localDate])).rows;
  let planned = 0;
  for (const candidate of candidates) {
    const target = scheduledFor(candidate.due_date, settings.weekend_policy);
    if (target > clock.localDate || target < addDays(clock.localDate, -settings.max_catch_up_days)) continue;
    const inserted = await client.query(`INSERT INTO customer_account_autodebit_executions(id,tenant_id,mandate_id,loan_id,account_id,
        obligation_due_date,scheduled_for,status,attempts,max_attempts,retry_interval_minutes,next_attempt_at)
      VALUES($1,$2,$3,$4,$5,$6::date,$7::date,'SCHEDULED',0,$8,$9,coalesce($10::timestamptz, CURRENT_TIMESTAMP))
      ON CONFLICT (tenant_id, mandate_id, obligation_due_date) DO NOTHING`,
    [randomUUID(), tenantId, candidate.mandate_id, candidate.loan_id, candidate.account_id, candidate.due_date, target,
      settings.max_attempts, settings.retry_interval_minutes, asOf?.toISOString() ?? null]);
    planned += inserted.rowCount ?? 0;
  }
  return planned;
}

interface ExecutionRow {
  id: string; mandate_id: string; loan_id: string; account_id: string; obligation_due_date: string; attempts: number;
  max_attempts: number; retry_interval_minutes: number;
}
interface MandateRow {
  id: string; status: string; start_date: string; end_date: string | null; max_amount: string | null; branch_id: string;
  client_id: string; consent_reference: string; today: string; business_instrument_id: string | null;
}

const minor = (text: string) => moneyToMinor(text);

/**
 * Reclama y procesa una ejecución vencida en la transacción del llamador. Devuelve
 * su resultado, o null si no queda ninguna disponible (o la toma otra instancia).
 */
async function processNext(client: PoolClient, tenantId: string, asOf: Date | null, settings: SettingsRow, executionId?: string): Promise<AttemptOutcome | null> {
  const execution = (await client.query<ExecutionRow>(`SELECT id, mandate_id, loan_id, account_id, obligation_due_date::text,
      attempts, max_attempts, retry_interval_minutes FROM customer_account_autodebit_executions
     WHERE tenant_id=$1 AND status IN ('SCHEDULED','RETRY_PENDING') AND next_attempt_at <= coalesce($2::timestamptz, CURRENT_TIMESTAMP) AND ($3::uuid IS NULL OR id=$3)
     ORDER BY next_attempt_at, id LIMIT 1 FOR UPDATE SKIP LOCKED`, [tenantId, asOf?.toISOString() ?? null, executionId ?? null])).rows[0];
  if (!execution) return null;
  const attemptNo = execution.attempts + 1;
  const record = (outcome: AttemptOutcome, extra: { amountDue?: string | null; available?: string | null; detail?: string | null } = {}) =>
    recordAttempt(client, tenantId, execution, attemptNo, outcome, asOf, extra);

  // El mandato no cambia mientras se cobra: una revocación espera o llega antes y se respeta.
  const mandate = (await client.query<MandateRow>(`SELECT m.id, m.status, m.start_date::text, m.end_date::text,
      m.max_amount::text, m.branch_id, m.client_id, m.consent_reference, m.business_instrument_id,
      customer_account_autodebit_today_171(m.tenant_id)::text AS today
     FROM customer_account_autodebit_mandates m WHERE m.tenant_id=$1 AND m.id=$2 FOR SHARE`, [tenantId, execution.mandate_id])).rows[0]!;
  if (mandate.status !== 'ACTIVE') return record('MANDATE_INACTIVE', { detail: `Mandato ${mandate.status}` });
  if (mandate.start_date > mandate.today || (mandate.end_date && mandate.end_date < mandate.today)) return record('MANDATE_EXPIRED');
  if (!includesCustomerAccounts(await getEffectiveEntitlements(client, tenantId)) || !(await resolveCommercialAccess(client, tenantId)).available) return record('LICENSE_UNAVAILABLE');

  // Keep the execution claim outside this subtransaction. SQL lock failures
  // abort it: restore a writable transaction before persisting the bounded retry.
  await client.query('SAVEPOINT autodebit_locks_171');
  try {
    await lockForPayment(client, tenantId, execution.loan_id, execution.account_id);
    await client.query('RELEASE SAVEPOINT autodebit_locks_171');
  } catch (error) {
    if (isDatabaseUnavailable(error)) throw error;
    const sqlState = (error as { code?: string }).code;
    if (sqlState && /^[0-9A-Z]{5}$/.test(sqlState)) {
      console.warn('Débito automático: fallo SQL antes del cobro.', {
        tenantId, executionId: execution.id, sqlState
      });
    }
    await client.query('ROLLBACK TO SAVEPOINT autodebit_locks_171');
    await client.query('RELEASE SAVEPOINT autodebit_locks_171');
    return record(outcomeForError(errorCode(error)), { detail: errorDetail(error) });
  }
  const loan = (await client.query<{ status: string; client_id: string }>(`SELECT status::text AS status, client_id FROM loans
     WHERE tenant_id=$1 AND id=$2`, [tenantId, execution.loan_id])).rows[0]!;
  if (!isLiveLoanStatus(loan.status)) return record('LOAN_NOT_PAYABLE', { detail: `Préstamo ${loan.status}` });
  const account = (await client.query<{ status: string; restriction: string; currency: string; branch_id: string;
    regulatory_class: string; loan_payments_enabled: boolean; loan_autodebit_enabled: boolean }>(`SELECT a.status, a.restriction,
      a.currency, a.branch_id, t.regulatory_class, v.loan_payments_enabled, v.loan_autodebit_enabled
     FROM customer_accounts a JOIN account_product_types t ON t.code=a.product_type
     JOIN account_product_versions v ON v.tenant_id=a.tenant_id AND v.id=a.product_version_id
    WHERE a.tenant_id=$1 AND a.id=$2`, [tenantId, execution.account_id])).rows[0]!;
  if (account.status !== 'ACTIVE' || ['NO_DEBITS', 'TOTAL'].includes(account.restriction)) {
    return record('ACCOUNT_RESTRICTED', { detail: `Cuenta ${account.status} · ${account.restriction}` });
  }
  if (!account.loan_payments_enabled || !account.loan_autodebit_enabled) return record('PRODUCT_DISABLED');
  if (!await classAuthorized(client, tenantId, account.regulatory_class)) return record('AUTHORIZATION_REQUIRED');
  if (!await liabilityConfigured(client, tenantId, account.branch_id, account.currency)) {
    return record('ACCOUNTING_ERROR', { detail: 'Pasivo de depósitos sin configurar.' });
  }
  if (loan.client_id !== mandate.client_id || !await holderIdentified(client, tenantId, loan.client_id)) {
    return record('MANDATE_INACTIVE', { detail: 'El titular ya no coincide o no está identificado.' });
  }

  // El importe lo decide el motor de préstamos ahora, con el préstamo bloqueado.
  const due = await computePaymentDueContext(client, { tenantId, loanId: execution.loan_id, assignedOnly: false, userId: AUTODEBIT_EXECUTOR_ID });
  if (!['DUE_TODAY', 'OVERDUE'].includes(due.kind) || !due.amount || due.amount <= 0) return record('NOTHING_DUE');
  // Importe exacto en centavos (sin aritmética de coma flotante).
  const amount = minorToMoneyText(moneyToMinor(due.amount));
  // El mandato autoriza cuotas desde su inicio; sin atrasos si la empresa los excluye.
  if (due.installments.some(item => item.dueDate < mandate.start_date)
      || (!settings.include_overdue && due.installments.some(item => item.dueDate < execution.obligation_due_date))) {
    return record('ARREARS_EXCLUDED', { amountDue: amount });
  }
  if (mandate.max_amount && minor(amount) > minor(mandate.max_amount)) {
    return record('LIMIT_EXCEEDED', { amountDue: amount, detail: `Límite autorizado ${mandate.max_amount}` });
  }
  // K5-B (FC-K5-3): una cuenta de empresa cobra solo con su instrumento vigente y la política habilitada.
  if (mandate.business_instrument_id) {
    const allowed = (await client.query<{ ok: boolean }>(`SELECT business_savings_enabled_211($1)
        AND business_savings_mandate_ok_211($1,$2,$3,$4,$5::numeric,$6) AS ok`,
    [tenantId, mandate.client_id, mandate.business_instrument_id, execution.loan_id, amount, account.currency])).rows[0]!.ok;
    if (!allowed) return record('MANDATE_INACTIVE', { amountDue: amount, detail: 'Instrumento empresarial no vigente o política deshabilitada.' });
  }
  const available = await availableFor(client, tenantId, execution.account_id, null);
  // Cobro completo o ninguno: nunca un débito parcial ni un sobregiro.
  if (minor(available) < minor(amount)) return record('INSUFFICIENT_FUNDS', { amountDue: amount, available });

  await client.query('SAVEPOINT autodebit_171');
  try {
    const result = await executeMandateDebit(client, {
      tenantId, accountId: execution.account_id, loanId: execution.loan_id, amount, collectionBranchId: mandate.branch_id,
      mandate: { id: mandate.id, consentReference: mandate.consent_reference, businessInstrumentId: mandate.business_instrument_id },
      executionId: execution.id, attemptNo
    });
    await recordAttempt(client, tenantId, execution, attemptNo, 'SUCCEEDED', asOf, { amountDue: amount, available,
      success: { loanPaymentId: result.loanPaymentId, paymentId: result.paymentId, receiptNumber: result.receiptNumber,
        voucherNumber: result.voucherNumber, amount } });
    // Las guardas diferidas de la base se comprueban aquí, no en el COMMIT: si
    // faltara una pieza, el cobro entero se descarta y el intento queda registrado.
    await client.query('SET CONSTRAINTS ALL IMMEDIATE');
    await client.query('RELEASE SAVEPOINT autodebit_171');
    return 'SUCCEEDED';
  } catch (error) {
    await client.query('ROLLBACK TO SAVEPOINT autodebit_171');
    await client.query('SET CONSTRAINTS ALL DEFERRED');
    return record(outcomeForError(errorCode(error)), {
      amountDue: amount, available, detail: errorDetail(error) });
  }
}

/** Código de negocio del error: el de la aplicación o el que la guarda de la base pone en su mensaje (no el SQLSTATE). */
function errorCode(error: unknown) {
  const value = error as { code?: string; message?: string };
  return value.code && !/^[0-9A-Z]{5}$/.test(value.code) ? value.code : String(value.message ?? '').trim().split(/\s/)[0];
}

function errorDetail(error: unknown) {
  const code = (error as { code?: string }).code;
  return (code && ['55P03','40P01'].includes(code) ? code : errorCode(error) || 'Error desconocido').replace(/\s+/g, ' ').slice(0, 300);
}

/** Intento append-only y nuevo estado de la ejecución; el intento va primero para que la ejecución lo encuentre. */
async function recordAttempt(client: PoolClient, tenantId: string, execution: ExecutionRow, attemptNo: number, outcome: AttemptOutcome,
  asOf: Date | null, extra: { amountDue?: string | null; available?: string | null; detail?: string | null;
    success?: { loanPaymentId: string; paymentId: string; receiptNumber: string; voucherNumber: string; amount: string } }) {
  await client.query(`INSERT INTO customer_account_autodebit_attempts(tenant_id,execution_id,attempt_no,outcome,amount_due,available,
      detail,executor_id,worker) VALUES($1,$2,$3,$4,$5::numeric,$6::numeric,$7,$8,$9)`,
  [tenantId, execution.id, attemptNo, outcome, extra.amountDue ?? null, extra.available ?? null, extra.detail ?? null,
    AUTODEBIT_EXECUTOR_ID, WORKER_NAME]);
  const status = nextExecutionStatus(outcome, attemptNo, execution.max_attempts);
  const success = extra.success;
  await client.query(`UPDATE customer_account_autodebit_executions SET status=$3::varchar, attempts=$4,
      next_attempt_at=CASE WHEN $3::varchar='RETRY_PENDING' THEN coalesce($5::timestamptz, CURRENT_TIMESTAMP) + make_interval(mins => $6) END,
      last_outcome=$7, last_detail=$8, loan_payment_id=$9, payment_id=$10, receipt_number=$11, voucher_number=$12,
      amount=$13::numeric, version=version+1 WHERE tenant_id=$1 AND id=$2`,
  [tenantId, execution.id, status, attemptNo, asOf?.toISOString() ?? null, execution.retry_interval_minutes, outcome,
    extra.detail ?? null, success?.loanPaymentId ?? null, success?.paymentId ?? null, success?.receiptNumber ?? null,
    success?.voucherNumber ?? null, success?.amount ?? null]);
  await audit(client, tenantId, AUTODEBIT_EXECUTOR_ID, outcome === 'SUCCEEDED' ? 'ACCOUNT_AUTODEBIT_EXECUTED' : 'ACCOUNT_AUTODEBIT_ATTEMPT_FAILED',
    'customer-account', execution.account_id, {
      executionId: execution.id, mandateId: execution.mandate_id, loanId: execution.loan_id,
      obligationDueDate: execution.obligation_due_date, attemptNo, outcome, status, amountDue: extra.amountDue ?? null,
      available: extra.available ?? null, worker: WORKER_NAME,
      ...(success ? { paymentId: success.paymentId, receiptNumber: success.receiptNumber, voucherNumber: success.voucherNumber } : {})
    });
  return outcome;
}

/** Additional attempt explicitly authorized by191; same canonical claim/cobro/record code. */
export async function executeManualAutoDebit(client: PoolClient, tenantId: string, executionId: string,
  actorId: string, reason: string, key: string, expectedVersion: number) {
  const clock=await tenantClock(client,tenantId,null);
  if(!clock.enabled||!clock.settings||!insideWindow(clock.localTime,clock.settings.window_start,clock.settings.window_end))
    throw Object.assign(new Error('El débito está deshabilitado o fuera de su horario.'),{status:409,code:'AUTODEBIT_MANUAL_WINDOW'});
  const x=(await client.query<ExecutionRow & {version:number;branch_id:string}>(`SELECT x.*,m.branch_id FROM customer_account_autodebit_executions x
    JOIN customer_account_autodebit_mandates m ON m.tenant_id=x.tenant_id AND m.id=x.mandate_id
    WHERE x.tenant_id=$1 AND x.id=$2 FOR UPDATE OF x`,[tenantId,executionId])).rows[0];
  if(!x) throw Object.assign(new Error('Débito no encontrado.'),{status:404,code:'AUTODEBIT_NOT_FOUND'});
  await client.query('SELECT id FROM customer_account_autodebit_mandates WHERE tenant_id=$1 AND id=$2 FOR SHARE',[tenantId,x.mandate_id]);
  await lockForPayment(client,tenantId,x.loan_id,x.account_id);
  await client.query('SELECT autodebit_manual_actor_191($1,$2,$3)',[tenantId,actorId,x.account_id]);
  await client.query(`INSERT INTO customer_account_autodebit_manual_retries(tenant_id,execution_id,branch_id,requested_by,idempotency_key,reason,expected_version,attempt_no)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,[tenantId,executionId,x.branch_id,actorId,key,reason,expectedVersion,x.attempts+1]);
  await client.query(`UPDATE customer_account_autodebit_executions SET manual_retry_used=true,status='RETRY_PENDING',next_attempt_at=CURRENT_TIMESTAMP,
    completed_at=NULL,version=version+1 WHERE tenant_id=$1 AND id=$2`,[tenantId,executionId]);
  await ensureAutoDebitExecutorMembership(client,tenantId);
  const outcome=await processNext(client,tenantId,null,clock.settings,executionId);
  if(!outcome||!['SUCCEEDED','INSUFFICIENT_FUNDS','TECHNICAL_ERROR'].includes(outcome))
    throw Object.assign(new Error('La cuota o las condiciones actuales ya no permiten este reintento.'),{status:409,code:'AUTODEBIT_MANUAL_NOT_ELIGIBLE'});
  await audit(client,tenantId,actorId,'ACCOUNT_AUTODEBIT_MANUAL_RETRIED','customer-account',x.account_id,
    {executionId,reason,idempotencyKey:key,attemptNo:x.attempts+1,outcome});
  return {executionId,attemptNo:x.attempts+1,outcome,replayed:false};
}
