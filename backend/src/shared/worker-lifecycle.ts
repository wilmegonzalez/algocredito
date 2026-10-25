import { isDatabaseUnavailable } from '../core/database/connection.js';
import { runWithWorkerContext } from './worker-context.js';
import { AsyncLocalStorage } from 'node:async_hooks';

export { runWithWorkerContext, currentWorkerContext, annotateWorkerContext, type WorkerContext } from './worker-context.js';

/** Telemetría de errores atendidos por empresa; nunca cambia el flujo del trabajo. */
const issueReporter = new AsyncLocalStorage<(error: unknown) => void>();

export function workerErrorCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string'
    && /^(?:[0-9A-Z]{5}|ECONNREFUSED|ECONNRESET|ETIMEDOUT)$/.test(code)
    ? code : 'WORKER_RUN_FAILED';
}

export function reportWorkerIssue(error: unknown): void {
  issueReporter.getStore()?.(error);
}

/**
 * Señal de apagado para los trabajos en segundo plano.
 *
 * Todos recorren las empresas una por una: leen la lista y hacen una consulta
 * por cada una. Al cerrar, `clearInterval` impide la **próxima** pasada pero no
 * detiene la que ya va por la mitad, así que el pool se cerraba mientras el
 * bucle seguía recorriendo empresas. Cada una restante fallaba con «Cannot use
 * a pool after calling end on the pool» y escribía su propia línea: cientos de
 * errores en cada reinicio, todos por lo mismo y ninguno real.
 *
 * La cancelación es cooperativa a propósito. Matar la consulta en curso podría
 * dejar un snapshot a medias; pedirle al bucle que no empiece la siguiente
 * empresa no rompe nada y termina en milisegundos.
 */

let cerrando = false;

/** La llama el apagado del servidor, antes de cerrar el pool. */
export function requestWorkerShutdown(): void {
  cerrando = true;
}

/** La consultan los bucles antes de pasar a la siguiente empresa. */
export function workersAreStopping(): boolean {
  return cerrando;
}

/**
 * Si el error es solo consecuencia del cierre.
 *
 * Durante el apagado, una consulta que ya iba camino del pool puede llegar
 * cuando este acaba de cerrarse. Eso no es un fallo del trabajo: es el orden
 * normal de las cosas, y anotarlo como error hace que un reinicio limpio
 * parezca un incidente.
 */
export function isShutdownNoise(error: unknown): boolean {
  if (!cerrando) return false;
  const mensaje = error instanceof Error ? error.message : String(error);
  return mensaje.includes('after calling end on the pool')
    || mensaje.includes('Cannot use a pool after')
    || mensaje.includes('Client was closed')
    || mensaje.includes('terminating connection');
}

/** Solo para las pruebas: devuelve el estado inicial. */
export function resetWorkerShutdownForTests(): void {
  cerrando = false;
}

/**
 * Bucle de un trabajo en segundo plano.
 *
 * Todos los trabajos del proceso corren igual: una pasada cada cierto tiempo
 * sobre las empresas activas. Lo que aquí se garantiza, y que cada uno tenía
 * que recordar por su cuenta:
 *
 * - Una pasada nunca se solapa con la anterior: la siguiente se programa
 *   cuando termina la actual, no a intervalo fijo desde el arranque.
 * - Ningún error escapa. La primera consulta de una pasada —la lista de
 *   empresas— salía fuera del `try` y, cuando el pool no conseguía abrir la
 *   conexión, el rechazo llegaba al proceso sin nadie que lo capturara.
 * - Si la base no está disponible (pool agotado, conexión que no llega,
 *   servidor reiniciando), la siguiente pasada espera más, hasta un tope,
 *   en vez de volver a pedir conexiones cada pocos segundos a un pool que ya
 *   no las tiene.
 * - Durante el cierre no arranca ninguna pasada, y `stop()` devuelve la que
 *   esté en vuelo para que el apagado la espere antes de cerrar el pool.
 * - Cada pasada corre bajo un contexto con el nombre del trabajo, que las
 *   transacciones lentas anotan en lugar del identificador de petición.
 */

export interface WorkerLoopOptions {
  name: string;
  intervalMs: number;
  run: () => Promise<void>;
  /** Primera pasada al arrancar (por defecto sí). */
  immediate?: boolean;
  /** Tope de la espera cuando la base no responde (por defecto 5 minutos). */
  maxBackoffMs?: number;
}

