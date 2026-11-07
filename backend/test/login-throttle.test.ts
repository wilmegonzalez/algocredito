import assert from 'node:assert/strict';
import test from 'node:test';
import { FailedLoginThrottle } from '../src/modules/auth/login-throttle.js';

function throttle() {
  let now = 1_000;
  const instance = new FailedLoginThrottle({ maxFailures: 3, windowMs: 60_000, maxTrackedKeys: 4, now: () => now });
  return { instance, advance: (ms: number) => { now += ms; } };
}

test('frena al llegar al umbral, por cuenta y sin importar la dirección', () => {
  const { instance } = throttle();
  for (let i = 0; i < 2; i += 1) instance.recordFailure('ana@example.test');
  assert.equal(instance.retryAfterSeconds('ana@example.test'), 0);
  instance.recordFailure('ana@example.test');
  assert.equal(instance.retryAfterSeconds('ana@example.test'), 60);
  assert.equal(instance.retryAfterSeconds('otra@example.test'), 0);
});

test('una cuenta inexistente se trata igual: no delata cuáles existen', () => {
  const { instance } = throttle();
  for (let i = 0; i < 3; i += 1) instance.recordFailure('nadie@example.test');
  assert.ok(instance.retryAfterSeconds('nadie@example.test') > 0);
});

test('el acceso correcto limpia los fallos y la ventana vence', () => {
  const { instance, advance } = throttle();
  instance.recordFailure('ana@example.test');
  instance.recordFailure('ana@example.test');
  instance.clear('ana@example.test');
  instance.recordFailure('ana@example.test');
  assert.equal(instance.retryAfterSeconds('ana@example.test'), 0);
  for (let i = 0; i < 2; i += 1) instance.recordFailure('ana@example.test');
  assert.ok(instance.retryAfterSeconds('ana@example.test') > 0);
  advance(60_001);
  assert.equal(instance.retryAfterSeconds('ana@example.test'), 0);
  instance.recordFailure('ana@example.test');
  assert.equal(instance.retryAfterSeconds('ana@example.test'), 0);
});

test('la memoria queda acotada', () => {
  const { instance } = throttle();
  for (let i = 0; i < 20; i += 1) instance.recordFailure(`u${i}@example.test`);
  assert.ok((instance as unknown as { entries: Map<string, unknown> }).entries.size <= 4);
});
