/**
 * Carga HTTP real contra el backend: inicio de sesión de verdad (contraseña,
 * DPoP ES256, nonce), rutas reales con toda la cadena de middleware, y cobros
 * concurrentes que cambian datos.
 *
 *   npm run bench:http
 *
 * Levanta la aplicación en el mismo proceso (sin trabajos de fondo) sobre un
 * puerto libre y la ataca con `fetch`. Mide por escenario p50/p95/p99,
 * peticiones por segundo, consultas SQL por petición, retardo del bucle de
 * eventos, memoria y uso del pool. Al final comprueba la integridad del
 * préstamo cobrado a la vez desde varias conexiones.
 *
 * Necesita una empresa sembrada con `algocredito_perf_seed.sql`. Toma su
 * propietario, le fija una contraseña conocida (solo en empresas `perf-%`) y
 * entra con ella.
 *
 * Variables: APP_BENCH_TENANT, APP_BENCH_CONCURRENCY (16),
 * APP_BENCH_DURATION_MS (8000 por fase), APP_BENCH_OUT (JSON).
 */
import { createHash, createSign, generateKeyPairSync, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import type { AddressInfo } from 'node:net';
import bcrypt from 'bcryptjs';
import pg from 'pg';
import { createApp } from '../src/app.js';
import { closeDatabase, pool } from '../src/core/database/database.js';

const concurrency = Number(process.env.APP_BENCH_CONCURRENCY ?? 16);
const phaseMs = Number(process.env.APP_BENCH_DURATION_MS ?? 8000);
const PASSWORD = 'Bench-Password-2026!';

// ---------------------------------------------------------------------------
// Consultas por petición: se cuentan envolviendo `query` del cliente de pg.
// ---------------------------------------------------------------------------
let sqlCounter = 0;
const originalQuery = pg.Client.prototype.query;
(pg.Client.prototype as any).query = function counted(this: pg.Client, ...args: unknown[]) {
  sqlCounter += 1;
  return (originalQuery as any).apply(this, args);
};

// ---------------------------------------------------------------------------
// Cliente DPoP: clave ES256, prueba por petición con htm/htu/ath/nonce.
// ---------------------------------------------------------------------------
const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const publicJwk = publicKey.export({ format: 'jwk' }) as { kty: string; crv: string; x: string; y: string };
const jwk = { kty: 'EC', crv: 'P-256', x: publicJwk.x, y: publicJwk.y };

function base64url(value: string | Buffer): string {
  return Buffer.from(value).toString('base64url');
}

function dpopProof(method: string, uri: string, accessToken?: string, nonce?: string): string {
  const header = base64url(JSON.stringify({ typ: 'dpop+jwt', alg: 'ES256', jwk }));
  const payload: Record<string, unknown> = {
    jti: randomUUID(), htm: method.toUpperCase(), htu: uri, iat: Math.floor(Date.now() / 1000)
  };
  if (accessToken) payload.ath = base64url(createHash('sha256').update(accessToken).digest());
  if (nonce) payload.nonce = nonce;
  const body = base64url(JSON.stringify(payload));
  const signature = createSign('sha256').update(`${header}.${body}`).sign({ key: privateKey, dsaEncoding: 'ieee-p1363' });
  return `${header}.${body}.${base64url(signature)}`;
}

interface Session { accessToken: string; nonce: string; }

async function login(base: string, identifier: string): Promise<Session> {
  const uri = `${base}/api/auth/login`;
  const response = await fetch(uri, {
    method: 'POST',
    headers: { 'content-type': 'application/json', DPoP: dpopProof('POST', uri) },
    body: JSON.stringify({ identifier, password: PASSWORD, dpopPublicJwk: jwk, clientType: 'mobile' })
  });
  const body = await response.json() as { accessToken?: string; message?: string; requiresOrganizationSelection?: boolean };
  if (!response.ok || !body.accessToken) throw new Error(`Login falló (${response.status}): ${body.message ?? JSON.stringify(body)}`);
  return { accessToken: body.accessToken, nonce: response.headers.get('dpop-nonce') ?? '' };
}

async function call(base: string, session: Session, method: string, path: string, body?: unknown): Promise<{ status: number; body: any; bytes: number }> {
  const uri = `${base}${path}`;
  const response = await fetch(uri, {
    method,
    headers: {
      authorization: `DPoP ${session.accessToken}`,
      DPoP: dpopProof(method, uri, session.accessToken, session.nonce),
      ...(body ? { 'content-type': 'application/json' } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await response.text();
  let parsed: unknown = text;
  try { parsed = JSON.parse(text); } catch { /* texto plano */ }
  return { status: response.status, body: parsed, bytes: Buffer.byteLength(text) };
}

// ---------------------------------------------------------------------------
// Empresa, propietario y préstamos de la medición.
// ---------------------------------------------------------------------------
async function discover() {
  const client = await pool.connect();
  try {
    const tenant = process.env.APP_BENCH_TENANT
      ?? (await client.query(`SELECT id FROM organizations WHERE slug LIKE 'perf-%' ORDER BY created_at DESC LIMIT 1`)).rows[0]?.id;
    if (!tenant) throw new Error('No hay empresa perf-%: siembra con algocredito_perf_seed.sql');
    const org = await client.query(`SELECT slug FROM organizations WHERE id = $1`, [tenant]);
    if (!String(org.rows[0]?.slug).startsWith('perf-')) throw new Error('Solo se mide sobre empresas perf-%.');
    await client.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenant]);
    const owner = await client.query(`SELECT u.id, u.username FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.tenant_id = $1 AND m.role = 'OWNER' LIMIT 1`, [tenant]);
    // Contraseña conocida para el propietario de la empresa de medición.
    await client.query(`UPDATE users SET password_hash = $2, must_change_password = false WHERE id = $1`, [owner.rows[0].id, await bcrypt.hash(PASSWORD, 12)]);
    // La empresa de medición necesita una suscripción viva para escribir.
    await client.query(
      `INSERT INTO subscriptions (tenant_id, plan_id, status, trial_ends_at)
       SELECT $1, id, 'TRIALING', CURRENT_TIMESTAMP + interval '14 days' FROM plans WHERE code = 'ESSENTIAL'
       ON CONFLICT DO NOTHING`, [tenant]
    );
    const loans = await client.query(
      `SELECT l.id, l.client_id FROM loans l WHERE l.tenant_id = $1 AND l.status = 'ACTIVE'
        AND EXISTS (SELECT 1 FROM installments i WHERE i.loan_id = l.id AND i.status <> 'PAID')
        ORDER BY l.created_at DESC LIMIT 40`, [tenant]
    );
    return { tenant, username: owner.rows[0].username as string, loans: loans.rows as Array<{ id: string; client_id: string }> };
  } finally {
    client.release();
  }
}

// ---------------------------------------------------------------------------
// Medición.
// ---------------------------------------------------------------------------
function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))]!;
}