export interface WorkerLoopHealth {
  name: string;
  running: boolean;
  runs: number;
  failures: number;
  consecutiveFailures: number;
  lastRunStartedAt: string | null;
  lastRunCompletedAt: string | null;
  /** run resolvió sin incidencias reportadas; no sustituye resultados financieros. */
  lastSuccessfulRunAt: string | null;
  lastDurationMs: number | null;
  lastFailureAt: string | null;
  lastFailure: string | null;
  issues: number;
  lastIssueAt: string | null;
  lastIssueCode: string | null;
  nextRunInMs: number | null;
}

export interface WorkerLoop {
  /** Detiene el bucle; resuelve cuando la pasada en vuelo (si hay) termina. */
  stop(): Promise<void>;
  /** Fuerza una pasada ahora (o espera la que esté en vuelo). */
  runNow(): Promise<void>;
  health(): WorkerLoopHealth;
}

const loops = new Map<string, () => WorkerLoopHealth>();

/** Estado de todos los bucles del proceso, para el centro operativo. */
export function workerLoopsHealth(): WorkerLoopHealth[] {
  return [...loops.values()].map((health) => health());
}

export function startWorkerLoop(options: WorkerLoopOptions): WorkerLoop {
  const maxBackoffMs = options.maxBackoffMs ?? 5 * 60_000;
  let stopped = false;
  let timer: NodeJS.Timeout | null = null;
  let inFlight: Promise<void> | null = null;
  let nextDelayMs = options.intervalMs;
  let nextRunAt: number | null = null;
  const stats = {
    runs: 0, failures: 0, consecutiveFailures: 0,
    lastRunStartedAt: null as string | null, lastRunCompletedAt: null as string | null,
    lastSuccessfulRunAt: null as string | null, lastDurationMs: null as number | null,
    lastFailureAt: null as string | null, lastFailure: null as string | null,
    issues: 0, lastIssueAt: null as string | null, lastIssueCode: null as string | null
  };

  const schedule = (delayMs: number) => {
    if (stopped || cerrando) return;
    if (timer) clearTimeout(timer);
    nextRunAt = Date.now() + delayMs;
    timer = setTimeout(() => void tick(), delayMs);
    timer.unref();
  };

  const runOnce = async (): Promise<void> => {
    const started = performance.now();
    let hadIssue = false;
    stats.runs += 1;
    stats.lastRunStartedAt = new Date().toISOString();
    try {
      await issueReporter.run((error) => {
        hadIssue = true;
        stats.issues += 1;
        stats.lastIssueAt = new Date().toISOString();
        stats.lastIssueCode = workerErrorCode(error);
      }, () => runWithWorkerContext({ worker: options.name }, options.run));
      if (!hadIssue) stats.lastSuccessfulRunAt = new Date().toISOString();
      stats.consecutiveFailures = 0;
      nextDelayMs = options.intervalMs;
    } catch (error) {
      stats.failures += 1;
      stats.consecutiveFailures += 1;
      stats.lastFailureAt = new Date().toISOString();
      // Los errores PostgreSQL pueden contener valores de filas y SQL privado.
      // Se conserva un código acotado, nunca el texto recibido del driver.
      const message = workerErrorCode(error);
      stats.lastFailure = message;
      if (!isShutdownNoise(error)) {
        // La base no responde: se espera más antes de insistir. Otro error se
        // reintenta al ritmo normal; suele ser de una empresa concreta.
        if (isDatabaseUnavailable(error)) {
          nextDelayMs = Math.min(maxBackoffMs, Math.max(options.intervalMs, nextDelayMs) * 2);
        }
        console.error(JSON.stringify({
          level: 'error', event: 'worker.failed', worker: options.name, message,
          consecutiveFailures: stats.consecutiveFailures, nextRunInMs: stopped ? null : nextDelayMs
        }));
      }
    } finally {
      stats.lastDurationMs = Math.max(0, performance.now() - started);
      stats.lastRunCompletedAt = new Date().toISOString();
    }
  };

  const tick = async (): Promise<void> => {
    if (inFlight) return inFlight;
    if (stopped || cerrando) return;
    timer = null;
    nextRunAt = null;
    inFlight = runOnce().finally(() => { inFlight = null; });
    await inFlight;
    schedule(nextDelayMs);
  };

  const health = (): WorkerLoopHealth => ({
    name: options.name, running: inFlight !== null, ...stats,
    nextRunInMs: nextRunAt === null ? null : Math.max(0, nextRunAt - Date.now())
  });
  loops.set(options.name, health);

  if (options.immediate ?? true) void tick();
  else schedule(options.intervalMs);

  return {
    async stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
      nextRunAt = null;
      loops.delete(options.name);
      if (inFlight) await inFlight;
    },
    runNow: () => tick(),
    health
  };
}
