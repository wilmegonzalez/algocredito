import {
  annotateWorkerContext,
  isShutdownNoise,
  startWorkerLoop,
  workersAreStopping,
  reportWorkerIssue,
  workerErrorCode
} from '../../shared/worker-lifecycle.js';
import { isDatabaseUnavailable } from '../../core/database/connection.js';
import { readFile } from 'node:fs/promises';
import { config } from '../../core/config/environment.js';
import { POSTGRES_MAJOR_FLOOR } from '../../core/platform-floors.js';
import { operationsRepository } from './operations.repository.js';
import { raiseAlert } from './operations.repository.js';
import { enqueueNotificationEvent } from '../notifications/notification-events.js';
import { autoDebitAlertsSchemaState, runAutoDebitAlertScan } from '../accounts/account-autodebit-alerts.service.js';

/**
 * Vigilancia funcional.
 *
 * Comprueba periódicamente lo que no se ve en un health check: pagos que
 * fallan repetidamente, trabajos caídos, jornadas de caja olvidadas,
 * inconsistencias financieras, respaldos y antivirus.
 *
 * Las alertas se identifican por su causa, así que un problema que persiste
 * actualiza su fila en vez de generar cien iguales. Lo garantiza
 * `raise_operational_alert_068`.
 */

type AlertDraft = {
  tenantId: string | null;
  code: string;
  severity: 'INFO' | 'WARNING' | 'CRITICAL';
  title: string;
  detail: Record<string, unknown>;
  fingerprint: string;
};

/**
 * Comprobaciones por empresa. Cada una devuelve las alertas que procede
 * levantar; devolver una lista vacía significa "aquí no pasa nada".
 */
async function tenantChecks(tenantId: string): Promise<AlertDraft[]> {
  return operationsRepository.withTenant(tenantId, async (client) => {
    const drafts: AlertDraft[] = [];

    const stale = await client.query<{ count: number; oldest: string }>(
      `SELECT COUNT(*)::int AS count,
              MIN(operational_date)::text AS oldest
       FROM cash_sessions
       WHERE tenant_id = $1
         AND status IN ('OPEN', 'REOPENED')
         AND operational_date < (
           CURRENT_TIMESTAMP AT TIME ZONE (
             SELECT timezone FROM organizations WHERE id = $1
           )
         )::date`,
      [tenantId]
    );
    if (stale.rows[0]!.count > 0) {
      drafts.push({
        tenantId,
        code: 'STALE_CASH_SESSION',
        severity: 'CRITICAL',
        title: stale.rows[0]!.count === 1
          ? 'Una jornada de caja lleva días abierta'
          : `${stale.rows[0]!.count} jornadas de caja llevan días abiertas`,
        detail: { count: stale.rows[0]!.count, oldest: stale.rows[0]!.oldest },
        fingerprint: `STALE_CASH_SESSION:${tenantId}`
      });
    }

    const findings = await client.query<{ count: number }>(
      `SELECT COUNT(*)::int AS count
       FROM financial_reconciliation_findings
       WHERE tenant_id = $1
         AND severity = 'CRITICAL'
         AND review_status IN ('PENDING_REVIEW', 'UNDER_REVIEW')`,
      [tenantId]
    );
    if (findings.rows[0]!.count > 0) {
      drafts.push({
        tenantId,
        code: 'CRITICAL_FINANCIAL_FINDING',
        severity: 'CRITICAL',
        title: `${findings.rows[0]!.count} inconsistencias financieras críticas sin revisar`,
        detail: { count: findings.rows[0]!.count },
        fingerprint: `CRITICAL_FINANCIAL_FINDING:${tenantId}`
      });
    }

    const jobs = await client.query<{ count: number }>(
      `SELECT COUNT(*)::int AS count FROM background_jobs
       WHERE tenant_id = $1 AND status = 'FAILED' AND job_type <> 'REPORT_EXPORT'
         AND finished_at >= CURRENT_TIMESTAMP - interval '24 hours'`,
      [tenantId]
    );
    if (jobs.rows[0]!.count > 0) {
      drafts.push({
        tenantId,
        code: 'FAILED_BACKGROUND_JOBS',
        severity: 'WARNING',
        title: `${jobs.rows[0]!.count} trabajos en segundo plano fallaron hoy`,
        detail: { count: jobs.rows[0]!.count },
        fingerprint: `FAILED_BACKGROUND_JOBS:${tenantId}`
      });
    }

    // Un pago que se rechaza una vez es normal; muchos seguidos apuntan a un
    // problema de configuración o de datos, no a un usuario torpe.
    const failedPayments = await client.query<{ count: number }>(
      `SELECT COUNT(*)::int AS count FROM audit_logs
       WHERE tenant_id = $1
         AND action LIKE 'PAYMENT%'
         AND (action LIKE '%FAILED%' OR action LIKE '%REJECTED%')
         AND created_at >= CURRENT_TIMESTAMP - interval '1 hour'`,
      [tenantId]
    );
    if (failedPayments.rows[0]!.count >= 10) {
      drafts.push({
        tenantId,
        code: 'REPEATED_PAYMENT_FAILURES',
        severity: 'CRITICAL',
        title: `${failedPayments.rows[0]!.count} intentos de pago fallaron en la última hora`,
        detail: { count: failedPayments.rows[0]!.count, windowHours: 1 },
        fingerprint: `REPEATED_PAYMENT_FAILURES:${tenantId}`
      });
    }

    const receipts = await client.query<{ count: number }>(
      `SELECT COUNT(*)::int AS count FROM payments AS payment
       WHERE payment.tenant_id = $1
         AND payment.status = 'CONFIRMED'
         AND payment.created_at >= CURRENT_TIMESTAMP - interval '24 hours'
         AND NOT EXISTS (
           SELECT 1 FROM payment_receipts AS receipt
           WHERE receipt.tenant_id = payment.tenant_id
             AND receipt.payment_id = payment.id
         )`,
      [tenantId]
    );
    if (receipts.rows[0]!.count > 0) {
      drafts.push({
        tenantId,
        code: 'PAYMENTS_WITHOUT_RECEIPT',
        severity: 'WARNING',
        title: `${receipts.rows[0]!.count} pagos de hoy no tienen recibo emitido`,
        detail: { count: receipts.rows[0]!.count },
        fingerprint: `PAYMENTS_WITHOUT_RECEIPT:${tenantId}`
      });
    }

    return drafts;
  });
}

