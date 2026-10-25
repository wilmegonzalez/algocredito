import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { PreparedCapacityTransport } from '../tools/capacity-transport.js';

test('capacity transport establishes connections first, then sends all HTTP concurrently without retries', async () => {
  let received = 0; const responses: import('node:http').ServerResponse[] = [];
  const server = createServer((req, res) => {
    assert.equal(req.headers['x-capacity-test'], 'synthetic'); responses.push(res); received++;
    if (received === 20) for (const response of responses) response.end('{}');
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const base = `http://127.0.0.1:${address.port}`;
  const transport = await PreparedCapacityTransport.open(base, 20);
  try {
    assert.equal(received, 0, 'TCP preparation cannot issue any HTTP operation');
    const all = await Promise.all(Array.from({ length: 20 }, () => transport.send(base, 'GET', { 'X-Capacity-Test': 'synthetic' })));
    assert.equal(received, 20); assert.equal(all.filter(r => r.status === 200).length, 20);
    assert.equal(transport.connectionMs.length, 20); assert.ok(transport.preparationMs > 0);
    assert.throws(() => transport.send('http://example.test/', 'GET', {}));
  } finally { transport.close(); server.closeAllConnections(); server.close(); }
});

test('capacity transport refuses external, persistent ports and oversized local load', async () => {
  for (const [url, count] of [['https://example.test', 1], ['http://127.0.0.1:3000', 1], ['http://127.0.0.1:5432', 1],
    ['http://127.0.0.1:57500', 1001]] as const) await assert.rejects(PreparedCapacityTransport.open(url, count));
});
