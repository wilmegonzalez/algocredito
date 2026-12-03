import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { purgeTenant } from './helpers/purge-tenant.js';
import { fakeRequest, seedCashTenant, type CashFixture } from './helpers/cash-fixture.js';

const enabled = process.env.RUN_POSTGRES_TESTS === '1';

/**
 * La ruta real por HTTP, con la petición de Express tal cual (en Express 5
 * `req.query` es un getter sin setter): el resumen responde 200 y con la
 * misma forma que el servicio. Antes reasignaba `req.query` y devolvía 500.
 */
test('PostgreSQL: GET /api/operations/tasks/summary responde 200', { skip: !enabled }, async (t) => {
  const { pool } = await import('../src/core/database/database.js');
  const { default: express } = await import('express');
  const { operationsRouter } = await import('../src/modules/operations/operations.routes.js');
  const { errorHandler } = await import('../src/core/http/error.middleware.js');
  const { runWithBranchContext } = await import('../src/core/database/branch-request-context.js');

  const setup = await pool.connect();
  let fixture: CashFixture;
  try { fixture = await seedCashTenant(setup, { label: 'TareasHttp' }); } finally { setup.release(); }
  t.after(async () => {
    const cleanup = await pool.connect();
    try {
      await purgeTenant(cleanup, fixture.tenantId);
      await cleanup.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [[fixture.ownerId, fixture.officerId, fixture.cashierId]]);
    } finally { cleanup.release(); await pool.end(); }
  });

  const app = express();
  // La autenticación real ya pasó: se inyecta la sesión y el alcance de sucursal como lo haría el middleware.
  app.use((req, _res, next) => {
    const authenticated = fakeRequest(fixture, fixture.ownerId, { role: 'OWNER', permissions: ['*'] }) as any;
    Object.assign(req, { auth: authenticated.auth, branchContext: authenticated.branchContext });
    runWithBranchContext(authenticated.branchContext, () => next());
  });
  app.use('/api', operationsRouter);
  app.use(errorHandler);
  // El cliente de prueba usa IPv4. Vincula el servidor a esa misma interfaz
  // para que el puerto de la petición pertenezca al listener del arnés.
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const port = (server.address() as { port: number }).port;

  const summary = await fetch(`http://127.0.0.1:${port}/api/operations/tasks/summary?filter=URGENT&mine=true`);
  assert.equal(summary.status, 200, await summary.clone().text());
  const body = await summary.json() as Record<string, unknown>;
  assert.deepEqual(Object.keys(body).sort(), ['actionable', 'operationalDate', 'urgent']);
  assert.equal(typeof body['actionable'], 'number');

  const listed = await fetch(`http://127.0.0.1:${port}/api/operations/tasks?filter=ALL&limit=10`);
  assert.equal(listed.status, 200);
  const list = await listed.json() as Record<string, unknown>;
  assert.equal(list['filter'], 'ALL');
  // Una consulta inválida se rechaza en el controlador, no con un 500.
  const invalid = await fetch(`http://127.0.0.1:${port}/api/operations/tasks?limit=1`);
  assert.equal(invalid.status, 400);
});
