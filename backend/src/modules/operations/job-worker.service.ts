import {
  annotateWorkerContext,
  isShutdownNoise,
  startWorkerLoop,
  workersAreStopping,
  type WorkerLoop
} from '../../shared/worker-lifecycle.js';
import { isDatabaseUnavailable } from '../../core/database/connection.js';
import type { PoolClient } from 'pg';
import { operationsRepository } from './operations.repository.js';
import * as reconciliationRepository from '../reconciliation/reconciliation.repository.js';
import { operationalDate } from '../cash/cash.repository.js';
import { AlgoBackProvisioningService } from '../subscriptions/algoback/algoback-provisioning.service.js';
import { runLoanAccountingBatch } from '../accounting/loan-accounting.service.js';
import { processReportSchedules } from '../reports/report-schedules.service.js';
import { invalidateRevokedScheduledFiles, maintainReportExports, processReportExport } from '../reports/report-jobs.service.js';
import { config } from '../../core/config/environment.js';

/**
 * Worker de la cola de trabajos.
 *
 * Corre dentro del propio proceso de la API, como el resto de workers del
 * sistema: no hay broker externo que administrar. `claim_background_job_068`
 * usa `SKIP LOCKED`, así que varias instancias pueden convivir sin repartirse
 * el mismo trabajo.
 */

export type JobHandler = (
  client: PoolClient,
  input: { tenantId: string; payload: Record<string, unknown> }
) => Promise<Record<string, unknown>>;

/**
 * Un trabajo nunca devuelve el error crudo: lo que se guarda y se muestra es
 * un mensaje corto y sin rastros internos. Sin esto, un fallo de PostgreSQL
 * acabaría enseñando SQL y rutas en la pantalla de trabajos.
 */
export function sanitizeJobError(error: unknown): string {
  if (!(error instanceof Error)) return 'El trabajo falló por un error desconocido.';
  const message = error.message
    .replace(/\s+/g, ' ')
    .replace(/(?:\/[\w.-]+)+/g, '[ruta]')
    .replace(/\b(?:SELECT|INSERT|UPDATE|DELETE|FROM|WHERE|JOIN)\b/gi, '')
    .trim();
  return message.slice(0, 300) || 'El trabajo falló por un error desconocido.';
}

/**
 * Recalcula las inconsistencias financieras de una empresa.
 *
 * Es de solo lectura sobre los datos financieros: registra lo que encuentra,
 * nunca corrige un importe confirmado.
 */
const runReconciliation: JobHandler = async (client, input) => {
  const today = await operationalDate(client, input.tenantId);
  const result = await reconciliationRepository.runDetection(client, {
    tenantId: input.tenantId,
    operationalDate: today
  });
  return { ...result, operationalDate: today };
};

export const JOB_HANDLERS: Record<string, JobHandler> = {
  RECONCILIATION_SCAN: runReconciliation
};

const EXTERNAL_JOB_HANDLERS:Record<string,(input:{tenantId:string;payload:Record<string,unknown>})=>Promise<Record<string,unknown>>>={
  ALGOBACK_PROVISIONING:async input=>{
    const target=await new AlgoBackProvisioningService().provisionTenant(input.tenantId);
    return {provisioningStatus:target?.provisioningStatus ?? 'NOT_APPLICABLE'};
  },
  /*
   * 140: devengo o provisión de toda la cartera. Cada préstamo va en su
   * propia transacción corta: un lote no bloquea los cobros de la empresa.
   */
  LOAN_ACCOUNTING_RUN:async input=>{
    const payload=input.payload as { kind?: string; runId?: string; actorId?: string; operationalDate?: string };
    return { ...await runLoanAccountingBatch({
      tenantId:input.tenantId,
      actorId:String(payload.actorId),
      kind:payload.kind === 'PROVISION' ? 'PROVISION' : 'ACCRUAL',
      runId:String(payload.runId),
      operationalDate:payload.operationalDate
    }) };
  }
};

let loop: WorkerLoop | null = null;
let workerStartedAt: string | null = null;
let lastCycleStartedAt: string | null = null;
let lastCycleCompletedAt: string | null = null;
let lastFailureAt: string | null = null;
let processedLastCycle = 0;
let failuresSinceStart = 0;

export function getJobWorkerHealth(now = Date.now()) {
  const completedAt = lastCycleCompletedAt ? Date.parse(lastCycleCompletedAt) : Number.NaN;
  const stale = !Number.isFinite(completedAt) || now - completedAt > 120_000;
  const recentFailure = lastFailureAt
    ? now - Date.parse(lastFailureAt) < 15 * 60_000
    : false;
  return {
    status: !workerStartedAt || stale ? 'DOWN' as const
      : recentFailure ? 'DEGRADED' as const : 'UP' as const,
    running: loop?.health().running ?? false,
    startedAt: workerStartedAt,
    lastCycleStartedAt,
    lastCycleCompletedAt,
    processedLastCycle,
    failuresSinceStart
  };
}

/**
 * Toma y ejecuta un trabajo de una empresa concreta.
 *
 * La empresa va como parámetro porque la RLS de `background_jobs` es forzada
 * y no la evita ni el propietario de la tabla: el worker fija el contexto de
 * cada empresa y trabaja dentro, igual que el resto de workers del sistema.
 * Así no hace falta ninguna puerta trasera que salte el aislamiento.
 *
 * Devuelve `false` cuando esa empresa no tiene nada pendiente.
 */
