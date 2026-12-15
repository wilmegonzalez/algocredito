import { canReadClientPersonalData, currentClientActor, resolveClientScope } from '../security/client-access.js';
import pg from 'pg';
import { config } from '../config/environment.js';
import { assertTenantMatchesDeployment } from '../config/deployment.js';
import { currentBranchContext } from './branch-request-context.js';
import { currentRequestContext } from '../http/request-context.js';
import { recordSlowTransaction } from '../http/metrics.js';
import { currentWorkerContext } from '../../shared/worker-context.js';
import { FairDatabaseAdmission } from './admission.js';
import { databaseTimings, observeDatabaseDuration } from './timing.js';

const { Pool } = pg;

/**
 * Una fecha de negocio es «AAAA-MM-DD», nunca un instante.
 *
 * Sin esto, pg convierte cada columna `date` en un `Date` a medianoche local,
 * y el código que la vuelve a escribir en SQL con `String(valor).slice(0, 10)`
 * obtiene «Fri Sep 11»: PostgreSQL lo rechaza y la operación entera se
 * deshace. Ocurrió en la confirmación de entregas de fondo, el despacho y la
 * recepción de traspasos, la resolución contable y las excepciones de límite.
 * Las columnas que ya se leían con `::text` no cambian; las demás dejan de
 * depender de la zona horaria del proceso. Los `timestamptz` no se tocan.
 */
export const POSTGRES_DATE_OID = 1082;
pg.types.setTypeParser(POSTGRES_DATE_OID, (value: string) => value);

export const pool = new Pool({
  connectionString: config.DATABASE_URL,
  max: config.DB_POOL_MAX,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: config.DB_CONNECTION_TIMEOUT_MS,
  statement_timeout: config.DB_STATEMENT_TIMEOUT_MS,
  // Los fija el cliente al conectar, igual que statement_timeout: viajan
  // con la aplicación y no dependen de tocar postgresql.conf.
  lock_timeout: config.DB_LOCK_TIMEOUT_MS || undefined,
  idle_in_transaction_session_timeout: config.DB_IDLE_IN_TRANSACTION_TIMEOUT_MS || undefined,
  application_name: config.APP_SLUG,
  // `work_mem` es por operación de ordenación o hash, y con el valor por
  // defecto del servidor (4 MB) la cartera vencida y los reportes ordenaban
  // en disco. Va como parámetro de arranque de la conexión (`options`), no
  // como un `SET` enviado desde el evento `connect`: el pool entrega el
  // cliente a quien lo pidió en el mismo instante en que emite `connect`, y
  // un `SET` lanzado ahí se solapaba con la primera consulta del solicitante
  // sobre el mismo cliente (aviso de `pg`: «client.query() when the client
  // is already executing a query», que desaparece en pg@9).
  options: config.DB_WORK_MEM_MB > 0 ? `-c work_mem=${config.DB_WORK_MEM_MB}MB` : undefined,
  ssl: config.DB_SSL === 'require'
    ? { rejectUnauthorized: config.DB_SSL_REJECT_UNAUTHORIZED }
    : undefined
});

const admissionMax = Math.min(config.DB_POOL_MAX, config.DB_ADMISSION_MAX_ACTIVE ?? config.DB_POOL_MAX);
const admission = new FairDatabaseAdmission({
  active: admissionMax, perTenant: Math.min(admissionMax, config.DB_ADMISSION_MAX_PER_TENANT),
  queued: config.DB_ADMISSION_MAX_QUEUED, queuedPerTenant: config.DB_ADMISSION_MAX_QUEUED_PER_TENANT,
  waitMs: config.DB_ADMISSION_WAIT_MS
});

/**
 * Un cliente ocioso puede fallar sin que nadie lo esté usando: PostgreSQL se
 * reinicia, un failover corta la conexión, un cortafuegos la cierra por
 * inactividad. El pool emite entonces `error`, y en Node un `EventEmitter`
 * que emite `error` **sin escucha lanza una excepción no capturada y tumba
 * el proceso**.
 *
 * Es decir: sin esto, que la base deje de responder un instante no
 * degradaba el servicio, lo mataba. El pool ya sabe descartar el cliente
 * roto y abrir otro en la siguiente consulta; aquí solo hay que dejar
 * constancia y no morir.
 */
let idleClientFailures = 0;
let lastIdleClientFailureAt: string | null = null;
let peakWaitingRequests = 0;
let peakConnections = 0;
pool.on('acquire', () => { peakConnections = Math.max(peakConnections, pool.totalCount); });

pool.on('error', (error: Error) => {
  idleClientFailures += 1;
  lastIdleClientFailureAt = new Date().toISOString();
  console.error(
    `Conexión ociosa de PostgreSQL perdida (${idleClientFailures}): ${error.message}`
  );
});

