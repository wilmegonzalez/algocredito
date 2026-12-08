import assert from 'node:assert/strict';
import test from 'node:test';
import { lookupClients, normalizedLookupTerm } from '../src/modules/search/client-lookup.service.js';
import { searchRepository } from '../src/modules/search/search.repository.js';

const request = (permissions: string[], roleCode = 'CUSTOM') =>
  ({ auth: { tenantId: 'synthetic-tenant', userId: 'synthetic-user', roleCode, permissions } } as never);

test('operational lookups accept whole identifiers and name prefixes without wildcards', () => {
  assert.equal(normalizedLookupTerm('CEDULA', '001-1234567-8'), '00112345678');
  assert.equal(normalizedLookupTerm('RNC', '1-01-12345-6'), '101123456');
  assert.equal(normalizedLookupTerm('CEDULA', '001'), null);
  assert.equal(normalizedLookupTerm('RNC', '10%'), null);
  assert.equal(normalizedLookupTerm('LOAN', 'pre-2026-123'), 'PRE-2026-123');
  assert.equal(normalizedLookupTerm('ACCOUNT', '000123456789'), '000123456789');
  assert.equal(normalizedLookupTerm('NAME', 'María  Pérez'), 'maría pérez');
  assert.equal(normalizedLookupTerm('NAME', 'Ana'), null);
  assert.equal(normalizedLookupTerm('NAME', 'Ana_%'), null);
});

test('all branches and the legacy code grant cannot substitute for new explicit grants', async t => {
  const database = t.mock.method(searchRepository, 'withTenant', async () => assert.fail('Permission checks precede SQL'));
  const exact = { type: 'CEDULA', term: '00112345678', purpose: 'FIND', page: 1 } as const;
  for (const permissions of [['branches.view-all'], ['clients.lookup'], ['*'], []]) {
    await assert.rejects(lookupClients(request(permissions), exact), { status: 403 });
  }
  await assert.rejects(lookupClients(request(['clients.lookup.identifiers']), { ...exact, type: 'NAME', term: 'María' }), { status: 403 });
  await assert.rejects(lookupClients(request(['clients.lookup.identifiers', 'branches.view-all']), { ...exact, purpose: 'OPEN_SAVINGS' }), { status: 403 });
  await assert.rejects(lookupClients(request(['clients.lookup.identifiers', 'clients.view', 'accounts.open']), { ...exact, purpose: 'OPEN_SAVINGS' }), { status: 403 });
  await assert.rejects(lookupClients(request(['clients.lookup.identifiers']), { ...exact, page: 2 }), { status: 400 });
  assert.equal(database.mock.callCount(), 0);
});

test('scoped selection accumulates grants and never uses the wider lookup policy', async t => {
  const sql: string[] = [];
  t.mock.method(searchRepository, 'withTenant', async (_tenant, execute) => execute({
    async query(statement: string) {
      sql.push(statement);
      if (statement.includes('client_lookup_budgets')) return { rowCount: 1 };
      return { rows: [{ id: 'synthetic-id', code: 'CLI-2026-012345ABCD', name: 'María', document: 'hidden' }] };
    }
  } as never));
  const lookup = { type: 'RNC', term: '123456789', purpose: 'OPEN_SAVINGS', page: 1 } as const;
  const permissions = ['clients.lookup.identifiers', 'clients.scope.branches', 'accounts.open', 'clients.view'];
  for (const role of ['COLLECTOR', 'RENAMED']) {
    assert.deepEqual(await lookupClients(request(permissions, role), lookup),
      { items: [{ id: 'synthetic-id', code: 'CLI-2026-012345ABCD', name: 'María' }], hasMore: false });
  }
  assert.ok(sql.every(statement => !statement.includes("app.client_scope', 'lookup")));
  assert.ok(sql.some(statement => statement.includes("c.document_type = 'RNC' AND c.normalized_document_number = $2")));
  await assert.rejects(lookupClients(request(permissions.filter(permission => permission !== 'accounts.open')), lookup), { status: 403 });
});

test('lookup caps pagination, redacts private columns and stops when the shared quota is exhausted', async t => {
  let exhausted = false;
  let resultQueries = 0;
  t.mock.method(searchRepository, 'withTenant', async (_tenant, execute) => execute({
    async query(statement: string) {
      if (statement.includes('client_lookup_budgets')) {
        assert.match(statement, /ON CONFLICT \(tenant_id, user_id\) DO UPDATE/);
        return { rowCount: exhausted ? 0 : 1 };
      }
      if (!statement.includes('FROM clients c')) return { rows: [] };
      resultQueries++;
      return { rows: Array.from({ length: 6 }, (_, i) =>
        ({ id: String(i), loanId: 'loan', accountNumber: 'private', name: 'María', code: String(i) })) };
    }
  } as never));
  const actor = request(['clients.lookup.name']);
  const lookup = { type: 'NAME', term: 'María', purpose: 'FIND', page: 1 } as const;
  const first = await lookupClients(actor, lookup);
  assert.equal(first.items.length, 5);
  assert.deepEqual(first.items[0], { name: 'María', code: '0' });
  assert.equal(first.hasMore, true);
  assert.equal((await lookupClients(actor, { ...lookup, page: 3 })).hasMore, false);
  exhausted = true;
  await assert.rejects(lookupClients(actor, lookup), { status: 429 });
  assert.equal(resultQueries, 2);
});
