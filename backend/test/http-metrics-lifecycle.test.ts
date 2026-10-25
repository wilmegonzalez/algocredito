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