export async function processNextJob(tenantId: string): Promise<boolean> {
  // Un reinicio puede dejar el job RUNNING. Se reencola solo el contenedor;
  // la saga detecta TENANT_CREATING y evita repetir un POST de resultado incierto.
  await operationsRepository.withTenant(tenantId,(client)=>client.query(
    `UPDATE background_jobs SET
       status=CASE WHEN attempts < max_attempts THEN 'PENDING' ELSE 'FAILED' END,
       started_at=NULL,available_at=CURRENT_TIMESTAMP,
       finished_at=CASE WHEN attempts >= max_attempts THEN CURRENT_TIMESTAMP ELSE finished_at END,
       last_error='El proceso externo fue interrumpido; revise el estado de reconciliación.'
      WHERE tenant_id=$1 AND job_type='ALGOBACK_PROVISIONING' AND status='RUNNING'
        AND started_at < CURRENT_TIMESTAMP-interval '5 minutes'`,
    [tenantId]
  ));
  const job = await operationsRepository.withTenant(tenantId, async (client) => {
    const claimed = await client.query<{
      id: string;
      tenant_id: string;
      job_type: string;
      payload: Record<string, unknown>;
      attempts: number;
    }>(
      'SELECT * FROM claim_background_job_068($1::uuid, $2::text[])',
      [tenantId, [...Object.keys(JOB_HANDLERS),...Object.keys(EXTERNAL_JOB_HANDLERS),
        ...(config.REPORT_EXPORT_ASYNC_ENABLED ? ['REPORT_EXPORT'] : [])]]
    );
    return claimed.rows[0] ?? null;
  });
  if (!job) return false;
  if (job.job_type === 'REPORT_EXPORT') {
    await processReportExport(tenantId, job.id, job.attempts);
    return true;
  }

  const handler = JOB_HANDLERS[job.job_type];
  const externalHandler=EXTERNAL_JOB_HANDLERS[job.job_type];
  if (!handler && !externalHandler) {
    // Un tipo desconocido no se reintenta: fallaría igual las tres veces.
    await operationsRepository.withTenant(tenantId, (client) => client.query(
      'SELECT finish_background_job_068($1, false, NULL, $2)',
      [job.id, `Tipo de trabajo no reconocido: ${job.job_type}`]
    ));
    return true;
  }

  try {
    // Integraciones HTTP corren fuera de la transacción que reclama el job.
    // Cada persistencia abre su propia transacción corta y confirmada.
    const result = externalHandler
      ? await externalHandler({tenantId,payload:job.payload ?? {}})
      : await operationsRepository.withTenant(
        tenantId,
        (client) => handler!(client, { tenantId, payload: job.payload ?? {} })
      );
    await operationsRepository.withTenant(tenantId, (client) => client.query(
      'SELECT finish_background_job_068($1, true, $2::jsonb, NULL)',
      [job.id, JSON.stringify(result)]
    ));
  } catch (error) {
    lastFailureAt = new Date().toISOString();
    failuresSinceStart += 1;
    await operationsRepository.withTenant(tenantId, (client) => client.query(
      'SELECT finish_background_job_068($1, false, NULL, $2)',
      [job.id, sanitizeJobError(error)]
    ));
  }
  return true;
}

/**
 * Vacía la cola de todas las empresas, con un tope por empresa para que una
 * sola con mucho trabajo no deje a las demás esperando.
 */
async function drainQueue(limitPerTenant = 10): Promise<void> {
  lastCycleStartedAt = new Date().toISOString();
  let processed = 0;
  try {
    const tenants = await operationsRepository.query<{ id: string; active: boolean }>(
      `SELECT id, is_active AS active FROM organizations ORDER BY id`
    );
    for (const tenant of tenants.rows) {
      if (workersAreStopping()) break;
      annotateWorkerContext({ tenantId: tenant.id });
      await operationsRepository.withTenant(tenant.id, client => maintainReportExports(client, tenant.id));
      if (!tenant.active) continue;
      await operationsRepository.withTenant(tenant.id, client => processReportSchedules(client, tenant.id));
      await operationsRepository.withTenant(tenant.id, client => invalidateRevokedScheduledFiles(client, tenant.id));
      for (let index = 0; index < limitPerTenant; index += 1) {
        if (!await processNextJob(tenant.id)) break;
        processed += 1;
      }
    }
  } catch (error) {
    lastFailureAt = new Date().toISOString();
    failuresSinceStart += 1;
    // Cerrar el servidor a mitad de una pasada no es un fallo del worker.
    if (isShutdownNoise(error)) return;
    // Sin base no hay cola que vaciar: el bucle espera más antes de volver.
    if (isDatabaseUnavailable(error)) throw error;
    const message = error instanceof Error ? error.message : 'Error desconocido';
    console.error(`El worker de trabajos falló: ${message}`);
  } finally {
    processedLastCycle = processed;
    lastCycleCompletedAt = new Date().toISOString();
  }
}

export function startJobWorker(): () => Promise<void> {
  workerStartedAt = new Date().toISOString();
  loop = startWorkerLoop({ name: 'jobs', intervalMs: 30_000, run: () => drainQueue() });
  return async () => {
    workerStartedAt = null;
    await loop?.stop();
    loop = null;
  };
}