interface Scenario { name: string; request: (i: number) => { method: string; path: string; body?: unknown }; expect?: number[]; }

interface Result {
  name: string; requests: number; errors: number; rps: number;
  p50: number; p95: number; p99: number; max: number; sqlPerRequest: number; bytesPerResponse: number;
  eventLoopP99Ms: number; poolWaitingMax: number; poolTotalMax: number; rssMb: number; heapMb: number;
}

async function runPhase(base: string, session: Session, scenario: Scenario, workers: number, ms: number): Promise<Result> {
  const latencies: number[] = [];
  let requests = 0;
  let errors = 0;
  let bytes = 0;
  let poolWaitingMax = 0;
  let poolTotalMax = 0;
  const histogram = monitorEventLoopDelay({ resolution: 10 });
  histogram.enable();
  const sqlBefore = sqlCounter;
  const deadline = Date.now() + ms;
  const sampler = setInterval(() => {
    poolWaitingMax = Math.max(poolWaitingMax, pool.waitingCount);
    poolTotalMax = Math.max(poolTotalMax, pool.totalCount);
  }, 50);
  const worker = async (offset: number) => {
    let i = offset;
    while (Date.now() < deadline) {
      const spec = scenario.request(i);
      i += workers;
      const started = process.hrtime.bigint();
      try {
        const result = await call(base, session, spec.method, spec.path, spec.body);
        const ok = scenario.expect ? scenario.expect.includes(result.status) : result.status < 400;
        if (!ok) { errors += 1; if (errors <= 3) console.error(`  ${scenario.name}: HTTP ${result.status} ${JSON.stringify(result.body).slice(0, 160)}`); }
        bytes += result.bytes;
      } catch (error) {
        errors += 1;
        if (errors <= 3) console.error(`  ${scenario.name}: ${(error as Error).message}`);
      }
      latencies.push(Number(process.hrtime.bigint() - started) / 1e6);
      requests += 1;
    }
  };
  const started = Date.now();
  await Promise.all(Array.from({ length: workers }, (_, i) => worker(i)));
  const seconds = (Date.now() - started) / 1000;
  clearInterval(sampler);
  histogram.disable();
  latencies.sort((a, b) => a - b);
  const memory = process.memoryUsage();
  return {
    name: scenario.name, requests, errors, rps: requests / seconds,
    p50: percentile(latencies, 50), p95: percentile(latencies, 95), p99: percentile(latencies, 99), max: latencies.at(-1) ?? 0,
    sqlPerRequest: requests ? (sqlCounter - sqlBefore) / requests : 0,
    bytesPerResponse: requests ? bytes / requests : 0,
    eventLoopP99Ms: histogram.percentile(99) / 1e6,
    poolWaitingMax, poolTotalMax,
    rssMb: memory.rss / 1024 / 1024, heapMb: memory.heapUsed / 1024 / 1024
  };
}

