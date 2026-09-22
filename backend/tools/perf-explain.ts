/**
 * Planes reales de una pantalla.
 *
 *   APP_BENCH_SCENARIO='cobranza: cartera en mora página 1' npm run bench:explain
 *
 * Ejecuta el mismo manejador que sirve la ruta y, para cada consulta de
 * lectura que lanza, obtiene `EXPLAIN (ANALYZE, BUFFERS)` con los parámetros
 * reales. Es la única forma de ver el plan que corre en producción: la misma
 * consulta con constantes escritas a mano se planifica distinto, y una
 * consulta copiada del código deja de parecerse al código en cuanto alguien
 * toca una de las dos copias.
 *
 * Variables: las de perf-bench.ts, más APP_BENCH_SCENARIO (nombre exacto o
 * fragmento) y APP_BENCH_MIN_MS (solo planes que superen ese tiempo; 0 por
 * defecto).
 */
import pg from 'pg';
import { scenarios, discover, closeBench } from './perf-bench-scenarios.js';

const wanted = process.env.APP_BENCH_SCENARIO ?? '';
const minimumMs = Number(process.env.APP_BENCH_MIN_MS ?? 0);
const selected = scenarios.filter((s) => s.name.includes(wanted));
if (!selected.length) {
  console.error(`Ningún escenario contiene «${wanted}». Disponibles:\n${scenarios.map((s) => `  ${s.name}`).join('\n')}`);
  process.exit(1);
}

const original = pg.Client.prototype.query;
let explaining = false;
const plans: Array<{ ms: number; sql: string; plan: string }> = [];

// Cada consulta de lectura se explica en la misma conexión y transacción, con
// sus parámetros reales, antes de ejecutarse de verdad.
(pg.Client.prototype as any).query = async function patched(this: pg.Client, config: any, values?: any, callback?: any) {
  const text = typeof config === 'string' ? config : config?.text;
  const params = Array.isArray(values) ? values : config?.values;
  const readOnly = typeof text === 'string' && /^\s*(SELECT|WITH)\b/i.test(text) && !/pg_stat|set_config|FOR UPDATE|FOR SHARE/i.test(text);
  if (!explaining && readOnly && typeof callback !== 'function') {
    explaining = true;
    try {
      // Un plan lento es justo lo que se quiere ver: sin tope de tiempo aquí.
      await original.call(this, 'SET statement_timeout = 0');
      const explained = await original.call(this, `EXPLAIN (ANALYZE, BUFFERS, COSTS OFF) ${text}`, params);
      const lines = (explained.rows as Array<{ 'QUERY PLAN': string }>).map((r) => r['QUERY PLAN']);
      const time = Number(/Execution Time: ([\d.]+) ms/.exec(lines.at(-1) ?? '')?.[1] ?? 0);
      if (time >= minimumMs) plans.push({ ms: time, sql: text, plan: lines.join('\n') });
    } catch (error) {
      // Una consulta que no se puede explicar (temporal, sin permisos) se deja pasar, pero se dice.
      console.error(`(sin plan: ${(error as Error).message})`);
    } finally {
      explaining = false;
    }
  }
  return original.call(this, config, values, callback);
};

const fixture = await discover();
for (const scenario of selected) {
  plans.length = 0;
  await scenario.run(fixture);
  plans.sort((a, b) => b.ms - a.ms);
  console.log(`\n==================== ${scenario.name} · ${plans.length} consultas ====================`);
  for (const item of plans) {
    console.log(`\n--- ${item.ms.toFixed(1)} ms ---`);
    console.log(item.sql.replace(/\s+/g, ' ').slice(0, 400));
    console.log(item.plan);
  }
}
await closeBench();
