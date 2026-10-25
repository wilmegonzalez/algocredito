import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import test from 'node:test';
import { closeDatabase, pool, withTenant } from '../src/core/database/connection.js';
import { config } from '../src/core/config/environment.js';
import { LIVE_LOAN_STATUSES_SQL } from '../src/shared/loan-status.js';
import { processNotificationOutbox } from '../src/modules/notifications/notification-worker.service.js';
import { processQueues as runPortfolioManagementPass } from '../src/modules/portfolio-management/portfolio-management-worker.service.js';
import {
  requestWorkerShutdown,
  resetWorkerShutdownForTests,
  startWorkerLoop,
  workersAreStopping
} from '../src/shared/worker-lifecycle.js';

/**
 * Estabilidad de los trabajos en segundo plano contra PostgreSQL real.
 *
 * Usa el pool de la aplicación (no uno propio) porque lo que se comprueba es
 * precisamente cómo lo usan los trabajos: que ninguna conexión reciba dos
 * consultas a la vez, que todas vuelvan al pool después de un error, que el
 * outbox se procese por lotes en tiempos razonables, que tráfico y trabajos
 * a la vez no agoten el pool y que el cierre espere a la pasada en vuelo.
 *
 * Corre con RUN_POSTGRES_TESTS=1 y DATABASE_URL apuntando a la base de
 * pruebas (la sembrada con `algocredito_perf_seed.sql` da volumen real).
 */
const enabled = process.env.RUN_POSTGRES_TESTS === '1';

// `pg` avisa una sola vez por proceso cuando una consulta se encola sobre un
// cliente que ya está ejecutando otra. Se escucha desde el principio.
const warnings: string[] = [];
process.on('warning', (warning) => {
  if (warning.name === 'DeprecationWarning') warnings.push(warning.message);
});
const unhandled: unknown[] = [];
process.on('unhandledRejection', (reason) => { unhandled.push(reason); });
const uncaught: string[] = [];
process.on('uncaughtException', (error) => { uncaught.push(error.message); });

const silenceErrors = () => {
  const original = console.error;
  console.error = () => undefined;
  return () => { console.error = original; };
};

async function anyActiveTenant(): Promise<string> {
  const result = await pool.query<{ id: string }>(
    `SELECT organization.id FROM organizations organization
     WHERE organization.is_active = true
     ORDER BY (SELECT count(*) FROM memberships m WHERE m.tenant_id = organization.id) DESC
     LIMIT 1`
  );
  assert.ok(result.rows[0], 'hace falta al menos una empresa activa en la base de pruebas');
  return result.rows[0].id;
}

function poolSnapshot() {
  return { total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount };
}

