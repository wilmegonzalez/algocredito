import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/*
 * El filtro por estado del historial de pagos.
 *
 * Lo que se vigila aquí es que el conteo lleve el mismo filtro que el
 * listado. Cuando se le olvida al conteo, la barra de páginas anuncia páginas
 * que existen para el total pero están vacías al abrirlas, y la persona cree
 * que se perdieron pagos.
 */

const raiz = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const fuente = fs.readFileSync(
  path.join(raiz, 'src/modules/payments/payment-query.service.ts'), 'utf8'
);

test('el estado se acepta solo con los valores que existen', () => {
  assert.match(fuente, /z\.enum\(\['', 'CONFIRMED', 'VOIDED'\]\)/);
  // Un valor inventado no rompe: se ignora y se devuelve el historial entero.
  assert.match(fuente, /\.catch\(''\)/);
});

test('el listado y el conteo filtran por estado con el mismo criterio', () => {
  const filtros = fuente.match(/p\.status::text = \$\d+/g) ?? [];
  assert.equal(
    filtros.length,
    2,
    'el filtro debe estar en la consulta de la página y en la del total'
  );
});

test('el estado viaja como parámetro, nunca interpolado en el SQL', () => {
  assert.doesNotMatch(fuente, /p\.status::text = '\$\{/);
  // Como entrada del arreglo de parámetros, no dentro del texto SQL.
  assert.match(fuente, /^\s+status,?\s*$/m);
});
