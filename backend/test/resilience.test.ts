import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  isDatabaseUnavailable,
  runTenantTransaction
} from '../src/core/database/connection.js';

const backendRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..'
);
const read = (file: string) =>
  readFileSync(path.join(backendRoot, file), 'utf8');

/** Cliente de prueba que registra las órdenes y falla cuando se le pide. */
function fakeClient(options: {
  failOn?: string;
  failRollback?: boolean;
} = {}) {
  const statements: string[] = [];
  return {
    statements,
    client: {
      async query(sql: string) {
        statements.push(sql.trim().split('\n')[0]!.trim());
        if (options.failRollback && sql.startsWith('ROLLBACK')) {
          throw new Error('Connection terminated unexpectedly');
        }
        if (options.failOn && sql.includes(options.failOn)) {
          throw new Error(`falló en ${options.failOn}`);
        }
        return { rows: [], rowCount: 0 };
      }
    } as never
  };
}

test('distingue "la base no responde" de "esta consulta es inválida"', () => {
  // Reintentar tiene sentido en lo primero y ninguno en lo segundo.
  for (const code of [
    'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT',
    '08006', '08003', '57P01', '53300'
  ]) {
    assert.equal(
      isDatabaseUnavailable({ code }), true, `${code} es indisponibilidad`
    );
  }
  for (const code of ['23505', '23503', '42703', 'P0001', '57014']) {
    assert.equal(
      isDatabaseUnavailable({ code }), false, `${code} es un error de la consulta`
    );
  }
  assert.equal(
    isDatabaseUnavailable({ message: 'timeout exceeded when trying to connect' }),
    true
  );
  assert.equal(isDatabaseUnavailable(null), false);
  assert.equal(isDatabaseUnavailable('cadena suelta'), false);
});

test('un fallo dentro de la transacción la revierte y conserva el motivo', async () => {
  const { client, statements } = fakeClient({ failOn: 'INSERT' });

  await assert.rejects(
    runTenantTransaction(client, '11111111-1111-4111-8111-111111111111',
      async (transaction) => {
        await transaction.query('INSERT INTO clients (id) VALUES (1)');
      }),
    /falló en INSERT/
  );
  assert.ok(statements.includes('BEGIN'));
  assert.ok(statements.includes('ROLLBACK'));
  assert.ok(!statements.includes('COMMIT'));
});

test('si el ROLLBACK también falla, no borra el error verdadero', async () => {
  // Con la conexión ya rota, un ROLLBACK que se deje propagar sustituiría la
  // violación de restricción por un "connection terminated" y se perdería el
  // motivo real del fallo.
  const { client } = fakeClient({ failOn: 'INSERT', failRollback: true });

  await assert.rejects(
    runTenantTransaction(client, '11111111-1111-4111-8111-111111111111',
      async (transaction) => {
        await transaction.query('INSERT INTO clients (id) VALUES (1)');
      }),
    (error: Error) => {
      assert.match(error.message, /falló en INSERT/);
      assert.doesNotMatch(error.message, /Connection terminated/);
      return true;
    }
  );
});