test('PostgreSQL: los trabajos en segundo plano son estables bajo carga y fallos', { skip: !enabled }, async (t) => {
  resetWorkerShutdownForTests();
  const tenantId = await anyActiveTenant();

  await t.test('conexiones nuevas en paralelo no encolan consultas sobre el mismo cliente', async () => {
    // Al arrancar, la comprobación de migraciones lanza decenas de consultas
    // a la vez sobre un pool vacío: cada una abre su conexión. Antes, el
    // `SET work_mem` del evento `connect` se solapaba con la primera de
    // ellas en el mismo cliente.
    const results = await Promise.all(
      Array.from({ length: 12 }, (_, i) => pool.query<{ n: number; work_mem: string }>(
        `SELECT $1::int AS n, current_setting('work_mem') AS work_mem`, [i]
      ))
    );
    assert.equal(results.length, 12);
    if (config.DB_WORK_MEM_MB > 0) {
      for (const result of results) assert.equal(result.rows[0]!.work_mem, `${config.DB_WORK_MEM_MB}MB`);
    }
  });

  await t.test('un cliente vuelve al pool después de un error de negocio y de una conexión rota', async () => {
    const restore = silenceErrors();
    try {
      const before = poolSnapshot();
      await assert.rejects(
        withTenant(tenantId, async (client) => {
          await client.query('SELECT 1');
          throw new Error('fallo de negocio');
        }),
        /fallo de negocio/
      );
      await assert.rejects(
        withTenant(tenantId, async (client) => {
          await client.query('SELECT no_existe_esta_columna FROM organizations');
        })
      );
      // La conexión muere debajo de la transacción: el pool debe descartar
      // ese cliente, no devolverlo a la siguiente petición.
      await assert.rejects(
        withTenant(tenantId, async (client) => {
          await client.query('SELECT pg_terminate_backend(pg_backend_pid())');
        })
      );
      await sleep(50);
      // Y la conexión muerta no llegó al proceso como excepción no capturada.
      assert.deepEqual(uncaught, []);
      const after = poolSnapshot();
      assert.equal(after.waiting, 0);
      assert.equal(after.idle, after.total, 'todos los clientes deben estar ociosos: ninguno quedó fuera del pool');
      assert.ok(after.total <= Math.max(before.total, 1) + 1);
      // Y el pool sigue sirviendo.
      const ok = await withTenant(tenantId, (client) => client.query('SELECT 1 AS ok'));
      assert.equal(ok.rows[0].ok, 1);
    } finally {
      restore();
    }
  });

  await t.test('un error de la base dentro de un trabajo queda capturado y anotado, sin rechazo suelto', async () => {
    const restore = silenceErrors();
    try {
      const loop = startWorkerLoop({
        name: 'test-db-failure',
        intervalMs: 60_000,
        run: () => withTenant(tenantId, async (client) => {
          await client.query('SET LOCAL statement_timeout = 50');
          await client.query('SELECT pg_sleep(1)');
        })
      });
      await loop.runNow();
      const health = loop.health();
      await loop.stop();
      assert.equal(health.failures, 1);
      assert.equal(health.lastFailure, '57014'); // Stable SQLSTATE; never log SQL values.
      assert.equal(health.lastSuccessfulRunAt, null);
      await sleep(20);
      assert.deepEqual(unhandled, []);
      assert.equal(pool.idleCount, pool.totalCount);
    } finally {
      restore();
    }
  });

  await t.test('el outbox de notificaciones se procesa por lotes en tiempo acotado', async () => {
    const pending = await pool.query<{ n: string }>(
      // Fuera de contexto de empresa la RLS no muestra el outbox; se cuenta
      // dentro de cada empresa activa.
      `SELECT count(*)::text AS n FROM organizations WHERE is_active = true`
    );
    const tenants = Number(pending.rows[0]!.n);
    const durations: number[] = [];
    let processed = 0;
    for (let pass = 0; pass < 3; pass += 1) {
      const started = performance.now();
      processed += await processNotificationOutbox();
      durations.push(performance.now() - started);
    }
    // Una pasada recorre todas las empresas activas y procesa como mucho 30
    // hechos por empresa. Muy por debajo de `statement_timeout` (15 s) por
    // sentencia, y del intervalo de despacho por pasada completa.
    for (const ms of durations) {
      assert.ok(ms < 10_000, `una pasada del outbox tardó ${Math.round(ms)} ms con ${tenants} empresas`);
    }
    assert.equal(pool.waitingCount, 0);
    assert.equal(pool.idleCount, pool.totalCount);
    t.diagnostic(`outbox: ${processed} hechos en 3 pasadas sobre ${tenants} empresas; ${durations.map((d) => Math.round(d)).join('/')} ms`);
  });

  await t.test('tráfico HTTP simulado y trabajos a la vez no agotan el pool', async () => {
    // 16 lectores concurrentes (lo que hace el panel al abrirse) más los dos
    // trabajos más frecuentes en pasadas continuas. Cabe en un pool de 20:
    // nadie debe esperar conexión y ninguna transacción debe romperse.
    const clients = 16;
    const durationMs = 3_000;
    const deadline = Date.now() + durationMs;
    let requests = 0;
    let failures = 0;
    let firstFailure: string | null = null;
    let maxWaiting = 0;
    let maxTotal = 0;
    const sampler = setInterval(() => {
      maxWaiting = Math.max(maxWaiting, pool.waitingCount);
      maxTotal = Math.max(maxTotal, pool.totalCount);
    }, 20);
    const reader = async () => {
      while (Date.now() < deadline) {
        try {
          await withTenant(tenantId, async (client) => {
            await client.query(
              `SELECT count(*) FROM loans WHERE tenant_id = $1 AND status IN (${LIVE_LOAN_STATUSES_SQL})`, [tenantId]
            );
            await client.query(`SELECT id FROM clients WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 20`, [tenantId]);
          });
          requests += 1;
        } catch (error) {
          failures += 1;
          firstFailure ??= error instanceof Error ? error.message : String(error);
        }
      }
    };
    const worker = async (run: () => Promise<unknown>) => {
      while (Date.now() < deadline) {
        try { await run(); } catch (error) {
          failures += 1;
          firstFailure ??= error instanceof Error ? error.message : String(error);
        }
        await sleep(50);
      }
    };
    await Promise.all([
      ...Array.from({ length: clients }, reader),
      worker(processNotificationOutbox),
      worker(runPortfolioManagementPass)
    ]);
    clearInterval(sampler);
    await sleep(50);
    t.diagnostic(`carga: ${requests} transacciones en ${durationMs} ms; pool máximo ${maxTotal}/${config.DB_POOL_MAX}, espera máxima ${maxWaiting}`);
    assert.equal(failures, 0, `fallos: ${failures}; primero: ${firstFailure}`);
    assert.ok(requests > clients * 5, `se esperaba tráfico real, hubo ${requests} transacciones`);
    assert.equal(maxWaiting, 0, 'ninguna transacción debió esperar conexión');
    assert.ok(maxTotal <= config.DB_POOL_MAX);
    assert.equal(pool.idleCount, pool.totalCount);
  });

  await t.test('el cierre espera a la pasada en vuelo antes de cerrar el pool', async () => {
    let iterations = 0;
    let finishedCleanly = false;
    const loop = startWorkerLoop({
      name: 'test-graceful',
      intervalMs: 10,
      run: async () => {
        // Simula el recorrido de empresas: una transacción corta por vuelta,
        // mirando la señal de cierre entre una y otra.
        for (let i = 0; i < 50; i += 1) {
          if (workersAreStopping()) break;
          await withTenant(tenantId, (client) => client.query('SELECT pg_sleep(0.05)'));
          iterations += 1;
        }
        finishedCleanly = true;
      }
    });
    await sleep(120);
    assert.equal(loop.health().running, true);
    requestWorkerShutdown();
    const stopping = loop.stop();
    await stopping;
    assert.equal(finishedCleanly, true);
    assert.ok(iterations >= 1 && iterations < 50, `el bucle debió cortarse por el cierre: ${iterations} vueltas`);
    assert.equal(pool.idleCount, pool.totalCount);
    // Con la pasada terminada, cerrar el pool no encuentra nada en vuelo.
    await closeDatabase();
    resetWorkerShutdownForTests();
  });

  await t.test('ningún cliente recibió consultas concurrentes y no hubo rechazos sueltos', async () => {
    await sleep(20);
    assert.deepEqual(warnings.filter((w) => w.includes('already executing')), []);
    assert.deepEqual(unhandled, []);
    assert.deepEqual(uncaught, []);
  });
});
