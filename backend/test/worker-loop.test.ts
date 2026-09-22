import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import test from 'node:test';
import {
  currentWorkerContext,
  requestWorkerShutdown,
  resetWorkerShutdownForTests,
  startWorkerLoop,
  workerLoopsHealth
} from '../src/shared/worker-lifecycle.js';

/**
 * El bucle de trabajos en segundo plano.
 *
 * Lo que aquí se comprueba es lo que fallaba en producción: una pasada cuya
 * primera consulta rechazaba (el pool no conseguía conexión) llegaba al
 * proceso como promesa sin capturar; dos pasadas podían solaparse si la
 * anterior duraba más que el intervalo; y el cierre cerraba el pool con una
 * pasada aún recorriendo empresas.
 */

const silence = () => {
  const original = console.error;
  console.error = () => undefined;
  return () => { console.error = original; };
};

test('dos pasadas nunca se solapan aunque una dure más que el intervalo', async () => {
  resetWorkerShutdownForTests();
  let concurrent = 0;
  let maxConcurrent = 0;
  let runs = 0;
  const loop = startWorkerLoop({
    name: 'test-overlap',
    intervalMs: 5,
    run: async () => {
      runs += 1;
      concurrent += 1;
      maxConcurrent = Math.max(maxConcurrent, concurrent);
      await sleep(30);
      concurrent -= 1;
    }
  });
  // Pedir pasadas mientras una está en vuelo no arranca otra.
  await Promise.all([loop.runNow(), loop.runNow(), loop.runNow()]);
  await sleep(80);
  await loop.stop();
  assert.equal(maxConcurrent, 1);
  assert.ok(runs >= 2, `se esperaban al menos dos pasadas, hubo ${runs}`);
});

test('un fallo de la pasada queda capturado y no llega al proceso', async () => {
  resetWorkerShutdownForTests();
  const restore = silence();
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
  process.on('unhandledRejection', onUnhandled);
  try {
    const loop = startWorkerLoop({
      name: 'test-failure',
      intervalMs: 5,
      run: async () => { throw new Error('column x does not exist'); }
    });
    await sleep(40);
    const health = loop.health();
    await loop.stop();
    assert.ok(health.failures >= 1);
    assert.equal(health.lastFailure, 'column x does not exist');
    // Un error que no es de disponibilidad no frena el ritmo.
    assert.ok(health.nextRunInMs === null || health.nextRunInMs <= 5);
    await sleep(10);
    assert.deepEqual(unhandled, []);
  } finally {
    process.off('unhandledRejection', onUnhandled);
    restore();
  }
});

test('si la base no responde, la siguiente pasada espera más, hasta un tope', async () => {
  resetWorkerShutdownForTests();
  const restore = silence();
  try {
    const loop = startWorkerLoop({
      name: 'test-backoff',
      intervalMs: 10,
      maxBackoffMs: 35,
      run: async () => {
        const error = new Error('Connection terminated due to connection timeout');
        throw error;
      }
    });
    await sleep(5);
    // Primera pasada fallida: el intervalo se dobla (20 ms).
    let health = loop.health();
    assert.equal(health.consecutiveFailures, 1);
    assert.ok(health.nextRunInMs !== null && health.nextRunInMs > 10 && health.nextRunInMs <= 20, String(health.nextRunInMs));
    await loop.runNow();
    health = loop.health();
    assert.equal(health.consecutiveFailures, 2);
    // Se dobla otra vez, pero no pasa del tope.
    assert.ok(health.nextRunInMs !== null && health.nextRunInMs > 20 && health.nextRunInMs <= 35, String(health.nextRunInMs));
    await loop.runNow();
    health = loop.health();
    assert.ok(health.nextRunInMs !== null && health.nextRunInMs <= 35, String(health.nextRunInMs));
    await loop.stop();
  } finally {
    restore();
  }
});

test('tras un fallo de disponibilidad, una pasada buena devuelve el ritmo normal', async () => {
  resetWorkerShutdownForTests();
  const restore = silence();
  try {
    let fail = true;
    const loop = startWorkerLoop({
      name: 'test-recover',
      intervalMs: 10,
      run: async () => { if (fail) throw new Error('timeout exceeded when trying to connect'); }
    });
    await sleep(5);
    assert.ok(loop.health().nextRunInMs! > 10);
    fail = false;
    await loop.runNow();
    assert.ok(loop.health().nextRunInMs! <= 10);
    assert.equal(loop.health().consecutiveFailures, 0);
    await loop.stop();
  } finally {
    restore();
  }
});

test('stop() espera a la pasada en vuelo y no arranca ninguna más', async () => {
  resetWorkerShutdownForTests();
  let finished = false;
  let runs = 0;
  const loop = startWorkerLoop({
    name: 'test-stop',
    intervalMs: 5,
    run: async () => {
      runs += 1;
      await sleep(40);
      finished = true;
    }
  });
  await sleep(5);
  assert.equal(loop.health().running, true);
  await loop.stop();
  // Al volver de stop(), la pasada terminó: el pool puede cerrarse.
  assert.equal(finished, true);
  const runsAtStop = runs;
  await sleep(30);
  assert.equal(runs, runsAtStop);
  assert.equal(workerLoopsHealth().some((h) => h.name === 'test-stop'), false);
});

test('durante el cierre del proceso no arranca ninguna pasada', async () => {
  resetWorkerShutdownForTests();
  requestWorkerShutdown();
  try {
    let runs = 0;
    const loop = startWorkerLoop({ name: 'test-shutdown', intervalMs: 5, run: async () => { runs += 1; } });
    await loop.runNow();
    await sleep(20);
    await loop.stop();
    assert.equal(runs, 0);
  } finally {
    resetWorkerShutdownForTests();
  }
});

test('la pasada corre con el nombre del trabajo en su contexto', async () => {
  resetWorkerShutdownForTests();
  let seen: string | undefined;
  const loop = startWorkerLoop({
    name: 'test-context',
    intervalMs: 1000,
    run: async () => { seen = currentWorkerContext()?.worker; }
  });
  await loop.runNow();
  await loop.stop();
  assert.equal(seen, 'test-context');
});
