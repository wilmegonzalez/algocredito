/** Bounded, value-free observations; elapsed SQL includes network and lock waiting. */
type Kind = 'poolAcquire' | 'transaction' | 'sql';
interface Timing { count: number; failures: number; totalMs: number; maxMs: number; samples: number[]; cursor: number }
const timings: Record<Kind, Timing> = {
  poolAcquire: fresh(), transaction: fresh(), sql: fresh()
};
function fresh(): Timing { return { count: 0, failures: 0, totalMs: 0, maxMs: 0, samples: [], cursor: 0 }; }
export function observeDatabaseDuration(kind: Kind, ms: number, failed = false): void {
  if (!Number.isFinite(ms) || ms < 0) return;
  const row = timings[kind]; row.count++; row.failures += failed ? 1 : 0;
  row.totalMs += ms; row.maxMs = Math.max(row.maxMs, ms);
  if (row.samples.length < 512) row.samples.push(ms);
  else { row.samples[row.cursor] = ms; row.cursor = (row.cursor + 1) % 512; }
}
export function databaseTimings() {
  return Object.fromEntries(Object.entries(timings).map(([kind, row]) => {
    const sorted = [...row.samples].sort((a, b) => a - b);
    const p = (q: number) => sorted[Math.max(0, Math.ceil(sorted.length * q) - 1)] ?? 0;
    return [kind, { count: row.count, failures: row.failures, totalMs: row.totalMs,
      maxMs: row.maxMs, recent: { p50: p(.5), p95: p(.95), p99: p(.99), samples: sorted.length } }];
  }));
}