/** Estado de los respaldos: última copia correcta y prueba de restauración. */
async function backupChecks(): Promise<AlertDraft[]> {
  const drafts: AlertDraft[] = [];
  try {
    const raw = await readFile(config.BACKUP_STATUS_PATH, 'utf8');
    const status = JSON.parse(raw) as {
      lastSuccessAt?: string;
      lastResult?: string;
      restoreTestedAt?: string;
    };
    const lastSuccess = status.lastSuccessAt
      ? new Date(status.lastSuccessAt).getTime()
      : 0;
    const ageHours = (Date.now() - lastSuccess) / 3_600_000;
    if (!lastSuccess || ageHours > config.BACKUP_MAX_AGE_HOURS) {
      drafts.push({
        tenantId: null,
        code: 'BACKUP_STALE',
        severity: 'CRITICAL',
        title: lastSuccess
          ? `El último respaldo correcto tiene ${Math.floor(ageHours)} horas`
          : 'No hay ningún respaldo correcto registrado',
        detail: { lastSuccessAt: status.lastSuccessAt ?? null },
        fingerprint: 'BACKUP_STALE'
      });
    }
    if (!status.restoreTestedAt) {
      drafts.push({
        tenantId: null,
        code: 'RESTORE_NEVER_TESTED',
        severity: 'CRITICAL',
        title: 'La restauración del respaldo nunca se ha probado',
        detail: {},
        fingerprint: 'RESTORE_NEVER_TESTED'
      });
    }
  } catch {
    // Sin archivo de estado, el respaldo no está configurado. Es una alerta,
    // no un fallo del monitor.
    drafts.push({
      tenantId: null,
      code: 'BACKUP_NOT_CONFIGURED',
      severity: 'CRITICAL',
      title: 'No hay respaldos configurados',
      detail: {},
      fingerprint: 'BACKUP_NOT_CONFIGURED'
    });
  }

  return drafts;
}

/**
 * Comprobaciones que no pertenecen a ninguna empresa: respaldos, esquema y
 * antivirus. Se registran con `tenant_id` nulo.
 */
async function platformChecks(): Promise<AlertDraft[]> {
  const drafts: AlertDraft[] = [];

  // Con las alertas de respaldo apagadas no se comprueba el estado: el objetivo
  // es no levantar el aviso, no levantarlo y esconderlo. Las migraciones
  // pendientes sí se siguen vigilando, que es otra cosa.
  if (config.BACKUP_ALERTS_ENABLED) {
    drafts.push(...await backupChecks());
  }

  const schema = await operationsRepository.query<{ version: number }>(
    'SELECT COALESCE(MAX(version), 0)::int AS version FROM schema_migrations'
  );
  if (schema.rows[0]!.version < config.EXPECTED_SCHEMA_VERSION) {
    drafts.push({
      tenantId: null,
      code: 'PENDING_MIGRATIONS',
      severity: 'CRITICAL',
      title: 'Hay migraciones pendientes de aplicar',
      detail: {
        applied: schema.rows[0]!.version,
        expected: config.EXPECTED_SCHEMA_VERSION
      },
      fingerprint: 'PENDING_MIGRATIONS'
    });
  }

  drafts.push(...await postgresVersionCheck());

  return drafts;
}

/**
 * El motor con el que se está corriendo de verdad.
 *
 * El producto se sostiene sobre PostgreSQL 17: es la versión con la que se
 * publica el baseline y la única cuya vida útil cubre el horizonte del
 * proyecto. El instalador ya no deja poner una anterior, pero una base remota
 * se puede cambiar por debajo sin que nadie vuelva a pasar por el instalador, y
 * entonces esto se descubriría el día de una restauración.
 *
 * Es aviso, no bloqueo: una versión vieja funciona para el día a día, así que
 * tumbar el servicio por esto haría más daño que el propio desfase.
 */
