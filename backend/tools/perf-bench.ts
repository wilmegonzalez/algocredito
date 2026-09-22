/**
 * Mide las pantallas y consultas pesadas ejecutando el código real de los
 * módulos —los mismos manejadores que sirven las rutas— contra una empresa
 * con volumen, y deja un archivo JSON comparable entre ejecuciones.
 *
 *   npm run bench:perf
 *
 * Necesita una empresa sembrada con `algocredito_perf_seed.sql`
 * (`outputs/algocredito-database`). Sin volumen el planificador siempre elige
 * recorrido secuencial y ninguna medición significa nada.
 *
 * Variables:
 *   APP_BENCH_DATABASE_URL   base a medir (o DATABASE_URL)
 *   APP_BENCH_TENANT         empresa; por defecto la última `perf-%`
 *   APP_BENCH_ITERATIONS     mediciones por escenario en serie (20)
 *   APP_BENCH_CONCURRENCY    clientes simultáneos en la fase concurrente (8)
 *   APP_BENCH_DURATION_MS    duración de la fase concurrente (10000)
 *   APP_BENCH_OUT            archivo JSON de salida (opcional)
 *
 * Cada escenario se mide en serie —p50, p95, p99 sobre N ejecuciones— y
 * después todos juntos bajo carga concurrente —peticiones por segundo y
 * percentiles— porque una consulta que sola tarda 5 ms y bajo carga 500 ms
 * tiene un problema de contención que la medición en serie no enseña.
 */
import { writeFileSync } from 'node:fs';
import { closeBench, discover, scenarios, withScope, type Fixture, type Scenario } from './perf-bench-scenarios.js';

const iterations = Number(process.env.APP_BENCH_ITERATIONS ?? 20);
const concurrency = Number(process.env.APP_BENCH_CONCURRENCY ?? 8);
const durationMs = Number(process.env.APP_BENCH_DURATION_MS ?? 10_000);

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, index)]!;
}

interface Measure { name: string; p50: number; p95: number; p99: number; max: number; error?: string; }

async function serial(fixture: Fixture): Promise<Measure[]> {
  const results: Measure[] = [];
  for (const scenario of scenarios) {
    const runs: number[] = [];
    let error: string | undefined;
    try {
      await scenario.run(fixture);
      for (let i = 0; i < iterations; i += 1) {
        const started = process.hrtime.bigint();
        await scenario.run(fixture);
        runs.push(Number(process.hrtime.bigint() - started) / 1e6);
      }
    } catch (failure) {
      error = (failure as Error).message;
    }
    runs.sort((a, b) => a - b);
    const measure: Measure = {
      name: scenario.name, p50: percentile(runs, 50), p95: percentile(runs, 95), p99: percentile(runs, 99), max: runs.at(-1) ?? 0, error
    };
    results.push(measure);
    console.log(
      error
        ? `${scenario.name.padEnd(40)} ERROR ${error}`
        : `${scenario.name.padEnd(40)} p50 ${measure.p50.toFixed(1).padStart(8)} ms  p95 ${measure.p95.toFixed(1).padStart(8)} ms  p99 ${measure.p99.toFixed(1).padStart(8)} ms`
    );
  }
  return results;
}

async function concurrent(fixture: Fixture, candidates: Scenario[]) {
  const latencies: number[] = [];
  let requests = 0;
  let errors = 0;
  const deadline = Date.now() + durationMs;
  const worker = async (offset: number) => {
    let index = offset;
    while (Date.now() < deadline) {
      const scenario = candidates[index % candidates.length]!;
      index += 1;
      const started = process.hrtime.bigint();
      try {
        await scenario.run(fixture);
        latencies.push(Number(process.hrtime.bigint() - started) / 1e6);
      } catch {
        errors += 1;
      }
      requests += 1;
    }
  };
  const started = Date.now();
  await Promise.all(Array.from({ length: concurrency }, (_, i) => worker(i)));
  const elapsed = (Date.now() - started) / 1000;
  latencies.sort((a, b) => a - b);
  return {
    concurrency, seconds: elapsed, requests, errors,
    requestsPerSecond: requests / elapsed,
    p50: percentile(latencies, 50), p95: percentile(latencies, 95), p99: percentile(latencies, 99)
  };
}

async function databaseStats(fixture: Fixture) {
  return withScope(fixture, async (client) => {
    const stats = await client.query(
      `SELECT numbackends AS connections, deadlocks, temp_files, temp_bytes,
              ROUND(100.0 * blks_hit / NULLIF(blks_hit + blks_read, 0), 2) AS cache_hit_percent
         FROM pg_stat_database WHERE datname = current_database()`
    );
    return stats.rows[0];
  });
}

const fixture = await discover();
console.log(`Empresa medida: ${fixture.tenantId}`);
const volume = await withScope(fixture, (client) => client.query(
  `SELECT (SELECT COUNT(*)::int FROM clients) AS clientes, (SELECT COUNT(*)::int FROM loans) AS prestamos,
          (SELECT COUNT(*)::int FROM installments) AS cuotas, (SELECT COUNT(*)::int FROM payments) AS pagos,
          (SELECT COUNT(*)::int FROM payment_allocations) AS distribuciones, (SELECT COUNT(*)::int FROM audit_logs) AS auditoria`
));
console.log('Volumen:', volume.rows[0]);
console.log(`\n=== En serie (${iterations} ejecuciones por escenario) ===`);
const serialResults = await serial(fixture);
const healthy = scenarios.filter((s) => !serialResults.find((r) => r.name === s.name)?.error);
const before = await databaseStats(fixture);
console.log(`\n=== Concurrente (${concurrency} clientes, ${durationMs} ms) ===`);
const load = await concurrent(fixture, healthy);
const after = await databaseStats(fixture);
console.log(`peticiones ${load.requests} (${load.errors} errores) · ${load.requestsPerSecond.toFixed(1)} req/s · p50 ${load.p50.toFixed(1)} ms · p95 ${load.p95.toFixed(1)} ms · p99 ${load.p99.toFixed(1)} ms`);
console.log(`cache hit ${after.cache_hit_percent}% · deadlocks +${after.deadlocks - before.deadlocks} · temp files +${after.temp_files - before.temp_files}`);

const report = {
  measuredAt: new Date().toISOString(), tenantId: fixture.tenantId, volume: volume.rows[0],
  iterations, serial: serialResults, concurrent: load, database: { before, after }
};
if (process.env.APP_BENCH_OUT) {
  writeFileSync(process.env.APP_BENCH_OUT, JSON.stringify(report, null, 2));
  console.log(`\nResultados en ${process.env.APP_BENCH_OUT}`);
}
await closeBench();