function print(r: Result): void {
  console.log(
    `${r.name.padEnd(36)} ${r.rps.toFixed(1).padStart(7)} req/s  p50 ${r.p50.toFixed(1).padStart(7)}  p95 ${r.p95.toFixed(1).padStart(7)}  p99 ${r.p99.toFixed(1).padStart(7)} ms`
    + `  sql/req ${r.sqlPerRequest.toFixed(1).padStart(5)}  KB ${(r.bytesPerResponse / 1024).toFixed(1).padStart(6)}`
    + `  loop p99 ${r.eventLoopP99Ms.toFixed(1)} ms  pool ${r.poolTotalMax}/${r.poolWaitingMax}w  rss ${r.rssMb.toFixed(0)} MB${r.errors ? `  ERRORES ${r.errors}` : ''}`
  );
}

const app = createApp();
const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const fixture = await discover();
const session = await login(base, fixture.username);
console.log(`Empresa ${fixture.tenant} · ${fixture.loans.length} préstamos vivos · ${concurrency} clientes concurrentes · ${phaseMs} ms por fase`);

const loanOf = (i: number) => fixture.loans[i % fixture.loans.length]!;
const readScenarios: Scenario[] = [
  { name: 'GET /dashboard', request: () => ({ method: 'GET', path: '/api/dashboard' }) },
  { name: 'GET /dashboard/home', request: () => ({ method: 'GET', path: '/api/dashboard/home' }) },
  { name: 'GET /loans (página 1)', request: () => ({ method: 'GET', path: '/api/loans?page=1&limit=25' }) },
  { name: 'GET /loans/:id', request: (i) => ({ method: 'GET', path: `/api/loans/${loanOf(i).id}` }) },
  { name: 'GET /clients (página 1)', request: () => ({ method: 'GET', path: '/api/clients?page=1&limit=25' }) },
  { name: 'GET /clients?q=', request: (i) => ({ method: 'GET', path: `/api/clients?page=1&limit=25&q=Cliente${100 + (i % 50)}` }) },
  { name: 'GET /payments (página 1)', request: () => ({ method: 'GET', path: '/api/payments?page=1&limit=25' }) },
  { name: 'GET /payments/loans/:id/due-context', request: (i) => ({ method: 'GET', path: `/api/payments/loans/${loanOf(i).id}/due-context` }) },
  { name: 'GET /collections/delinquency', request: () => ({ method: 'GET', path: '/api/collections/delinquency?page=1&limit=25' }) },
  { name: 'GET /collections/daily', request: () => ({ method: 'GET', path: '/api/collections/daily' }) },
  { name: 'GET /search?q=', request: (i) => ({ method: 'GET', path: `/api/search?q=Cliente${100 + (i % 50)}` }) },
  { name: 'GET /operations/tasks/summary', request: () => ({ method: 'GET', path: '/api/operations/tasks/summary' }) },
  { name: 'GET /notifications/unread-count', request: () => ({ method: 'GET', path: '/api/notifications/unread-count' }) },
  { name: 'GET /portfolio-aging/summary', request: () => ({ method: 'GET', path: '/api/portfolio-aging/summary' }) },
  { name: 'GET /reports (resumen)', request: () => ({ method: 'GET', path: '/api/reports' }) }
];

