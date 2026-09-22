import assert from 'node:assert/strict';
import test from 'node:test';
import type { Request, Response } from 'express';
import { errorHandler } from '../src/core/http/error.middleware.js';
import { ERROR_CATALOG_FILE } from './helpers/frontend-catalog.js';

/**
 * Un solapamiento de rangos es un conflicto, no una avería.
 *
 * `operational_function_assignments` tiene una restricción de exclusión que
 * impide dos funciones operativas vigentes a la vez para la misma persona.
 * PostgreSQL la rechaza con `23P01` y el nombre de la restricción
 * —`OPERATIONAL_FUNCTION_OVERLAP_132`—, que es justo el código que la
 * pantalla sabe traducir. Sin este mapeo, nombrar Cajera a quien ya era
 * Oficial de caja respondía 500 «Ocurrió un error inesperado»: la persona no
 * sabía que bastaba con finalizar la función anterior.
 */
function responseFor(error: Record<string, unknown>) {
  let status = 0;
  let body: any;
  const response = {
    locals: {},
    status(value: number) { status = value; return this; },
    json(value: unknown) { body = value; return this; }
  } as unknown as Response;
  errorHandler(error, {} as Request, response, () => undefined);
  return { status, body };
}

test('un solapamiento de rangos responde 409 con el código de la regla', () => {
  const result = responseFor({
    code: '23P01', constraint: 'OPERATIONAL_FUNCTION_OVERLAP_132'
  });
  assert.equal(result.status, 409);
  assert.equal(result.body.code, 'OPERATIONAL_FUNCTION_OVERLAP_132');
  assert.match(result.body.message, /función operativa/i);
  // Sin SQL, sin nombres de tabla, sin rastro técnico.
  assert.doesNotMatch(result.body.message, /23P01|constraint|tsrange|SELECT/i);
});

test('una exclusión sin nombre reconocible sigue siendo un conflicto legible', () => {
  const result = responseFor({ code: '23P01', constraint: 'idx_algo_raro' });
  assert.equal(result.status, 409);
  assert.equal(result.body.code, 'CONFLICTING_RANGE');
  assert.match(result.body.message, /se solapa/i);
});

test('la pantalla conoce el código que ahora sí llega', () => {
  const catalog = ERROR_CATALOG_FILE();
  assert.match(catalog, /OPERATIONAL_FUNCTION_OVERLAP_132/);
});
