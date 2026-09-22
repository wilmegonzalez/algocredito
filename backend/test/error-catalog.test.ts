import assert from 'node:assert/strict';
import test from 'node:test';

/**
 * Toda guarda de dominio que levanta PostgreSQL llega al cliente como
 * `{ code, message }` legible, nunca como un 500 sin explicación ni como
 * texto crudo de la base. Y el catálogo cubre cada código que las
 * migraciones pueden levantar.
 */

async function handle(error: unknown) {
  const { errorHandler } = await import('../src/core/http/error.middleware.js');
  let statusCode = 0;
  let payload: Record<string, unknown> = {};
  const response = {
    locals: { requestId: 'prueba' },
    setHeader() { /* sin cabeceras */ },
    status(code: number) { statusCode = code; return this; },
    json(body: Record<string, unknown>) { payload = body; return this; }
  };
  errorHandler(error as never, { method: 'POST', originalUrl: '/api/caja' } as never, response as never, (() => undefined) as never);
  return { statusCode, payload };
}

test('una guarda de Caja de PostgreSQL se traduce a un 409 con código y mensaje', async () => {
  const guard = Object.assign(new Error('CASH_TRANSFER_INVALID_TRANSITION'), { code: 'P0001' });
  const { statusCode, payload } = await handle(guard);
  assert.equal(statusCode, 409);
  assert.equal(payload['code'], 'CASH_TRANSFER_INVALID_TRANSITION');
  assert.equal(payload['message'], 'El traslado no admite ese paso en su estado actual.');
  assert.doesNotMatch(String(payload['message']), /P0001|RAISE|_/);
});

test('un código de guarda sin entrada en el catálogo sigue siendo legible y no un 500', async () => {
  const guard = Object.assign(new Error('CASH_SOMETHING_NEW_999'), { code: 'P0001' });
  const { statusCode, payload } = await handle(guard);
  assert.equal(statusCode, 409);
  assert.equal(payload['code'], 'CASH_SOMETHING_NEW_999');
  assert.match(String(payload['message']), /no está permitida/);
});

test('un P0001 que no tiene forma de código no se toma por guarda', async () => {
  const original = console.error;
  console.error = () => undefined;
  try {
    const raw = Object.assign(new Error('division by zero in trigger'), { code: 'P0001' });
    const { statusCode, payload } = await handle(raw);
    assert.equal(statusCode, 500);
    assert.equal(payload['message'], 'Ocurrió un error inesperado.');
  } finally {
    console.error = original;
  }
});

test('el catálogo cubre todo código que las migraciones pueden levantar', async () => {
  const { readdirSync, readFileSync } = await import('node:fs');
  const path = await import('node:path');
  const { DATABASE_GUARD_MESSAGES } = await import('../src/core/http/database-guard-catalog.js');
  const dir = path.resolve(import.meta.dirname, '../../algocredito-database');
  const codes = new Set<string>();
  for (const file of readdirSync(dir)) {
    if (!/^algocredito_upgrade_\d+.*\.sql$/.test(file)) continue;
    for (const match of readFileSync(path.join(dir, file), 'utf8').matchAll(/RAISE EXCEPTION '([A-Z0-9_]+)'/g)) {
      codes.add(match[1]!);
    }
  }
  const missing = [...codes].filter((code) =>
    !code.startsWith('ACCOUNTING_') && !code.startsWith('MIGRATION_') && !(code in DATABASE_GUARD_MESSAGES)
  );
  assert.deepEqual(missing, [], `códigos sin mensaje legible: ${missing.join(', ')}`);
});
