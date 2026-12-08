import assert from 'node:assert/strict';
import { once } from 'node:events';
import express from 'express';
import { customersRouter } from '../src/modules/customers/customers.routes.js';
import test from 'node:test';
import { clientDirectoryProjection, resolveClientScope, runWithClientActor } from '../src/core/security/client-access.js';
import { runTenantTransaction } from '../src/core/database/database.js';
import { runWithBranchContext } from '../src/core/database/branch-request-context.js';
import { canExportReport, reportIsAvailable } from '../src/modules/reports/reports.service.js';
import { REPORT_BY_CODE } from '../src/modules/reports/report-catalog.js';

test('scope grants are explicit and institution also needs the all-branches permission', () => {
  assert.equal(resolveClientScope(['clients.view']), 'none');
  assert.equal(resolveClientScope(['clients.lookup']), 'none');
  assert.equal(resolveClientScope(['clients.scope.own']), 'own');
  assert.equal(resolveClientScope(['clients.scope.portfolio', 'clients.scope.own']), 'portfolio');
  assert.equal(resolveClientScope(['clients.scope.branches', 'clients.scope.portfolio']), 'branches');
  assert.equal(resolveClientScope(['clients.scope.institution']), 'none');
  assert.equal(resolveClientScope(['clients.scope.institution', 'branches.view-all']), 'institution');
  assert.equal(resolveClientScope(['clients.scope.legacy', 'portfolio.assigned']), 'portfolio');
  assert.equal(resolveClientScope(['clients.scope.legacy']), 'legacy');
});

test('role names do not change access and export and sensitive projection are separate', () => {
  const report = REPORT_BY_CODE.get('CLIENTS')!;
  const permissions = ['reports.view', 'reports.export', 'clients.view', 'clients.scope.branches'];
  for (const roleCode of ['COLLECTOR', 'CUSTOM_REVIEW']) {
    const actor = { tenantId: 'tenant', userId: 'user', role: 'MEMBER', roleCode, permissions };
    assert.equal(reportIsAvailable(actor, report, false), true);
    assert.equal(canExportReport(actor, report), false);
    assert.equal(canExportReport({ ...actor, permissions: [...permissions, 'clients.export'] }, report), true);
    assert.equal(reportIsAvailable({ ...actor, permissions: permissions.slice(0, 3) }, report, false), false);
  }
  const record = { id: 'a', firstName: 'Ana', documentNumber: 'synthetic', phone: 'synthetic', notes: 'synthetic' };
  assert.deepEqual(clientDirectoryProjection(record, permissions),
    { id: 'a', firstName: 'Ana', documentNumber: null, phone: null, notes: null });
  assert.deepEqual(clientDirectoryProjection(record, [...permissions, 'clients.sensitive.view']), record);
});

test('transactions isolate client actor, authorized branches and permissions across requests', async () => {
  const settings: unknown[][] = [];
  const client = {
    async query(sql: string, values: unknown[]) {
      if (sql.includes('app.client_scope')) settings.push(values.slice(5));
    }
  };
  const branches = { mode: 'BRANCH' as const, branchId: 'branch-a', canViewAll: false,
    allowedBranchIds: ['branch-a'], branches: [] };
  const actor = { tenantId: 'tenant-a', userId: 'actor-a', permissions: ['clients.scope.portfolio'] };
  const run = (tenant: string) => runTenantTransaction(client as never, tenant, async () => undefined);
  await Promise.all([
    runWithClientActor(actor, () => runWithBranchContext(branches, () => run('tenant-a'))),
    runWithClientActor(actor, () => runWithBranchContext(branches, () => run('tenant-b'))),
    runWithClientActor({ ...actor, permissions: [] }, () => runWithBranchContext(branches, () => run('tenant-a')))
  ]);
  assert.deepEqual(settings.sort((a, b) => String(a).localeCompare(String(b))), [
    ['none', 'actor-a', 'branch-a', 'false'],
    ['none', 'actor-a', 'branch-a', 'false'],
    ['portfolio', 'actor-a', 'branch-a', 'false']
  ]);
  await run('tenant-a');
  assert.deepEqual(settings.at(-1), ['', '', '', 'true']);
});

test('limited lookup accepts a complete code and does not return a UUID, detail link or count', async t => {
  const { globalSearch } = await import('../src/modules/search/search.service.js');
  const { searchRepository } = await import('../src/modules/search/search.repository.js');
  const statements: string[] = [];
  t.mock.method(searchRepository, 'withTenant', async (_tenant, work) => work({
    async query(sql: string) {
      statements.push(sql);
      if (sql.includes('INSERT INTO client_lookup_budgets')) return { rows: [], rowCount: 1 };
      return { rows: sql.includes('FROM clients c')
        ? [{ id: 'private-id', code: 'CLI-2026-012345ABCD', name: 'Cliente sintético' }] : [] };
    }
  } as never));
  const req = (q: string, permissions: string[]) => ({
    query: { q }, auth: { tenantId: 'tenant-a', userId: 'actor-a', permissions }
  } as never);

  assert.deepEqual((await globalSearch(req('CLI-2026-01', ['clients.lookup']))).groups, []);
  assert.deepEqual((await globalSearch(req('CLI-2026-012345ABCD', []))).groups, []);
  assert.deepEqual(statements, []);
  const result = await globalSearch(req('CLI-2026-012345ABCD', ['clients.lookup']));
  assert.equal(statements.length, 4);
  assert.match(statements[0]!, /INSERT INTO client_lookup_budgets/);
  assert.match(statements[2]!, /'app\.client_scope', 'lookup', true/);
  assert.match(statements[3]!, /c.client_code = \$2/);
  assert.deepEqual(result.groups, [{
    type: 'CLIENT', label: 'Localización de cliente', total: 0, hasMore: false,
    items: [{ type: 'CLIENT', id: 'CLI-2026-012345ABCD', title: 'Cliente sintético',
      subtitle: 'CLI-2026-012345ABCD', limited: true, url: '', actions: [] }]
  }]);
});

test('customer POST and PATCH require their own effective permission', async () => {
  const app = express();
  let permissions = ['clients.view', 'clients.scope.branches', 'clients.export', 'clients.compliance.view'];
  app.use(express.json());
  app.use((req, _res, next) => {
    Object.assign(req, { auth: { roleCode: 'COMPLIANCE', permissions } });
    next();
  });
  app.use(customersRouter);
  app.use((_error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(400).json({ code: 'INVALID_PAYLOAD' });
  });

  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const create = () => fetch(`http://127.0.0.1:${address.port}/clients`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
    });
    const edit = () => fetch(`http://127.0.0.1:${address.port}/clients/invalid-uuid`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: '{}'
    });
    for (const request of [create, edit]) {
      const response = await request();
      assert.equal(response.status, 403);
      assert.equal((await response.json()).code, 'PERMISSION_DENIED');
    }

    permissions = [...permissions, 'clients.create'];
    const created = await create();
    assert.equal(created.status, 400);
    assert.equal((await created.json()).code, 'INVALID_PAYLOAD');
    const edited = await edit();
    assert.equal(edited.status, 403);
    assert.equal((await edited.json()).code, 'PERMISSION_DENIED');
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
