import { startPublicEvidenceCustodian } from './institution-evidence/custodian.js';
import { platformMailMode } from './shared/platform-mail.js';
import { startAccountOperationsWorker } from './modules/accounts/account-operation-worker.service.js';
import { startOperationalSnapshot } from './operations/accounts-operational-snapshot.js';
import { requestWorkerShutdown, startWorkerLoop } from './shared/worker-lifecycle.js';
import { createApp } from './app.js';
import { config } from './core/config/environment.js';
import {
  assertDatabaseMigrations,
  assertDatabaseSecurity,
  closeDatabase,
  purgeExpiredAuditLogs,
  purgeExpiredAuthSessions,
  purgeExpiredGeolocationRecords,
  runNotificationRetention
} from './core/database/database.js';
import { startNotificationWorkers } from './modules/notifications/notification-worker.service.js';
import { startCollectionGoalsWorker } from './modules/collection-goals/collection-goals-worker.service.js';
import { startCollectionCohortWorker } from './modules/reports/report-collection-cohorts.js';
import { startReportPortfolioCapture } from './modules/reports/report-portfolio-capture.js';
import { startPortfolioAgingWorker } from './modules/portfolio-aging/portfolio-aging-worker.service.js';
import { startPortfolioManagementWorker } from './modules/portfolio-management/portfolio-management-worker.service.js';
import { startPortfolioRatesWorker } from './modules/portfolio-rates/portfolio-rates-worker.service.js';
import { startJobWorker } from './modules/operations/job-worker.service.js';
import { startAmlWorker } from './modules/compliance/aml.service.js';
import { startPeriodicScreening } from './modules/compliance/screening.service.js';
import { startScreeningSync } from './modules/compliance/screening-sync.js';
import { startAlertMonitor } from './modules/operations/alert-monitor.service.js';

// La marca del proceso administrativo nunca vale para el API público (relaja exigencias de
// despliegue que solo no aplican al panel, que no factura).
if (process.env.APP_PROCESS_ROLE) {
  console.error('APP_PROCESS_ROLE no se admite en el API público.');
  process.exit(1);
}

platformMailMode(); // Rechazar correo simulado en producción antes de escuchar.
const app = createApp();

try {
  await assertDatabaseMigrations();
  await assertDatabaseSecurity();
} catch (error) {
  const message = error instanceof Error ? error.message : 'Error desconocido';
  console.error(`No se pudo verificar la seguridad de PostgreSQL: ${message}`);
  await closeDatabase();
  process.exit(1);
}

// Failure of the optional legal channel closes approvals, without taking down SaaS.
const evidenceCustodian = await startPublicEvidenceCustodian().catch(()=>{
  console.error(JSON.stringify({level:'error',event:'institution_evidence.unavailable'}));
  return null;
});
const server = app.listen(config.PORT, config.HOST, () => {
  console.log(`${config.APP_DISPLAY_NAME} API lista en http://${config.HOST}:${config.PORT}`);
});
const stopNotificationWorkers = startNotificationWorkers();
const stopCollectionGoalsWorker = startCollectionGoalsWorker();
const stopPortfolioAgingWorker = startPortfolioAgingWorker();
const stopCollectionCohortWorker = startCollectionCohortWorker();
const stopReportPortfolioCapture = startReportPortfolioCapture();
const stopPortfolioManagementWorker = startPortfolioManagementWorker();
const stopPortfolioRatesWorker = startPortfolioRatesWorker();
const stopJobWorker = startJobWorker();
const stopAlertMonitor = startAlertMonitor();
const stopAccountOperationsWorker = startAccountOperationsWorker();
const stopOperationalSnapshot = startOperationalSnapshot();
const screeningSync = startScreeningSync();
const periodicScreening = startPeriodicScreening();
const amlWorker = startAmlWorker();

