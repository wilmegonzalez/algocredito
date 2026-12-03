import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import express from 'express';
import { accountingRouter } from '../src/modules/accounting/accounting.routes.js';
import { accountingCloseRouter } from '../src/modules/accounting-close/accounting-close.routes.js';
import { financialReportingRouter } from '../src/modules/financial-reporting/financial-reporting.routes.js';

test('P0-3: acceso HTTP de consulta no autoriza 55 acciones contables críticas', async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    Object.assign(req, { auth: { userId: randomUUID(), tenantId: randomUUID(),
      roleCode: 'VIEWER', permissions: ['accounting.view', 'payroll.view'] } });
    next();
  });
  app.use('/api', accountingRouter, accountingCloseRouter, financialReportingRouter);
  const id = randomUUID();
  const cases = [
    ['POST', '/bank-statements'], ['POST', `/bank-statements/${id}/matches`],
    ['POST', `/bank-statements/${id}/decisions`],
    ['POST', '/bank-accounts'], ['POST', '/operational-expenses'], ['POST', `/operational-expenses/${id}/bank-payment`],
    ['POST', `/payroll-periods/${id}/bank-payment`], ['POST', '/bank-reconciliations'],
    ['POST', `/bank-reconciliations/${id}/matches`], ['DELETE', `/bank-reconciliations/${id}/matches/${id}`],
    ['POST', `/bank-reconciliations/${id}/close`], ['POST', '/accounts'], ['PATCH', `/accounts/${id}`], ['DELETE', `/accounts/${id}`],
    ['POST', '/settings/initialize'], ['PUT', '/settings'], ['POST', `/periods/${id}/close`], ['POST', `/periods/${id}/reopen`],
    ['POST', `/periods/${id}/soft-close`], ['POST', `/periods/${id}/soft-reopen`], ['POST', '/journal-entries'],
    ['PUT', `/journal-entries/${id}`], ['POST', `/journal-entries/${id}/cancel`],
    ['POST', `/journal-entries/${id}/post`], ['POST', `/journal-entries/${id}/reverse`],
    ['PUT', '/loan-policy'], ['PUT', '/credit-loss-policy'], ['POST', '/loan-accounting/accrual-runs'],
    ['POST', '/loan-accounting/provision-runs'], ['POST', `/loans/${id}/accounting-sync`], ['POST', '/charge-offs'],
    ['POST', `/charge-offs/${id}/approve`], ['POST', `/charge-offs/${id}/reject`], ['PUT', '/mappings'],
    ['PUT', '/account-roles'], ['POST', `/unmapped/${id}/resolve`], ['POST', '/exports'],
    ['PUT', '/year-end/settings'], ['POST', '/year-end/closes'], ['POST', `/year-end/closes/${id}/reverse`],
    ['POST', '/adoptions/integrity'], ['POST', '/adoptions'], ['POST', `/adoptions/${id}/approve`],
    ['POST', `/adoptions/${id}/replay`], ['POST', `/adoptions/${id}/cancel`], ['PUT', '/retention'],
    ['POST', `/entries/${id}/supports`], ['POST', '/financial-reporting/lines'], ['PATCH', `/financial-reporting/lines/${id}`],
    ['POST', '/financial-reporting/mappings'], ['DELETE', `/financial-reporting/mappings/${id}`],
    ['POST', '/financial-reporting/cash-flow-rules'], ['DELETE', `/financial-reporting/cash-flow-rules/${id}`],
    ['POST', '/financial-reporting/cash-equivalents'], ['DELETE', `/financial-reporting/cash-equivalents/${id}`]
  ];
  assert.equal(cases.length, 55);
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    for (const [method, path] of cases) {
      const response = await fetch(`http://127.0.0.1:${address.port}/api/accounting${path}`, {
        method, headers: { 'Content-Type': 'application/json' }, body: '{}'
      });
      assert.equal(response.status, 403, `${method} ${path}`);
      assert.equal((await response.json() as { code: string }).code, 'PERMISSION_DENIED', path);
    }
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