async function postgresVersionCheck(): Promise<AlertDraft[]> {
  const resultado = await operationsRepository.query<{ major: number }>(
    "SELECT split_part(current_setting('server_version'), '.', 1)::int AS major"
  );
  const major = resultado.rows[0]?.major ?? 0;
  if (major >= POSTGRES_MAJOR_FLOOR) return [];
  return [{
    tenantId: null,
    code: 'POSTGRES_VERSION_BELOW_FLOOR',
    severity: 'WARNING',
    title: `La base de datos corre PostgreSQL ${major}, no ${POSTGRES_MAJOR_FLOOR}`,
    detail: { running: major, expected: POSTGRES_MAJOR_FLOOR },
    fingerprint: 'POSTGRES_VERSION_BELOW_FLOOR'
  }];
}

/** Huellas que produce `backupChecks`. */
const BACKUP_FINGERPRINTS = [
  'BACKUP_NOT_CONFIGURED',
  'BACKUP_STALE',
  'RESTORE_NEVER_TESTED'
];

/**
 * Cierra las alertas de respaldo que quedaron abiertas antes de apagar el
 * interruptor.
 *
 * Sin esto, apagar la vigilancia dejaría el aviso colgado para siempre: nadie
 * lo vuelve a levantar, pero tampoco nadie lo baja, y la pantalla seguiría
 * mostrando una alerta crítica que ya no se comprueba. Si el interruptor se
 * vuelve a encender y la condición sigue siendo cierta, el monitor la reabre
 * en su siguiente vuelta.
 */
async function closeBackupAlerts(contextTenant: string): Promise<void> {
  await operationsRepository.withTenant(contextTenant, async (client) => {
    await client.query(
      `UPDATE operational_alerts
       SET status = 'RESOLVED', resolved_at = CURRENT_TIMESTAMP
       WHERE tenant_id IS NULL
         AND fingerprint = ANY($1::text[])
         AND status <> 'RESOLVED'`,
      [BACKUP_FINGERPRINTS]
    );
  });
}

export async function runAlertMonitor(): Promise<number> {
    const drafts = [...await platformChecks()];
    const tenants = await operationsRepository.query<{ id: string }>(
      `SELECT id FROM organizations WHERE is_active = true ORDER BY id`
    );
    // Observador independiente de los débitos automáticos (172): este ciclo no es
    // el worker de cobros, así que ve las ejecuciones que ese worker dejó sin
    // procesar. Solo escribe con el schema de alertas confirmado.
    const autoDebitAlertsReady = (await autoDebitAlertsSchemaState()) === 'READY';
    for (const tenant of tenants.rows) {
      // El cierre corta el bucle aquí, antes de pedirle nada al pool.
      if (workersAreStopping()) break;
      annotateWorkerContext({ tenantId: tenant.id });
      try {
        drafts.push(...await tenantChecks(tenant.id));
        if (autoDebitAlertsReady) await runAutoDebitAlertScan(tenant.id);
      } catch (error) {
        // Durante el cierre, una consulta en vuelo puede llegar cuando el
        // pool acaba de cerrarse. Eso no es un incidente.
        if (isShutdownNoise(error)) break;
        if (isDatabaseUnavailable(error)) throw error;
        reportWorkerIssue(error);
        console.error('No se pudo revisar el estado de una empresa.', {
          tenantId: tenant.id, code: workerErrorCode(error)
        });
      }
    }
    if (!config.BACKUP_ALERTS_ENABLED && tenants.rows[0] && !workersAreStopping()) {
      await closeBackupAlerts(tenants.rows[0].id);
    }
    for (const draft of drafts) {
      if (workersAreStopping()) break;
      // Las alertas de plataforma no cuelgan de una empresa; para poder
      // escribirlas igualmente se fija el contexto de la primera empresa
      // activa, que la política de RLS acepta por el `tenant_id IS NULL`.
      const contextTenant = draft.tenantId ?? tenants.rows[0]?.id;
      if (!contextTenant) continue;
      await operationsRepository.withTenant(
        contextTenant,
        async (client) => {
          const alertId = await raiseAlert(client, draft);
          if (draft.tenantId) {
            await enqueueNotificationEvent(client, {
              tenantId: draft.tenantId,
              eventType: 'OPERATIONAL_ALERT',
              aggregateType: 'operational_alert',
              aggregateId: alertId,
              title: draft.severity === 'CRITICAL'
                ? 'Alerta operativa crítica'
                : 'Alerta operativa',
              body: 'Hay una alerta operativa que requiere revisión.',
              resourceType: 'operational_alert',
              resourceId: alertId,
              actionUrl: '/tareas',
              metadata: { severity: draft.severity, alertCode: draft.code },
              deduplicationKey: `operational-alert:${alertId}:${new Date().toISOString().slice(0, 10)}`
            });
          }
        }
      );
    }
    return drafts.length;
}

export function startAlertMonitor(): () => Promise<void> {
  const loop = startWorkerLoop({
    name: 'alert-monitor',
    intervalMs: 15 * 60_000,
    run: async () => { await runAlertMonitor(); }
  });
  return () => loop.stop();
}
