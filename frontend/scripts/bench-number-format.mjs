// Node 24 can read this pure presentation module without a build or database.
// Compare identical iterations on the same host; this is not an API benchmark.
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const modulePath = process.env.FORMAT_BENCH_MODULE ?? resolve(import.meta.dirname, '../src/app/shared/format/number-format.ts');
const { money, quantity, percent } = await import(pathToFileURL(modulePath).href);
const rounds = 7, rows = 5000;
const values = Array.from({ length: rows }, (_, i) => (i * 123.45) - 25000);
let checksum = 0;
function run() {
  for (const value of values) {
    checksum += money(value, 'DOP').length + quantity(value, 1).length + percent(value, 3).length;
  }
}
run();
const samples = [];
const cpu = process.cpuUsage();
for (let i = 0; i < rounds; i++) {
  const start = performance.now(); run(); samples.push(performance.now() - start);
}
const usage = process.cpuUsage(cpu);
const sorted = [...samples].sort((a, b) => a - b);
const report = { scope: 'presentation-only-microbenchmark', rows, formatsPerRound: rows * 3,
  rounds, samplesMs: samples, medianMs: sorted[3], cpuMs: (usage.user + usage.system) / 1000,
  rssMb: process.memoryUsage().rss / 1024 ** 2, checksum };
if (process.env.FORMAT_BENCH_OUT) writeFileSync(process.env.FORMAT_BENCH_OUT, JSON.stringify(report, null, 2), { mode: 0o600 });
console.log(JSON.stringify(report));
