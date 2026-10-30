import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { metricsMiddleware, metricsSnapshot } from '../src/core/http/metrics.js';

test('3C.1: disconnected responses release HTTP metrics exactly once', () => {
  const before = metricsSnapshot().http.active;
  const response = Object.assign(new EventEmitter(), { statusCode: 200, writableFinished: false });
  metricsMiddleware({ method: 'GET', baseUrl: '', path: '/test-abort' } as never, response as never, () => {});
  assert.equal(metricsSnapshot().http.active, before + 1);
  response.emit('close'); response.emit('finish');
  assert.equal(metricsSnapshot().http.active, before);
});

test('metrics snapshot sorts each sample window once without changing percentiles', (context) => {
  const now = Date.now();
  context.mock.method(Date, 'now', () => now);
  const before = metricsSnapshot();
  const originalSort = Array.prototype.sort;
  let sorts = 0;
  Array.prototype.sort = function (compare) { sorts++; return originalSort.call(this, compare); };
  let after: ReturnType<typeof metricsSnapshot>;
  try { after = metricsSnapshot(); }
  finally { Array.prototype.sort = originalSort; }
  // One sort per route, one aggregate window, one ordering of route summaries;
  // DB timings independently order three reservoirs and admission orders one.
  assert.equal(sorts, before.http.routes.length + 6);
  assert.deepEqual(after!.http, before.http);
  assert.deepEqual(after!.database, before.database);
});