async function runAuditRetention(): Promise<void> {
  const tasks = [
    ['auditoría', 'eventos vencidos', purgeExpiredAuditLogs],
    ['geolocalización', 'capturas vencidas', purgeExpiredGeolocationRecords],
    ['sesiones', 'registros vencidos', purgeExpiredAuthSessions],
    ['notificaciones', 'registros de entrega vencidos', runNotificationRetention]
  ] as const;
  for (const [scope, records, task] of tasks) {
    try {
      const deleted = await task();
      if (deleted > 0) {
        console.log(`Retención de ${scope}: ${deleted} ${records} eliminados.`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Error desconocido';
      console.error(`No se pudo ejecutar la retención de ${scope}: ${message}`);
    }
  }
}

const retentionLoop = startWorkerLoop({
  name: 'retention',
  intervalMs: 24 * 60 * 60 * 1000,
  run: runAuditRetention
});

server.requestTimeout = 30_000;
server.headersTimeout = 32_000;
server.keepAliveTimeout = 5_000;

let shuttingDown = false;

/**
 * Cierre ordenado.
 *
 * `server.close()` por sí solo espera a que se cierren **todas** las
 * conexiones, incluidas las que el navegador y el proxy de desarrollo
 * mantienen abiertas con keep-alive. Como esas no se cierran solas, el
 * proceso se quedaba vivo y quien lo hubiera lanzado —`tsx watch`, systemd,
 * un contenedor— acababa matándolo a la fuerza en bucle.
 *
 * Por eso se sueltan primero las conexiones ociosas, se da un margen corto
 * a las peticiones en curso y después se cierran también esas. El plazo
 * total queda por debajo del que espera cualquier supervisor razonable.
 */
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`Cerrando ${config.APP_DISPLAY_NAME} API (${signal})...`);
  // Primero se avisa a los trabajos: `clearInterval` impide la próxima pasada
  // pero no detiene la que ya recorre empresas, y esa seguía pidiéndole
  // consultas al pool después de cerrarlo.
  evidenceCustodian?.close();
  evidenceCustodian?.closeAllConnections();
  requestWorkerShutdown();
  // Cada `stop()` resuelve cuando la pasada en vuelo de ese trabajo termina
  // (el aviso de arriba hace que termine en cuanto acabe la empresa actual).
  // El pool se cierra después, no en medio de una transacción suya.
  const workersStopped = Promise.all([
    stopOperationalSnapshot(),
    retentionLoop.stop(),
    screeningSync.stop(),
    periodicScreening.stop(),
    amlWorker.stop(),
    stopNotificationWorkers(),
    stopCollectionGoalsWorker(),
    stopPortfolioAgingWorker(),
    stopReportPortfolioCapture(),
    stopCollectionCohortWorker(),
    stopPortfolioManagementWorker(),
    stopPortfolioRatesWorker(),
    stopJobWorker(),
    stopAccountOperationsWorker(),
    stopAlertMonitor()
  ]);

  // Última red: si algo se atasca, el proceso termina igualmente.
  const forceExit = setTimeout(() => {
    console.error('El cierre ordenado no terminó a tiempo; saliendo.');
    process.exit(1);
  }, 4_000);
  forceExit.unref();

  let closed = false;
  const finish = async () => {
    if (closed) return;
    closed = true;
    clearTimeout(forceExit);
    await workersStopped.catch(() => undefined);
    await closeDatabase().catch(() => undefined);
    process.exit(0);
  };

  server.close(() => void finish());
  // Las conexiones ociosas no tienen nada que terminar.
  server.closeIdleConnections();
  // Las que sí están sirviendo algo tienen un margen y después se cortan.
  const cutConnections = setTimeout(() => {
    server.closeAllConnections();
  }, 1_500);
  cutConnections.unref();
}

process.once('SIGTERM', () => void shutdown('SIGTERM'));
process.once('SIGINT', () => void shutdown('SIGINT'));

/**
 * Red de seguridad del proceso.
 *
 * Una promesa sin `catch` en cualquier rincón del código tumbaba el
 * servidor sin dejar rastro de dónde venía. Aquí se registra y el proceso
 * sigue: un fallo aislado no debe cortarle el servicio a toda la empresa.
 *
 * Una excepción no capturada es distinta: a partir de ahí el estado del
 * proceso es dudoso, así que se cierra de forma ordenada para que el
 * supervisor levante uno limpio. Lo que no se hace es seguir sirviendo
 * peticiones con un proceso en estado desconocido.
 */
process.on('unhandledRejection', (reason: unknown) => {
  const detail = reason instanceof Error
    ? `${reason.name}: ${reason.message}`
    : String(reason);
  console.error(`Promesa rechazada sin capturar: ${detail}`);
  if (reason instanceof Error && reason.stack) console.error(reason.stack);
});

process.on('uncaughtException', (error: Error) => {
  console.error(`Excepción no capturada: ${error.message}`);
  if (error.stack) console.error(error.stack);
  void shutdown('uncaughtException');
});