/** Salud del pool, para el centro operativo y el checklist de producción. */
export function databaseConnectionHealth(): {
  idleClientFailures: number;
  lastIdleClientFailureAt: string | null;
  totalConnections: number;
  idleConnections: number;
  waitingRequests: number;
  peakWaitingRequests: number;
  peakConnections: number;
  admission: ReturnType<FairDatabaseAdmission['snapshot']> & { enabled: boolean };
  timings: ReturnType<typeof databaseTimings>;
} {
  return {
    idleClientFailures,
    lastIdleClientFailureAt,
    totalConnections: pool.totalCount,
    idleConnections: pool.idleCount,
    waitingRequests: pool.waitingCount,
    peakWaitingRequests,
    peakConnections,
    admission: { enabled: config.DB_ADMISSION_ENABLED, ...admission.snapshot() },
    timings: databaseTimings()
  };
}

/**
 * Códigos que significan "la base no está disponible ahora mismo", frente a
 * "esta consulta es inválida". La diferencia importa: lo primero se
 * reintenta, lo segundo no.
 */
const UNAVAILABLE_CODES = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EHOSTUNREACH',
  'ETIMEDOUT', 'EPIPE',
  '08000', '08003', '08006', '08001', '08004', // clase 08: conexión
  '57P01', '57P02', '57P03', // apagado o reinicio del servidor
  '53300', '53400' // sin conexiones o recursos disponibles
]);

export function isDatabaseUnavailable(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as { code?: string; message?: string };
  if (candidate.code && UNAVAILABLE_CODES.has(candidate.code)) return true;
  // `pg` agota el tiempo de espera del pool con un mensaje, sin código: la
  // cola del pool (`timeout exceeded…`) o una conexión nueva que no llega a
  // estar lista a tiempo (`Connection terminated due to connection timeout`).
  return candidate.message === 'timeout exceeded when trying to connect'
    || candidate.message === 'Connection terminated due to connection timeout';
}

/**
 * Toma un cliente del pool con su error escuchado.
 *
 * Mientras un cliente está prestado, el pool le quita su escucha de `error`
 * (la vuelve a poner al devolverlo). Si en ese intervalo la conexión muere
 * por fuera —`pg_terminate_backend`, un failover, el propio
 * `idle_in_transaction_session_timeout`—, `pg` emite `error` en un
 * `EventEmitter` sin escucha y el proceso entero cae con «Connection
 * terminated unexpectedly», aunque la consulta en curso ya hubiera recibido
 * su propio error y estuviera capturada. Aquí se escucha durante el
 * préstamo y, al devolverlo, se marca el cliente para que el pool lo
 * destruya en vez de entregarlo a la siguiente petición.
 *
 * Todo préstamo directo del pool pasa por aquí; `withTenant` también.
 */
export async function acquireClient(tenantId?: string): Promise<pg.PoolClient> {
  // Tenant comes only from the server's withTenant/worker context, never a header.
  const lease = config.DB_ADMISSION_ENABLED
    ? await admission.acquire(tenantId ?? currentWorkerContext()?.tenantId ?? '__system__', currentRequestContext()?.abortSignal)
    : null;
  const started = performance.now();
  let client: pg.PoolClient;
  try {
    const pending = pool.connect();
    peakWaitingRequests = Math.max(peakWaitingRequests, pool.waitingCount);
    client = await pending;
    observeDatabaseDuration('poolAcquire', performance.now() - started);
  } catch (error) {
    observeDatabaseDuration('poolAcquire', performance.now() - started, true);
    lease?.release();
    throw error;
  }
  let failure: Error | undefined;
  const onError = (error: Error) => {
    failure = error;
  };
  client.on('error', onError);
  const release = client.release.bind(client);
  client.release = (error?: Error | boolean) => {
    client.removeListener('error', onError);
    try { release(error || failure); } finally { lease?.release(); }
  };
  return client;
}

export async function withTenant<T>(
  tenantId: string,
  work: (client: pg.PoolClient) => Promise<T>,
  options?: { readOnlySnapshot?: boolean }
): Promise<T> {
  assertTenantMatchesDeployment(config.DEPLOYMENT, tenantId);
  const requested = performance.now();
  const client = await acquireClient(tenantId);
  const connectWaitMs = performance.now() - requested;
  const transactionStarted = performance.now();
  let failed = false;
  let broken: Error | undefined;
  try {
    return await runTenantTransaction(client, tenantId, work, connectWaitMs, options);
  } catch (error) {
    failed = true;
    // Si la conexión se rompió, el cliente no puede reutilizarse: se
    // devuelve al pool marcado para que lo destruya en vez de entregárselo
    // a la siguiente petición con una transacción a medias.
    if (isDatabaseUnavailable(error)) {
      broken = error instanceof Error ? error : new Error('Conexión perdida');
    }
    throw error;
  } finally {
    observeDatabaseDuration('transaction', performance.now() - transactionStarted, failed);
    client.release(broken);
  }
}

