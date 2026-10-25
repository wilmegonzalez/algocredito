import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import express from 'express';
import test from 'node:test';
import { accountsRouter } from '../src/modules/accounts/accounts.routes.js';

// Exercise existing HTTP permission guards before any service/database access.
test('configuración de Cuentas: consultar no autoriza cambiar nombres, productos ni cobros', async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    Object.assign(req, { auth: { tenantId: randomUUID(), userId: randomUUID(), roleCode: 'CUSTOM', permissions: ['accounts.view'] } });
    next();
  });
  app.use('/api', accountsRouter);
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    for (const [method, path] of [
      ['PUT', '/accounts/terminology'], ['PUT', '/accounts/autodebit/settings'],
      ['POST', '/accounts/products'], ['POST', `/accounts/products/${randomUUID()}/status`],
      ['POST', '/accounts/enablement/SAVINGS_DEMAND'], ['POST', '/accounts/enablement-documents']
    ]) {
      const response = await fetch(`http://127.0.0.1:${address.port}/api${path}`, {
        method, headers: { 'Content-Type': 'application/json' }, body: '{}'
      });
      assert.equal(response.status, 403, path);
      assert.equal((await response.json() as { code: string }).code, 'PERMISSION_DENIED');
    }
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
