// Only in-memory HTTP metrics. Dummy DATABASE_URL and DOTENV_CONFIG_PATH=/dev/null required.
import { EventEmitter } from 'node:events';
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
assert.equal(process.env.DOTENV_CONFIG_PATH, '/dev/null');
assert.equal(new URL(process.env.DATABASE_URL!).port, '1');
const modulePath = process.env.METRICS_BENCH_MODULE ?? new URL('../src/core/http/metrics.ts', import.meta.url).href;
const { metricsMiddleware, metricsSnapshot } = await import(modulePath.startsWith('file:') ? modulePath : pathToFileURL(modulePath).href);
for (let route = 0; route < 50; route++) for (let sample = 0; sample < 512; sample++) {
  const response = Object.assign(new EventEmitter(), { statusCode: 200, writableFinished: true });
  metricsMiddleware({ method: 'GET', baseUrl: '', route: { path: `/synthetic-${route}` } }, response, () => {});
  response.emit('finish');
}
const samplesMs: number[] = [];
for (let round = 0; round < 7; round++) {
  const at = performance.now();
  for (let i = 0; i < 10; i++) metricsSnapshot();
  samplesMs.push((performance.now() - at) / 10);
}
const sorted = [...samplesMs].sort((a, b) => a - b);
const report = { scope: 'metrics-only microbenchmark; 50 routes x 512 samples; no database or HTTP load',
  samplesMs, medianMs: sorted[3], rssMb: process.memoryUsage().rss / 1024 ** 2 };
if (process.env.METRICS_BENCH_OUT) writeFileSync(process.env.METRICS_BENCH_OUT, JSON.stringify(report, null, 2), { mode: 0o600 });
console.log(JSON.stringify(report));
