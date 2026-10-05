import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import express from 'express';
import { loansRouter } from '../src/modules/loans/loans.routes.js';
import { paymentsRouter } from '../src/modules/payments/payments.routes.js';
import { workoutsRouter } from '../src/modules/workouts/workouts.routes.js';
import { financialOperationsRouter } from '../src/modules/financial-operations/financial-operations.routes.js';

test('P0: direct HTTP requests to real loan routes require server-side action permissions', async () => {
  const app = express();
  app.use(express.json());
  // A trusted synthetic session isolates authorization from JWT/DPoP login.
  // The actual production routers and permission middleware remain intact.
  app.use((req, _res, next) => {
    Object.assign(req, { auth: { userId: randomUUID(), tenantId: randomUUID(),
      roleCode: 'VIEWER', permissions: ['loans.view', 'payments.view', 'workouts.view'] } });
    next();
  });
  app.use('/api', loansRouter, paymentsRouter, workoutsRouter, financialOperationsRouter);
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const id = randomUUID();
    const cases = [
      ['POST', '/loans', 'loans.create'],
      ['PATCH', `/loans/${id}`, 'loans.edit'],
      ['POST', `/loans/${id}/review`, 'loans.approve'],
      ['POST', `/loans/${id}/disburse`, 'loans.disburse'],
      ['POST', `/loans/${id}/interest-rate-changes`, 'loans.interest-rate.change'],
      ['POST', '/payments', 'payments.create'],
      ['POST', '/payments/preview', 'payments.create'],
      ['POST', `/payments/${id}/void`, 'payments.void'],
      ['POST', `/loans/${id}/workouts`, 'workouts.create'],
      ['POST', `/workouts/${id}/review`, 'workouts.approve'],
      ['POST', `/workouts/${id}/apply`, 'workouts.apply'],
      ['POST', `/disbursements/${id}/reverse`, 'financial.disbursements.reverse']
    ];
    for (const [method, path, permission] of cases) {
      const response = await fetch(`http://127.0.0.1:${address.port}/api${path}`, {
        method, headers: { 'Content-Type': 'application/json' }, body: '{}'
      });
      assert.equal(response.status, 403, path);
      const body = await response.json() as { code: string; details: { permissions: string[] } };
      assert.equal(body.code, 'PERMISSION_DENIED');
      assert.deepEqual(body.details.permissions, [permission]);
    }
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