const results: Result[] = [];
const only = process.env.APP_BENCH_ONLY ?? '';
console.log('\n=== Lectura, un escenario a la vez ===');
for (const scenario of readScenarios) {
  if (only && !scenario.name.includes(only)) continue;
  const result = await runPhase(base, session, scenario, concurrency, phaseMs);
  print(result);
  results.push(result);
}

console.log('\n=== Lectura, todas las pantallas mezcladas ===');
const mixed: Scenario = {
  name: 'mezcla de lectura',
  request: (i) => readScenarios.filter((s) => !/aging|reports/.test(s.name))[i % (readScenarios.length - 2)]!.request(i)
};
if (!only || only === 'mezcla') {
  // Memoria antes y después de la fase sostenida: un heap que crece sin
  // parar durante la carga es una fuga; uno que sube y se estabiliza, no.
  if (global.gc) global.gc();
  const heapBefore = process.memoryUsage().heapUsed / 1024 / 1024;
  const mixedResult = await runPhase(base, session, mixed, concurrency, Number(process.env.APP_BENCH_MIXED_MS ?? phaseMs));
  if (global.gc) global.gc();
  const heapAfter = process.memoryUsage().heapUsed / 1024 / 1024;
  print(mixedResult);
  console.log(`heap tras GC: ${heapBefore.toFixed(0)} MB → ${heapAfter.toFixed(0)} MB (${mixedResult.requests} peticiones)`);
  results.push({ ...mixedResult, heapMb: heapAfter });
}

