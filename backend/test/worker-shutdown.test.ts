import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  isShutdownNoise,
  requestWorkerShutdown,
  resetWorkerShutdownForTests,
  workersAreStopping
} from '../src/shared/worker-lifecycle.js';

/**
 * El cierre tiene que detener los bucles que recorren empresas.
 *
 * `clearInterval` impide la próxima pasada, pero no la que ya va por la mitad.
 * Con cientos de empresas, cerrar el pool a mitad del recorrido producía un
 * error por cada empresa restante —«Cannot use a pool after calling end on the
 * pool»— y cada reinicio parecía un incidente grave.
 */
test('el bucle se detiene en cuanto empieza el cierre', () => {
  resetWorkerShutdownForTests();
  const empresas = Array.from({ length: 500 }, (_, i) => `empresa-${i}`);
  const procesadas: string[] = [];

  for (const empresa of empresas) {
    if (workersAreStopping()) break;
    procesadas.push(empresa);
    // El cierre llega mientras el bucle va por la tercera.
    if (procesadas.length === 3) requestWorkerShutdown();
  }

  // Se detiene ahí, no recorre las 497 restantes contra un pool cerrado.
  assert.equal(procesadas.length, 3);
  resetWorkerShutdownForTests();
});

test('un error del pool ya cerrado no se anota como incidente', () => {
  resetWorkerShutdownForTests();
  const error = new Error('Cannot use a pool after calling end on the pool');

  // Fuera del cierre el mismo error sí es real y tiene que verse.
  assert.equal(isShutdownNoise(error), false);

  requestWorkerShutdown();
  assert.equal(isShutdownNoise(error), true);
  // Un error de verdad sigue siendo un error aunque estemos cerrando.
  assert.equal(isShutdownNoise(new Error('column x does not exist')), false);
  resetWorkerShutdownForTests();
});

/**
 * Se buscan por lo que hacen, no por cómo se llaman.
 *
 * La primera versión de esta prueba llevaba una lista de seis archivos escrita
 * a mano, elegidos con un `grep` sobre nombres que contuvieran «worker». El
 * monitor de alertas recorre empresas igual que ellos y no se llama así, se
 * quedó fuera, y el error siguió apareciendo en cada reinicio.
 *
 * Ahora se recorre el código y se marca cualquier archivo que pida la lista de
 * empresas activas. Un archivo nuevo con ese patrón entra solo.
 */
test('todo recorrido por empresas consulta la señal de cierre', () => {
  const raiz = fileURLToPath(new URL('../src/', import.meta.url));
  const pendientes: string[] = [];

  const recorrer = (directorio: string): void => {
    for (const entrada of readdirSync(directorio, { withFileTypes: true })) {
      const ruta = join(directorio, entrada.name);
      if (entrada.isDirectory()) { recorrer(ruta); continue; }
      if (!entrada.name.endsWith('.ts')) continue;
      const fuente = readFileSync(ruta, 'utf8');
      // La firma de un trabajo que recorre empresas: pide las activas, o la
      // lista de identificadores, y las procesa una por una.
      const recorreEmpresas =
        /FROM organizations\s+WHERE is_active/i.test(fuente)
        || /for \(const \w+ of await tenantIds\(\)\)/.test(fuente);
      if (!recorreEmpresas) continue;
      if (!/workersAreStopping\(\)/.test(fuente)) {
        pendientes.push(ruta.slice(raiz.length));
      }
    }
  };
  recorrer(raiz);

  assert.deepEqual(
    pendientes, [],
    'Estos archivos recorren empresas sin mirar si el servidor se está '
    + 'cerrando; al cerrar el pool escribirán un error por cada empresa '
    + `restante: ${pendientes.join(', ')}`
  );
});

test('el apagado avisa a los trabajos antes de cerrar el pool', () => {
  const servidor = readFileSync(new URL('../src/server.ts', import.meta.url), 'utf8');
  assert.match(servidor, /requestWorkerShutdown\(\)/);
  // El aviso va antes que cualquier `stop...Worker`, que solo para el temporizador.
  assert.ok(
    servidor.indexOf('requestWorkerShutdown()')
      < servidor.indexOf('stopPortfolioAgingWorker()'),
    'la señal tiene que encenderse antes de parar los temporizadores'
  );
});
