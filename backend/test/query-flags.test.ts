import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { workInboxQuerySchema } from '../src/modules/operations/operations.schemas.js';
import { booleanQueryFlag } from '../src/shared/http/query-flags.js';

test('un interruptor de consulta distingue "false" de "true"', () => {
  const bandera = booleanQueryFlag(false);
  assert.equal(bandera.parse('true'), true);
  // Este es el caso que fallaba: `z.coerce.boolean()` hace `Boolean('false')`,
  // que es `true`, y la opción quedaba activada justo cuando se pedía apagada.
  assert.equal(bandera.parse('false'), false);
  assert.equal(bandera.parse('0'), false, '"0" no puede significar verdadero');
  // Lo que no es ninguna de las dos palabras cae al valor por defecto en vez
  // de convertirse en `true` en silencio.
  assert.equal(bandera.parse(undefined), false);
  assert.equal(bandera.parse(''), false);
  assert.equal(bandera.parse('basura'), false);
  assert.equal(booleanQueryFlag(true).parse(undefined), true);
  assert.equal(booleanQueryFlag(true).parse('false'), false);
});

test('«Todo mi alcance» pide el alcance completo, no la cartera propia', () => {
  /*
   * La pantalla «Mis tareas» envía `mine=false` para la pestaña «Todo mi
   * alcance». Leído como `true`, la pestaña devolvía siempre la cartera
   * personal: con nada asignado decía que no había trabajo mientras el panel
   * de inicio contaba cinco tareas.
   */
  assert.equal(workInboxQuerySchema.parse({ mine: 'false' }).mine, false);
  assert.equal(workInboxQuerySchema.parse({ mine: 'true' }).mine, true);
  assert.equal(workInboxQuerySchema.parse({}).mine, false);
});

test('ningún esquema usa z.coerce.boolean sobre parámetros de consulta', () => {
  /*
   * Trinquete. `z.coerce.boolean()` es `Boolean(valor)`, y en una URL todo
   * llega como texto: cualquier cadena no vacía vale `true`. Para eso está
   * `booleanQueryFlag`. Un cuerpo JSON sí puede traer un booleano de verdad,
   * pero mezclar los dos usos es cómo volvió a colarse la última vez.
   */
  const raiz = new URL('../src', import.meta.url).pathname;
  // El propio ayudante nombra la trampa en su comentario para explicarla.
  const EXENTO = 'shared/http/query-flags.ts';
  const infractores: string[] = [];
  const recorrer = (dir: string): void => {
    for (const entrada of readdirSync(dir)) {
      const ruta = join(dir, entrada);
      if (statSync(ruta).isDirectory()) recorrer(ruta);
      else if (ruta.endsWith('.ts') && /z\.coerce\.boolean\s*\(/.test(readFileSync(ruta, 'utf8'))) {
        const relativo = ruta.slice(raiz.length + 1);
        if (relativo !== EXENTO) infractores.push(relativo);
      }
    }
  };
  recorrer(raiz);
  assert.deepEqual(
    infractores,
    [],
    'Usa booleanQueryFlag() en lugar de z.coerce.boolean():\n' + infractores.join('\n')
  );
});