// ---------------------------------------------------------------------------
// Escritura concurrente: cobros reales.
// ---------------------------------------------------------------------------
console.log('\n=== Cobros concurrentes ===');
const writesStartedAt = new Date().toISOString();
const paymentBody = (loanId: string, amount: number, key: string) => ({
  loanId, amount, paymentDate: new Date().toISOString(), method: 'CASH', paymentType: 'INSTALLMENT', collectorIsRecorder: true, idempotencyKey: key
});
const differentLoans: Scenario = {
  name: 'POST /payments (préstamos distintos)', expect: [201],
  request: (i) => ({ method: 'POST', path: '/api/payments', body: paymentBody(loanOf(i).id, 1, randomUUID()) })
};
const sameLoan = fixture.loans[0]!;
const paidBefore = await (async () => {
  const client = await pool.connect();
  try {
    await client.query(`SELECT set_config('app.tenant_id', $1, false)`, [fixture.tenant]);
    return (await client.query(`SELECT COALESCE(SUM(paid_amount), 0)::text AS paid FROM installments WHERE loan_id = $1 AND is_active`, [sameLoan.id])).rows[0].paid as string;
  } finally {
    client.release();
  }
})();
const sameLoanScenario: Scenario = {
  name: 'POST /payments (mismo préstamo)', expect: [201],
  request: () => ({ method: 'POST', path: '/api/payments', body: paymentBody(sameLoan.id, 1, randomUUID()) })
};
const replayKey = randomUUID();
const replayScenario: Scenario = {
  name: 'POST /payments (misma clave, reintento)', expect: [200, 201],
  request: () => ({ method: 'POST', path: '/api/payments', body: paymentBody(fixture.loans[1]!.id, 2, replayKey) })
};
for (const scenario of [differentLoans, sameLoanScenario, replayScenario]) {
  if (only && only !== 'write' && !scenario.name.includes(only)) continue;
  const result = await runPhase(base, session, scenario, Math.min(concurrency, 8), phaseMs / 2);
  print(result);
  results.push(result);
}

// Integridad después de la carga: lo cobrado, lo asignado y lo pagado cuadran.
const integrity = await (async () => {
  const client = await pool.connect();
  try {
    await client.query(`SELECT set_config('app.tenant_id', $1, false)`, [fixture.tenant]);
    const check = await client.query(
      `SELECT
         (SELECT COUNT(*)::int FROM payments WHERE loan_id = $2 AND idempotency_key = $3 AND status = 'CONFIRMED') AS replayed,
         (SELECT COUNT(*)::int FROM installments WHERE loan_id = $1 AND (paid_amount > total_amount OR paid_amount < 0)) AS broken,
         -- Solo lo cobrado en esta carga: el sembrado deja asignaciones sin
         -- reflejar en paid_amount y no es lo que se está probando.
         (SELECT COALESCE(SUM(a.amount - a.late_fee_amount), 0)::text FROM payment_allocations a JOIN payments p ON p.id = a.payment_id
           WHERE p.loan_id = $1 AND p.status = 'CONFIRMED' AND p.created_at >= $5::timestamptz) AS applied,
         (SELECT COALESCE(SUM(paid_amount), 0)::text FROM installments WHERE loan_id = $1 AND is_active) AS paid,
         (SELECT COUNT(*)::int FROM payments p WHERE p.tenant_id = $4 AND p.status = 'CONFIRMED'
           AND p.amount <> (SELECT COALESCE(SUM(a.amount), 0) FROM payment_allocations a WHERE a.payment_id = p.id)) AS unbalanced`,
      [sameLoan.id, fixture.loans[1]!.id, replayKey, fixture.tenant, writesStartedAt]
    );
    return { ...check.rows[0], paidBefore: paidBefore };
  } finally {
    client.release();
  }
})();
const paidDelta = (Math.round(Number(integrity.paid) * 100) - Math.round(Number(integrity.paidBefore) * 100)) / 100;
const consistent = integrity.replayed === 1 && integrity.broken === 0 && integrity.unbalanced === 0 && Number(integrity.applied) === paidDelta;
console.log(`\nIntegridad: clave repetida → ${integrity.replayed} pago; cuotas rotas ${integrity.broken}; pagos sin cuadrar ${integrity.unbalanced}; asignado ${integrity.applied} = cuotas +${paidDelta.toFixed(2)} → ${consistent ? 'OK' : 'FALLO'}`);

const report = { measuredAt: new Date().toISOString(), tenant: fixture.tenant, concurrency, phaseMs, results, integrity, consistent };
if (process.env.APP_BENCH_OUT) {
  writeFileSync(process.env.APP_BENCH_OUT, JSON.stringify(report, null, 2));
  console.log(`Resultados en ${process.env.APP_BENCH_OUT}`);
}
server.close();
server.closeAllConnections();
await closeDatabase();
process.exit(consistent ? 0 : 1);
