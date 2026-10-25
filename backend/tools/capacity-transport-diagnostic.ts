/** Non-application control. A completed diagnostic is not a capacity PASS. */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { PreparedCapacityTransport } from './capacity-transport.js';
assert.equal(process.env.APP_TEST_DISPOSABLE_DATABASE, '1');
const server = createServer((_req, res) => { setTimeout(() => res.end('{}'), 5); });
let accepted = 0; server.on('connection', () => accepted++);
server.listen(0, '127.0.0.1'); await once(server, 'listening');
const address = server.address(); assert.ok(address && typeof address !== 'string');
const base = `http://127.0.0.1:${address.port}`;
try {
  for (const count of [100, 500, 1000]) {
    const failures: Record<string, number> = {}, start = performance.now();
    const responses = await Promise.all(Array.from({ length: count }, async () => {
      try { const response = await fetch(base, { signal: AbortSignal.timeout(5000) }); await response.text(); return response.status === 200; }
      catch (error) {
        const code = (error as { cause?: { code?: string } }).cause?.code ?? 'UNSPECIFIED';
        failures[code] = (failures[code] ?? 0) + 1; return false;
      }
    }));
    console.log(JSON.stringify({ profile: 'cold-fetch-control', offered: count, successful: responses.filter(Boolean).length,
      failures, elapsedMs: performance.now() - start, connectionsAcceptedSinceStart: accepted }));
    await sleep(200);
  }
  const transport = await PreparedCapacityTransport.open(base, 1000);
  try {
    const started = performance.now();
    const responses = await Promise.all(Array.from({ length: 1000 }, () => transport.send(base, 'GET', {})));
    console.log(JSON.stringify({ profile: 'prepared-http-control', offered: 1000, successful: responses.filter(r => r.status === 200).length,
      preparationMs: transport.preparationMs, elapsedMs: performance.now() - started, noApplicationOrDatabase: true }));
  } finally { transport.close(); }
} finally { server.closeAllConnections(); server.close(); }
