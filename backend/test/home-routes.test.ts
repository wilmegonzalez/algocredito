import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

/**
 * Toda ruta que ofrece el Inicio —pendientes y acciones rápidas— tiene que
 * llevar a una pantalla registrada, y todo parámetro que manda tiene que
 * leerlo esa pantalla. Un botón «Registrar pago» que abre la lista de pagos
 * sin el formulario es un botón que miente.
 */

const RAIZ = path.resolve(import.meta.dirname, '../../..');
const leer = (relativa: string): string =>
  readFileSync(path.join(RAIZ, relativa), 'utf8');

const SERVICIO = leer('outputs/algocredito-backend/src/modules/dashboard/home.service.ts');
const RUTAS_ANGULAR = leer('outputs/algocredito-frontend/src/app/app.routes.ts');

/** Rutas y consultas tal como salen del servicio: `route: '/x'` y `query: { k: 'v' }`. */
function rutasDelInicio(): { camino: string; claves: string[] }[] {
  const resultado: { camino: string; claves: string[] }[] = [];
  const patron = /route:\s*'([^']+)'(?:,\s*query:\s*\{([^}]*)\})?/g;
  for (const match of SERVICIO.matchAll(patron)) {
    const claves = [...(match[2] ?? '').matchAll(/(\w+):/g)].map((m) => m[1]!);
    resultado.push({ camino: match[1]!, claves });
  }
  // Las llamadas a `push(...)` llevan la ruta y la consulta en posición.
  const pushes = /push\('[A-Z_]+',[^;]*?'(\/[a-z-]+)'(?:,\s*\{([^}]*)\})?\);/g;
  for (const match of SERVICIO.matchAll(pushes)) {
    const claves = [...(match[2] ?? '').matchAll(/(\w+):/g)].map((m) => m[1]!);
    resultado.push({ camino: match[1]!, claves });
  }
  return resultado;
}

const PANTALLAS: Record<string, { archivo: string; parametros: string[] }> = {
  '/prestamos': { archivo: 'outputs/algocredito-frontend/src/app/features/loans/pages/loans.page.ts', parametros: ['estado', 'accion'] },
  '/cobranza': { archivo: 'outputs/algocredito-frontend/src/app/features/collections/pages/collections.page.ts', parametros: ['filtro', 'buscar'] },
  '/caja': { archivo: 'outputs/algocredito-frontend/src/app/features/cash/pages/cash.page.ts', parametros: ['vista', 'sesion', 'diferencia', 'entrega', 'foco'] },
  '/pagos': { archivo: 'outputs/algocredito-frontend/src/app/features/payments/pages/payments.page.ts', parametros: ['accion'] },
  '/clientes': { archivo: 'outputs/algocredito-frontend/src/app/features/customers/pages/clients.page.ts', parametros: ['accion'] },
  '/mis-tareas': { archivo: '', parametros: [] },
  '/reportes': { archivo: '', parametros: [] },
  '/usuarios': { archivo: '', parametros: [] }
};

test('toda ruta del Inicio existe en el enrutador', () => {
  const rutas = rutasDelInicio();
  assert.ok(rutas.length >= 20, `se esperaban rutas del Inicio y se leyeron ${rutas.length}`);
  for (const { camino } of rutas) {
    assert.ok(
      RUTAS_ANGULAR.includes(`path: '${camino.replace(/^\//, '')}'`),
      `el Inicio abre ${camino} y esa ruta no está registrada.`
    );
  }
});

test('todo parámetro que manda el Inicio lo lee su pantalla', () => {
  for (const { camino, claves } of rutasDelInicio()) {
    if (!claves.length) continue;
    const pantalla = PANTALLAS[camino];
    assert.ok(pantalla, `no se sabe qué componente atiende ${camino}.`);
    const fuente = pantalla.archivo ? leer(pantalla.archivo) : '';
    for (const clave of claves) {
      assert.ok(pantalla.parametros.includes(clave), `${camino} recibe «${clave}» y no lo lee.`);
      assert.ok(fuente.includes(`.get('${clave}')`), `${camino} declara leer «${clave}» pero su componente no lo consulta.`);
    }
  }
});

/**
 * Lo mismo para el centro de tareas: cada acción abre una pantalla real y
 * sus parámetros (expediente, sección, búsqueda) los lee esa pantalla.
 */
const TAREAS = leer('outputs/algocredito-backend/src/modules/operations/tasks.service.ts');

function rutasDeTareas(): { camino: string; claves: string[] }[] {
  const resultado: { camino: string; claves: string[] }[] = [];
  const patron = /route:\s*[`']([^`']+)[`'](?:,\s*query:\s*\{([^}]*)\})?/g;
  for (const match of TAREAS.matchAll(patron)) {
    const camino = match[1]!.replace(/\$\{[^}]+\}/g, 'x').split('?')[0]!;
    const claves = [...(match[2] ?? '').matchAll(/(\w+):/g)].map((m) => m[1]!);
    resultado.push({ camino, claves });
  }
  return resultado;
}

test('toda acción del centro de tareas abre una pantalla registrada y sus parámetros se leen', () => {
  const rutas = rutasDeTareas();
  assert.ok(rutas.length >= 15, `se esperaban acciones y se leyeron ${rutas.length}`);
  for (const { camino, claves } of rutas) {
    const base = camino.replace(/^\//, '').split('/');
    const registrado = [
      `path: '${base.join('/')}'`,
      `path: '${base[0]}/:id'`,
      `path: '${base[0]}/:id/${base[2] ?? ''}'`
    ].some((forma) => RUTAS_ANGULAR.includes(forma));
    assert.ok(registrado, `una tarea abre ${camino} y esa ruta no está registrada.`);
    const pantalla = PANTALLAS['/' + base[0]];
    for (const clave of claves) {
      assert.ok(pantalla?.parametros.includes(clave), `${camino} recibe «${clave}» y no lo lee.`);
      assert.ok(leer(pantalla!.archivo).includes(`.get('${clave}')`), `/${base[0]} declara leer «${clave}» pero no lo consulta.`);
    }
  }
});