test('el pool escucha sus errores en vez de dejar morir el proceso', () => {
  // `pg` emite `error` en clientes ociosos cuando la base se reinicia o la
  // red corta. En Node, un `error` sin escucha es una excepción no
  // capturada: el servicio entero se caía por un corte de un segundo.
  const connection = read('src/core/database/connection.ts');
  assert.match(connection, /pool\.on\('error'/);
  assert.match(connection, /databaseConnectionHealth/);
  // El cliente roto se descarta en vez de volver al pool a medio camino.
  assert.match(connection, /client\.release\(broken\)/);
});

test('el servidor no muere por una promesa suelta, pero sí se rehace ante un estado dudoso', () => {
  const server = read('src/server.ts');
  assert.match(server, /process\.on\('unhandledRejection'/);
  assert.match(server, /process\.on\('uncaughtException'/);
  // Un rechazo se registra y se sigue; una excepción no capturada deja el
  // proceso en estado desconocido y se cierra de forma ordenada.
  const uncaught = server.slice(server.indexOf("process.on('uncaughtException'"));
  assert.match(uncaught, /shutdown\('uncaughtException'\)/);
});

test('el cierre no espera indefinidamente a las conexiones abiertas', () => {
  // `server.close()` por sí solo espera a las keep-alive del navegador y del
  // proxy, que no se cierran solas: el proceso quedaba vivo para siempre.
  const server = read('src/server.ts');
  assert.match(server, /closeIdleConnections\(\)/);
  assert.match(server, /closeAllConnections\(\)/);
  // La retención corre en el mismo bucle que el resto de trabajos, y el
  // cierre espera a la pasada en vuelo antes de cerrar el pool.
  assert.match(server, /retentionLoop\.stop\(\)/);
  assert.match(server, /await workersStopped/);
});

test('la base caída se responde como indisponibilidad temporal', () => {
  const middleware = read('src/core/http/error.middleware.ts');
  assert.match(middleware, /isDatabaseUnavailable\(error\)/);
  assert.match(middleware, /DATABASE_UNAVAILABLE/);
  assert.match(middleware, /res\.status\(503\)/);
  // `Retry-After` le dice al cliente que puede reintentar.
  assert.match(middleware, /Retry-After/);
  // Nunca se filtra el detalle de PostgreSQL al cliente.
  const unavailableBranch = middleware.slice(
    middleware.indexOf('if (isDatabaseUnavailable(error))'),
    middleware.indexOf("if (pgError.code === '23505')")
  );
  assert.doesNotMatch(unavailableBranch, /pgError\.code\s*\}/);
});

test('los trabajos en segundo plano contienen sus propios fallos', () => {
  // Un error de un ciclo no puede detener el bucle ni tumbar el proceso.
  for (const file of [
    'src/modules/operations/job-worker.service.ts',
    'src/modules/notifications/notification-worker.service.ts',
    'src/modules/operations/alert-monitor.service.ts'
  ]) {
    const worker = read(file);
    assert.match(worker, /catch/, `${file} debe capturar sus errores`);
    // El ciclo lo repite el bucle compartido: sin solapes, con captura de
    // errores y con espera creciente cuando la base no responde.
    assert.match(worker, /startWorkerLoop\(/, `${file} repite su ciclo`);
    assert.doesNotMatch(worker, /setInterval/, `${file} no debe programar su propio intervalo`);
  }
});

test('el middleware responde 503 con Retry-After ante un corte de PostgreSQL', async () => {
  // Se ejercita el manejador de verdad con un error igual al que emite `pg`
  // cuando la base se reinicia, para comprobar la respuesta completa y que
  // no se filtre ningún detalle interno.
  const { errorHandler } = await import('../src/core/http/error.middleware.js');
  const headers: Record<string, string> = {};
  let statusCode = 0;
  let payload: Record<string, unknown> = {};
  const response = {
    locals: { requestId: 'prueba-503' },
    setHeader(name: string, value: string) { headers[name] = value; },
    status(code: number) { statusCode = code; return this; },
    json(body: Record<string, unknown>) { payload = body; return this; }
  };

  const outage = Object.assign(new Error('terminating connection due to administrator command'), {
    code: '57P01'
  });
  errorHandler(
    outage,
    { method: 'GET', originalUrl: '/api/clientes' } as never,
    response as never,
    (() => undefined) as never
  );

  assert.equal(statusCode, 503);
  assert.equal(headers['Retry-After'], '5');
  assert.equal(payload['code'], 'DATABASE_UNAVAILABLE');
  assert.equal(payload['requestId'], 'prueba-503');
  // El mensaje es para una persona: ni código de PostgreSQL ni SQL.
  assert.doesNotMatch(String(payload['message']), /57P01|postgres|connection/i);
});
