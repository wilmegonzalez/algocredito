/** Isolated real HTTP/auth/RLS load; no persistent URL or anonymous tenant header. */
import assert from 'node:assert/strict';
import { createHash, createSign, generateKeyPairSync, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { totalmem } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';
import { PreparedCapacityTransport } from './capacity-transport.js';

const work = process.env.ONBOARDING_E2E_WORK!;
assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1');
assert.ok(work?.startsWith('/tmp/algocredito-onboarding-e2e.capacity.'));
const adminUrl = new URL(process.env.ACCOUNTS_E2E_ADMIN_DATABASE_URL!);
assert.equal(adminUrl.hostname, '127.0.0.1'); assert.equal(adminUrl.pathname, '/onboarding_e2e_test');
const ready = JSON.parse(readFileSync(resolve(work, 'ready.json'), 'utf8'));
const base: string = ready.uiOrigin; assert.equal(new URL(base).hostname, '127.0.0.1');
const levels = (process.env.CAPACITY_LEVELS ?? '100,500,1000').split(',').map(Number);
assert.ok(levels.every(n => Number.isSafeInteger(n) && n > 0 && n <= 1000), 'Local safe cap is 1000; larger load needs a separately sized environment');
const tenants = Object.values(ready.accounts) as any[]; assert.equal(tenants.length, 20);
const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const key = publicKey.export({ format: 'jwk' });
const jwk = { kty: 'EC', crv: 'P-256', x: key.x, y: key.y };
const b64 = (value: string | Buffer) => Buffer.from(value).toString('base64url');
function proof(method: string, uri: string, token?: string, nonce?: string) {
  const head = b64(JSON.stringify({ typ: 'dpop+jwt', alg: 'ES256', jwk }));
  const body = b64(JSON.stringify({ jti: randomUUID(), htm: method, htu: uri,
    iat: Math.floor(Date.now() / 1000), ...(token ? { ath: b64(createHash('sha256').update(token).digest()) } : {}),
    ...(nonce ? { nonce } : {}) }));
  return `${head}.${body}.${b64(createSign('sha256').update(`${head}.${body}`).sign({ key: privateKey, dsaEncoding: 'ieee-p1363' }))}`;
}
const sessions: Array<{ token: string; nonce: string }> = [];
const transportMode = process.env.CAPACITY_TRANSPORT ?? 'fetch';
assert.ok(['fetch', 'prepared'].includes(transportMode));
let phaseTransport: PreparedCapacityTransport | null = null;
// Models one legitimate proxy-forwarded IP per company; rate limits stay unchanged.
const ip = (i: number) => `192.0.2.${i + 1}`;
async function login(i: number) {
  const uri = `${base}/api/auth/login`;
  const res = await fetch(uri, { method: 'POST', headers: { 'Content-Type': 'application/json', DPoP: proof('POST', uri), 'X-Forwarded-For': ip(i) },
    body: JSON.stringify({ identifier: tenants[i].username, password: tenants[i].password, dpopPublicJwk: jwk, clientType: 'mobile' }) });
  const data = await res.json() as any;
  assert.equal(res.status, 200, 'Real login must succeed without bypass'); assert.ok(data.accessToken);
  sessions[i] = { token: data.accessToken, nonce: res.headers.get('dpop-nonce') ?? '' };
}
interface Spec { tenant: number; name: string; method: string; path: string; body?: unknown }
function prepared(spec: Spec) {
  const uri = base + spec.path, session = sessions[spec.tenant]!;
  return { uri, init: { method: spec.method, headers: { Authorization: `DPoP ${session.token}`,
    DPoP: proof(spec.method, uri, session.token, session.nonce), 'X-Forwarded-For': ip(spec.tenant),
    'X-Branch-Id': 'ALL', ...(spec.body ? { 'Content-Type': 'application/json' } : {}) },
    body: spec.body ? JSON.stringify(spec.body) : undefined } };
}
async function call(spec: Spec) {
  const { uri, init } = prepared(spec);
  const res = phaseTransport
    ? await phaseTransport.send(uri, init.method, init.headers, init.body)
    : await fetch(uri, { ...init, signal: AbortSignal.timeout(20000) });
  const text = typeof res.text === 'string' ? res.text : await res.text(); let data: any;
  try { data = JSON.parse(text); } catch { data = {}; }
  return { status: res.status, data };
}
const read = (i: number): Spec => {
  const tenant = i % tenants.length, a = tenants[tenant].accounts160.integration.accountId;
  const paths = ['/api/clients?page=1&limit=25', '/api/accounts?page=1&pageSize=20', `/api/accounts/${a}/balance`, '/api/reports'];
  return { tenant, name: ['clients', 'accounts', 'balance', 'reports'][i % 4]!, method: 'GET', path: paths[i % 4]! };
};
const admin = new pg.Client({ connectionString: adminUrl.href }); await admin.connect();
const serverPid = Number(process.env.CAPACITY_SERVER_PID), pgPid = Number(process.env.CAPACITY_PG_PID);
function resources() {
  const rows = execFileSync('ps', ['-ax', '-o', 'pid=,ppid=,time=,rss='], { encoding: 'utf8' }).trim().split('\n').map(line => line.trim().split(/\s+/));
  const selected = rows.filter(r => Number(r[0]) === serverPid || Number(r[0]) === pgPid || Number(r[1]) === pgPid);
  const cpu = (s: string) => { const n = s.split(':').map(Number); return n.reduce((a, v) => a * 60 + v, 0); };
  const postgres = selected.filter(r => Number(r[0]) !== serverPid);
  return { apiRssMb: Number(selected.find(r => Number(r[0]) === serverPid)?.[3] ?? 0) / 1024,
    pgSummedRssMb: postgres.reduce((a, r) => a + Number(r[3]), 0) / 1024,
    pgCpuSeconds: postgres.reduce((a, r) => a + cpu(r[2]!), 0), clientRssMb: process.memoryUsage().rss / 1024 ** 2 };
}
async function database() {
  const row = (await admin.query(`SELECT numbackends,deadlocks,
    (SELECT count(*)::int FROM pg_stat_activity WHERE datname=current_database() AND state='active') AS active,
    (SELECT count(*)::int FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock') AS lock_waiters,
    (SELECT coalesce(max(extract(epoch FROM clock_timestamp()-xact_start)),0)::float FROM pg_stat_activity WHERE datname=current_database()) AS longest_xact_seconds
    FROM pg_stat_database WHERE datname=current_database()`)).rows[0];
  return row;
}
async function metrics() { const result = await call({ tenant: 0, name: 'metrics', method: 'GET', path: '/api/operations/metrics' }); assert.equal(result.status, 200); return result.data; }
function latency(values: number[]) {
  const a = [...values].sort((a, b) => a - b), p = (q: number) => a[Math.max(0, Math.ceil(a.length * q) - 1)] ?? null;
  return { samples: a.length, p50Ms: p(.5), p95Ms: p(.95), p99Ms: p(.99) };
}
const results: any[] = [];
let halt = false;
async function phase(name: string, specs: Spec[], sustainedMs = 0) {
  const transport = transportMode === 'prepared' ? await PreparedCapacityTransport.open(base, specs.length) : null;
  const transportPreparation = transport ? { durationMs: transport.preparationMs, connectionLatency: latency(transport.connectionMs),
    connectionRampBatch: 16, simultaneousHttpLimit: specs.length } : null;
  const { before, dbBefore, resourceBefore } = await (async () => {
    try { return { before: await metrics(), dbBefore: await database(), resourceBefore: resources() }; }
    catch (error) { transport?.close(); throw error; }
  })();
  phaseTransport = transport;
  const successful: number[] = [], errors: number[] = [], causes: Record<string, number> = {};
  const distribution = tenants.map((_, tenant) => ({ tenant, successful: 0, rejected: 0 }));
  let inFlight = 0, peakInFlight = 0, sampling = false;
  const peak = { connections: 0, activeTransactions: 0, lockWaiters: 0, longestXactSeconds: 0, apiRssMb: 0, pgSummedRssMb: 0, clientRssMb: 0 };
  const sample = async () => {
    if (sampling) return; sampling = true;
    try {
      const d = await database(), r = resources();
      peak.connections = Math.max(peak.connections, Number(d.numbackends)); peak.activeTransactions = Math.max(peak.activeTransactions, d.active);
      peak.lockWaiters = Math.max(peak.lockWaiters, d.lock_waiters); peak.longestXactSeconds = Math.max(peak.longestXactSeconds, d.longest_xact_seconds);
      for (const k of ['apiRssMb', 'pgSummedRssMb', 'clientRssMb'] as const) peak[k] = Math.max(peak[k], r[k]);
      if (r.apiRssMb > 650 || r.clientRssMb > 400 || r.pgSummedRssMb > 1800) halt = true;
    } finally { sampling = false; }
  };
  const timer = setInterval(() => void sample(), 250);
  let index = 0;
  const started = performance.now(), deadline = started + sustainedMs;
  async function request(spec: Spec) {
    const at = performance.now(); inFlight++; peakInFlight = Math.max(peakInFlight, inFlight);
    try {
      const res = await call(spec), ms = performance.now() - at;
      if (res.status >= 200 && res.status < 300) { successful.push(ms); distribution[spec.tenant]!.successful++; }
      else {
        errors.push(ms); distribution[spec.tenant]!.rejected++;
        const code = typeof res.data.code === 'string' && /^[A-Z0-9_]{1,80}$/.test(res.data.code) ? res.data.code : 'UNSPECIFIED';
        const cause = `HTTP_${res.status}_${code}`; causes[cause] = (causes[cause] ?? 0) + 1;
      }
    } catch (e) {
      errors.push(performance.now() - at); distribution[spec.tenant]!.rejected++;
      const raw = (e as { cause?: { code?: string }; code?: string }).cause?.code ?? (e as { code?: string }).code;
      const code = typeof raw === 'string' && /^[A-Z0-9_]{1,50}$/.test(raw) ? raw : 'UNSPECIFIED';
      const cause = (e as { name?: string }).name === 'TimeoutError' || code === 'CAPACITY_HTTP_TIMEOUT' ? 'HTTP_CLIENT_TIMEOUT' : `HTTP_TRANSPORT_${code}`;
      causes[cause] = (causes[cause] ?? 0) + 1;
    } finally { inFlight--; }
  }
  try {
    if (sustainedMs) await Promise.all(specs.map(async () => {
      while (performance.now() < deadline && index < 6000 && !halt) {
        await request(read(index++));
        await sleep(100); // Explicit user think time; bounded sustained profile, not maximum throughput.
      }
    }));
    else await Promise.all(specs.map(request));
    await sample();
  } finally { clearInterval(timer); while (sampling) await sleep(10); phaseTransport = null; transport?.close(); }
  const elapsedMs = performance.now() - started;
  const after = await metrics(), dbAfter = await database(), resourceAfter = resources();
  const rejected = errors.length;
  const result = { name, mode: process.env.CAPACITY_MODE, elapsedMs, companies: tenants.length, clientPeakInFlight: peakInFlight,
    thinkTimeMs: sustainedMs ? 100 : 0, transportMode, transportPreparation,
    serverHttpPeakSinceStart: after.http.peakActive,
    successful: successful.length, rejected, causes, successfulThroughput: successful.length / (elapsedMs / 1000),
    successLatency: latency(successful), errorLatency: latency(errors), distribution, peak,
    deadlocks: Number(dbAfter.deadlocks) - Number(dbBefore.deadlocks), apiCpuMicroseconds: {
      user: after.process.cpuMicroseconds.user - before.process.cpuMicroseconds.user,
      system: after.process.cpuMicroseconds.system - before.process.cpuMicroseconds.system },
    pgCpuSecondsApprox: resourceAfter.pgCpuSeconds - resourceBefore.pgCpuSeconds,
    database: after.database,
    // Candidate criteria, not approved SLO. Any saturation at burst is visible as FAIL.
    candidateAcceptance: rejected === 0 && successful.length > 0 && (latency(successful).p99Ms ?? Infinity) <= 2000,
    resourceStop: halt };
  results.push(result); console.log(JSON.stringify({ name, successful: result.successful, rejected, causes, p95SuccessMs: result.successLatency.p95Ms, p95ErrorMs: result.errorLatency.p95Ms, candidateAcceptance: result.candidateAcceptance }));
}

let integrity = false;
try {
  for (let i = 0; i < tenants.length; i++) await login(i);
  // Warm-up, not included in capacity results.
  for (let i = 0; i < 20; i++) assert.equal((await call(read(i))).status, 200);
  for (const concurrency of levels) {
    if (halt) break;
    await phase(`http-burst-${concurrency}`, Array.from({ length: concurrency }, (_, i) => read(i)));
    await sleep(200);
  }
  if (!halt) await phase('http-sustained-16-5s', Array.from({ length: 16 }, (_, i) => read(i)), 5000);
  if (!halt) await phase('http-sustained-4-30s', Array.from({ length: 4 }, (_, i) => read(i)), 30000);
  if (!halt) await phase('http-noisy-tenant-100', Array.from({ length: 100 }, (_, i) => {
    const spec = read(i < 80 ? 0 : (i - 80) % 19 + 1);
    return { ...spec, path: '/api/clients?page=1&limit=25' };
  }));
  if (!halt) {
    const ops: Spec[] = tenants.map((t, tenant) => ({ tenant, name: 'deposit', method: 'POST',
      path: `/api/accounts/${t.accounts160.integration.accountId}/deposits`, body: { amount: '100.00', depositorClientId: t.accounts160.clientId,
        receivedLines: [{ denominationId: t.capacity.note100Id, quantity: 1 }], idempotencyKey: randomUUID() } }));
    await phase('real-deposit-20', ops);
    assert.equal(results.at(-1).rejected, 0, 'Financial profile must not hide failed deposits');
    await phase('real-withdrawal-20', tenants.map((t, tenant) => ({ tenant, name: 'withdrawal', method: 'POST',
      path: `/api/accounts/${t.accounts160.integration.accountId}/withdrawals`, body: { amount: '100.00', holderClientId: t.accounts160.clientId,
        deliveredLines: [{ denominationId: t.capacity.note100Id, quantity: 1 }], idempotencyKey: randomUUID() } })));
    assert.equal(results.at(-1).rejected, 0);
    await phase('real-transfer-20', tenants.map((t, tenant) => ({ tenant, name: 'transfer', method: 'POST',
      path: `/api/accounts/${t.accounts160.integration.accountId}/transfers`, body: { amount: '100.00', holderClientId: t.accounts160.clientId,
        destinationAccountId: t.accounts160.integration.alertAccount.id, concept: 'Transferencia sintética de capacidad', idempotencyKey: randomUUID() } })));
    assert.equal(results.at(-1).rejected, 0);
    const replay = tenants.slice(0, 4).map((t, tenant) => ({ tenant, name: 'idempotent-deposit', method: 'POST',
      path: `/api/accounts/${t.accounts160.integration.accountId}/deposits`, body: { amount: '100.00', depositorClientId: t.accounts160.clientId,
        receivedLines: [{ denominationId: t.capacity.note100Id, quantity: 1 }], idempotencyKey: randomUUID() } }));
    await phase('real-idempotent-duplicate-deposit-8', replay.flatMap(spec => [spec, spec]));
    assert.equal(results.at(-1).rejected, 0);
    const payments: Spec[] = [];
    for (let i = 0; i < tenants.length; i++) {
      const t = tenants[i], loanId = t.accounts160.loan.loanId;
      const preview = await call({ tenant: i, name: 'payment-preview', method: 'POST', path: '/api/payments/preview',
        body: { loanId, amount: 100, paymentType: 'INSTALLMENT' } });
      assert.equal(preview.status, 200); assert.ok(preview.data.intentToken);
      payments.push({ tenant: i, name: 'loan-payment', method: 'POST', path: `/api/accounts/${t.accounts160.integration.accountId}/loan-payments`,
        body: { loanId, amount: '100.00', paymentType: 'INSTALLMENT', expectedIntent: preview.data.intentToken,
          idempotencyKey: randomUUID(), authorization: { identityVerified: true, method: 'IN_PERSON_CONFIRMATION', reference: `CAP-${randomUUID()}` } } });
    }
    await phase('real-loan-payment-20', payments);
    assert.equal(results.at(-1).rejected, 0);
    const beforeOpening = (await admin.query(`SELECT
      (SELECT count(*) FROM customer_account_movements)::int AS movements,
      (SELECT count(*) FROM accounting_journal_entries)::int AS entries,
      (SELECT count(*) FROM payments)::int AS payments`)).rows[0];
    await phase('real-opening-request-20', tenants.map((t, tenant) => ({ tenant, name: 'opening-request', method: 'POST', path: '/api/accounts',
      body: { productId: t.capacity.productId, clientId: t.accounts160.clientId, idempotencyKey: randomUUID() } })));
    assert.equal(results.at(-1).rejected, 0);
    const afterOpening = (await admin.query(`SELECT
      (SELECT count(*) FROM customer_account_movements)::int AS movements,
      (SELECT count(*) FROM accounting_journal_entries)::int AS entries,
      (SELECT count(*) FROM payments)::int AS payments`)).rows[0];
    assert.deepEqual(afterOpening, beforeOpening, 'Opening requests cannot create money');
    for (let i = 0; i < tenants.length; i++) {
      const t = tenants[i], id = t.accounts160.integration.accountId;
      const balance = await call({ tenant: i, name: 'balance-check', method: 'GET', path: `/api/accounts/${id}/balance` });
      assert.equal(balance.status, 200); assert.equal(Number(balance.data.ledgerBalance), i < 4 ? 800 : 700, 'One effect per operation and idempotency key');
      const reconcile = await call({ tenant: i, name: 'reconciliation', method: 'GET', path: '/api/accounts/ledger/reconciliation' });
      assert.equal(reconcile.status, 200); assert.equal(reconcile.data.status, 'RECONCILED');
    }
    integrity = true;
  }
} finally {
  const report = { measuredAt: new Date().toISOString(), mode: process.env.CAPACITY_MODE, transportMode, hostRamBytes: totalmem(), poolMax: 20,
    fixtureCompanies: tenants.length, syntheticClientsAddedPerTenant: Number(process.env.CAPACITY_CLIENTS_PER_TENANT ?? 250),
    dataShape: 'canonical financial fixtures plus synthetic clients; account/loan cardinality is still small',
    workersDuringHttp: false, safeMaxHttpConcurrency: 1000, notRun: [5000, 10000, 50000], results, integrity,
    capacityAccepted: integrity && results.every(r => r.candidateAcceptance), resourceStop: halt };
  writeFileSync(process.env.CAPACITY_OUT!, JSON.stringify(report, null, 2), { mode: 0o600 });
  await admin.end();
}
if (!integrity) process.exitCode = 1;
else if (results.some(r => !r.candidateAcceptance)) process.exitCode = 2;
