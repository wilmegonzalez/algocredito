import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

/**
 * Cada aviso del panel de trabajo pendiente tiene que abrir su pantalla ya
 * filtrada.
 *
 * El panel dice «2 préstamos aprobados esperan documentos» y al pulsarlo abría
 * la lista completa de préstamos: había que volver a buscar justo lo que el
 * aviso acababa de señalar. El backend sí mandaba el filtro en la URL; lo que
 * faltaba era que la pantalla de destino lo leyera. Y dos rutas apuntaban a
 * sitios que no existen.
 *
 * Esta prueba cruza las tres cosas —ruta declarada, ruta registrada en Angular
 * y parámetro leído por la pantalla— porque el fallo no estaba en ninguna de
 * ellas por separado: estaba en que no coincidían.
 */

const RAIZ = path.resolve(import.meta.dirname, '../../..');
const leer = (relativa: string): string =>
  readFileSync(path.join(RAIZ, relativa), 'utf8');

const SERVICIO = leer('outputs/algocredito-backend/src/modules/operations/operations.service.ts');
const RUTAS_ANGULAR = leer('outputs/algocredito-frontend/src/app/app.routes.ts');

/** Las rutas que el panel ofrece, tal como salen del servicio. */
function rutasDelPanel(): string[] {
  return [...SERVICIO.matchAll(/route:\s*'([^']+)'/g)].map((m) => m[1]!);
}

/**
 * Qué parámetro lee cada pantalla. La clave es el camino; el valor, los
 * parámetros que su componente consulta de verdad en la URL.
 */
const PANTALLAS: Record<string, { archivo: string; parametros: string[] }> = {
  '/prestamos': {
    archivo: 'outputs/algocredito-frontend/src/app/features/loans/pages/loans.page.ts',
    parametros: ['estado']
  },
  '/cobranza': {
    archivo: 'outputs/algocredito-frontend/src/app/features/collections/pages/collections.page.ts',
    parametros: ['filtro']
  },
  '/caja': {
    archivo: 'outputs/algocredito-frontend/src/app/features/cash/pages/cash.page.ts',
    parametros: ['vista']
  },
  '/operaciones': {
    archivo: 'outputs/algocredito-frontend/src/app/features/operations/pages/operations.page.ts',
    parametros: ['vista', 'severidad']
  },
  '/clientes': {
    archivo: 'outputs/algocredito-frontend/src/app/features/customers/pages/clients.page.ts',
    parametros: []
  },
  '/usuarios': { archivo: '', parametros: [] }
};

test('toda ruta del panel existe en el enrutador', () => {
  for (const ruta of rutasDelPanel()) {
    const camino = ruta.split('?')[0]!.replace(/^\//, '');
    assert.ok(
      RUTAS_ANGULAR.includes(`path: '${camino}'`),
      `el panel abre /${camino} y esa ruta no está registrada: el aviso lleva a ninguna parte.`
    );
  }
});

test('todo filtro que el panel manda lo lee su pantalla', () => {
  for (const ruta of rutasDelPanel()) {
    const [camino, consulta] = ruta.split('?');
    if (!consulta) continue;

    const pantalla = PANTALLAS[camino!];
    assert.ok(pantalla, `no se sabe qué componente atiende ${camino}.`);

    const fuente = pantalla.archivo ? leer(pantalla.archivo) : '';
    for (const clave of new URLSearchParams(consulta).keys()) {
      assert.ok(
        pantalla.parametros.includes(clave),
        `${ruta} manda «${clave}» y ${camino} no lo lee: la pantalla se abriría sin filtrar.`
      );
      // Unas pantallas leen del `snapshot` y otras se suscriben a los
      // cambios; lo que importa es que consulten la clave, no cómo.
      assert.ok(
        fuente.includes(`.get('${clave}')`),
        `${camino} declara leer «${clave}» pero su componente no lo consulta.`
      );
    }
  }
});

test('los estados de préstamo que manda el panel existen en la pantalla', () => {
  const filtros = leer(
    'outputs/algocredito-frontend/src/app/features/loans/domain/loans-page.logic.ts'
  );
  for (const ruta of rutasDelPanel()) {
    if (!ruta.startsWith('/prestamos?')) continue;
    const estado = new URLSearchParams(ruta.split('?')[1]).get('estado');
    if (!estado) continue;
    assert.ok(
      filtros.includes(`value: '${estado}'`),
      `el panel filtra préstamos por «${estado}» y la pantalla no ofrece ese estado.`
    );
  }
});

test('las secciones que manda el panel existen en su pantalla', () => {
  const caja = leer('outputs/algocredito-frontend/src/app/features/cash/pages/cash.page.ts');
  const operaciones = leer(
    'outputs/algocredito-frontend/src/app/features/operations/pages/operations.page.ts'
  );
  for (const ruta of rutasDelPanel()) {
    const [camino, consulta] = ruta.split('?');
    if (!consulta) continue;
    const vista = new URLSearchParams(consulta).get('vista');
    if (!vista) continue;
    const fuente = camino === '/caja' ? caja : operaciones;
    assert.ok(
      fuente.includes(`'${vista}'`),
      `el panel abre ${camino} en la sección «${vista}», que esa pantalla no tiene.`
    );
  }
});