export async function runTenantTransaction<T>(
  client: Pick<pg.PoolClient, 'query'>,
  tenantId: string,
  work: (client: pg.PoolClient) => Promise<T>,
  connectWaitMs = 0,
  options?: { readOnlySnapshot?: boolean }
): Promise<T> {
  assertTenantMatchesDeployment(config.DEPLOYMENT, tenantId);
  // Opt-in de lecturas compuestas: el snapshot comienza antes de set_config.
  // Las operaciones existentes conservan exactamente BEGIN y su aislamiento.
  await client.query(options?.readOnlySnapshot
    ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'
    : 'BEGIN');
  try {
    const branchContext = currentBranchContext();
    const actor = currentClientActor();
    const selectedBranchIds = branchContext?.branchId
      ? [branchContext.branchId]
      : branchContext?.allowedBranchIds ?? [];
    // Todo el contexto de la transacción en una sola ida a la base: empresa y
    // alcance de sucursal. Eran dos sentencias en cada transacción.
    await client.query(
      `SELECT
         set_config('app.tenant_id', $1, true),
         set_config('app.branch_scope_enabled', $2, true),
         set_config('app.branch_all', $3, true),
         set_config('app.branch_ids', $4, true),
         set_config('app.request_mobile_write', $5, true),
         set_config('app.client_scope', $6, true),
         set_config('app.client_actor', $7, true),
         set_config('app.client_scope_branches', $8, true),
         set_config('app.client_read_personal', $9, true)`,
      [
        tenantId,
        branchContext ? 'true' : 'false',
        branchContext?.mode === 'ALL' ? 'true' : 'false',
        selectedBranchIds.join(','),
        currentRequestContext()?.mobileWrite ? 'true' : 'false',
        actor ? (actor.tenantId === tenantId ? resolveClientScope(actor.permissions, actor.assignedPortfolioScope) : 'none') : '',
        actor?.userId ?? '',
        branchContext?.allowedBranchIds.join(',') ?? '',
        actor && !canReadClientPersonalData(actor.permissions) ? 'false' : 'true'
      ]
    );
    const started = performance.now();
    // Cuánto del tiempo se fue en la base y cuánto en Node: el cliente que
    // recibe el trabajo suma la duración de cada sentencia que espera. Es el
    // mismo objeto (prototipo), no una copia: `release` y el estado interno
    // de `pg` siguen siendo los del cliente real.
    const timing = { sqlMs: 0, statements: 0 };
    const timed = Object.create(client, {
      query: {
        value: async function query(this: pg.PoolClient, ...args: unknown[]) {
          const at = performance.now();
          timing.statements += 1;
          try {
            return await (client.query as (...a: unknown[]) => Promise<unknown>).apply(client, args);
          } finally {
            const elapsed = performance.now() - at;
            timing.sqlMs += elapsed;
            observeDatabaseDuration('sql', elapsed);
          }
        }
      }
    }) as pg.PoolClient;
    const result = await work(timed);
    await client.query('COMMIT');
    const elapsed = performance.now() - started;
    if (elapsed >= config.DB_SLOW_TRANSACTION_MS) {
      // Duración, petición o trabajo y empresa: suficiente para encontrar la
      // pantalla en pg_stat_statements y en el registro; sin datos de negocio.
      // `sqlMs` incluye la espera de cerrojos (PostgreSQL no la separa aquí;
      // `lock_timeout` la acota); el resto es lógica de Node o espera de red.
      recordSlowTransaction();
      const request = currentRequestContext();
      const worker = currentWorkerContext();
      console.warn(JSON.stringify({
        level: 'warn', event: 'db.slow_transaction', durationMs: Math.round(elapsed),
        connectWaitMs: Math.round(connectWaitMs), sqlMs: Math.round(timing.sqlMs),
        nodeMs: Math.round(Math.max(0, elapsed - timing.sqlMs)), statements: timing.statements,
        tenantId, requestId: request?.requestId ?? null,
        worker: worker?.worker ?? null, operation: worker?.operation ?? null,
        pool: { total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount }
      }));
    }
    return result;
  } catch (error) {
    // El `ROLLBACK` puede fallar por sí mismo si la conexión ya se cayó. Si
    // se dejara propagar, sustituiría al error real —la violación de una
    // restricción, una regla de negocio— por un "connection terminated", y
    // se perdería el motivo verdadero del fallo.
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      const detail = rollbackError instanceof Error
        ? rollbackError.message
        : 'error desconocido';
      console.error(`No se pudo revertir la transacción: ${detail}`);
    }
    throw error;
  }
}

export async function closeDatabase(): Promise<void> {
  await pool.end();
}
