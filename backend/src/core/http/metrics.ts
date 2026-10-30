import { monitorEventLoopDelay, type IntervalHistogram } from 'node:perf_hooks';
import type { NextFunction, Request, Response } from 'express';
import { databaseConnectionHealth } from '../database/connection.js';

/**
 * Métricas del proceso, en memoria y acotadas.
 *
 * No hay plataforma externa: lo que hace falta para saber si el servicio se
 * degrada —latencia por ruta, tasa de errores, peticiones en curso, uso del
 * pool, retardo del bucle de eventos, memoria— se lleva aquí y se lee por
 * `GET /api/operations/metrics`. Todo es por proceso: con varias instancias
 * cada una responde por sí misma, y quien las agregue lo hace fuera.
 *
 * Las latencias se guardan en una reserva de tamaño fijo por ruta (las
 * últimas N muestras), así que la memoria no crece con el tráfico; los
 * percentiles son de esa ventana reciente, no de toda la vida del proceso.
 */
const RESERVOIR = 512;
const MAX_ROUTES = 200;

interface RouteStats {
  count: number;
  errors: number;
  samples: number[];
  cursor: number;
}

const routes = new Map<string, RouteStats>();
const totals = { count: 0, errors: 0, byClass: { '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0 } as Record<string, number> };
let active = 0;
let peakActive = 0;
let slowTransactions = 0;
const startedAt = Date.now();
let eventLoop: IntervalHistogram | null = null;

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))]!;
}

/** La ruta como la declaró Express (`/loans/:id`), no la URL con datos. */
function routeKey(req: Request): string {
  const pattern = (req.route as { path?: string } | undefined)?.path;
  const base = req.baseUrl ?? '';
  return `${req.method} ${pattern ? `${base}${pattern}` : `${base}${req.path.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, ':id')}`}`;
}

export function recordSlowTransaction(): void {
  slowTransactions += 1;
}

export function startEventLoopMonitor(): void {
  if (eventLoop) return;
  eventLoop = monitorEventLoopDelay({ resolution: 20 });
  eventLoop.enable();
}

export function metricsMiddleware(req: Request, res: Response, next: NextFunction): void {
  active += 1;
  peakActive = Math.max(peakActive, active);
  const started = process.hrtime.bigint();
  let completed = false;
  const finish = () => {
    if (completed) return;
    completed = true;
    active -= 1;
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    const status = res.writableFinished ? res.statusCode : 499;
    const klass = `${Math.floor(status / 100)}xx`;
    totals.count += 1;
    totals.byClass[klass] = (totals.byClass[klass] ?? 0) + 1;
    if (status >= 500) totals.errors += 1;
    const key = routeKey(req);
    let stats = routes.get(key);
    if (!stats) {
      if (routes.size >= MAX_ROUTES) return;
      stats = { count: 0, errors: 0, samples: [], cursor: 0 };
      routes.set(key, stats);
    }
    stats.count += 1;
    if (status >= 500) stats.errors += 1;
    if (stats.samples.length < RESERVOIR) stats.samples.push(ms);
    else { stats.samples[stats.cursor] = ms; stats.cursor = (stats.cursor + 1) % RESERVOIR; }
  };
  res.once('finish', finish);
  res.once('close', finish);
  next();
}

export function metricsSnapshot() {
  const memory = process.memoryUsage();
  const pool = databaseConnectionHealth();
  const uptimeSeconds = (Date.now() - startedAt) / 1000;
  const perRoute = [...routes.entries()]
    .map(([route, stats]) => {
      const sorted = [...stats.samples].sort((a, b) => a - b);
      return {
        route, count: stats.count, errors: stats.errors,
        p50: Number(percentile(sorted, 50).toFixed(1)),
        p95: Number(percentile(sorted, 95).toFixed(1)),
        p99: Number(percentile(sorted, 99).toFixed(1))
      };
    })
    .sort((a, b) => b.p95 - a.p95);
  const allSamples = [...routes.values()].flatMap((stats) => stats.samples).sort((a, b) => a - b);
  return {
    process: {
      uptimeSeconds: Math.round(uptimeSeconds),
      rssMb: Math.round(memory.rss / 1024 / 1024),
      heapUsedMb: Math.round(memory.heapUsed / 1024 / 1024),
      heapTotalMb: Math.round(memory.heapTotal / 1024 / 1024),
      externalMb: Math.round(memory.external / 1024 / 1024),
      cpuMicroseconds: process.cpuUsage()
    },
    eventLoop: eventLoop
      ? {
          p50Ms: Number((eventLoop.percentile(50) / 1e6).toFixed(2)),
          p99Ms: Number((eventLoop.percentile(99) / 1e6).toFixed(2)),
          maxMs: Number((eventLoop.max / 1e6).toFixed(2))
        }
      : null,
    http: {
      total: totals.count,
      errors5xx: totals.errors,
      errorRate: totals.count ? Number((totals.errors / totals.count).toFixed(4)) : 0,
      byStatusClass: totals.byClass,
      active,
      peakActive,
      requestsPerSecondSinceStart: Number((totals.count / Math.max(1, uptimeSeconds)).toFixed(2)),
      recent: {
        p50Ms: Number(percentile(allSamples, 50).toFixed(1)),
        p95Ms: Number(percentile(allSamples, 95).toFixed(1)),
        p99Ms: Number(percentile(allSamples, 99).toFixed(1))
      },
      routes: perRoute
    },
    database: {
      admission: pool.admission,
      timings: pool.timings,
      pool: {
        total: pool.totalConnections,
        idle: pool.idleConnections,
        waiting: pool.waitingRequests,
        peakWaiting: pool.peakWaitingRequests,
        peakConnections: pool.peakConnections,
        idleClientFailures: pool.idleClientFailures,
        lastIdleClientFailureAt: pool.lastIdleClientFailureAt
      },
      slowTransactions
    }
  };
}
