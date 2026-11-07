import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import type { Request, Response } from 'express';
import { allowPermission } from '../src/core/security/auth.middleware.js';
import {
  auditRepository,
  AUDIT_ACCESS_ACTIONS,
  AUDIT_SECURITY_ACTIONS,
  findAuditLogs,
  findTenantUser
} from '../src/modules/audit/audit.repository.js';
import { getUserAuditLogs } from '../src/modules/audit/audit.service.js';
import { auditQuerySchema } from '../src/modules/audit/audit.schemas.js';

const tenantId = '11111111-1111-4111-8111-111111111111';
const userId = '22222222-2222-4222-8222-222222222222';
const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('los filtros de la bitácora admiten toda acción y entidad que el sistema registra', () => {
  const written: Array<{ action: string; entityType: string }> = [];
  const pattern = /\baudit\(\s*[^,]+,\s*[^,]+,\s*[^,]+,\s*'([A-Z0-9_]+)',\s*'([^']+)'/g;
  const sources = readdirSync(path.join(backendRoot, 'src'), { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.ts'));
  for (const file of sources) {
    for (const match of readFileSync(path.join(backendRoot, 'src', file), 'utf8').matchAll(pattern)) {
      written.push({ action: match[1]!, entityType: match[2]! });
    }
  }
  assert.ok(written.length > 100, `eventos encontrados: ${written.length}`);
  for (const expected of ['accounting-period', 'accounting-fiscal-year-close', 'cash-session', 'loan']) {
    assert.ok(written.some((item) => item.entityType === expected), expected);
  }
  assert.ok(written.some((item) => item.action.includes('IR2')), 'hay acciones con dígitos');
  const rejected = written.filter((item) => !auditQuerySchema.safeParse(item).success);
  assert.deepEqual(rejected, []);
  for (const entityType of ['fiscal-ir2-line', 'accounting-period', 'loan_product', '']) {
    assert.equal(auditQuerySchema.parse({ entityType }).entityType, entityType);
  }
  for (const value of ["a'b", 'a b', 'Loan', 'a;b', '<x>', '%', 'a'.repeat(81)]) {
    assert.equal(auditQuerySchema.safeParse({ entityType: value }).success, false, `entidad ${value}`);
  }
  for (const value of ["A'B", 'A B', 'a_b', 'A-B', '%', 'A'.repeat(81)]) {
    assert.equal(auditQuerySchema.safeParse({ action: value }).success, false, `acción ${value}`);
  }
});

test('user audit requires the backend audit.view permission', () => {
  const routeSource = readFileSync(
    path.join(backendRoot, 'src/modules/audit/audit.routes.ts'),
    'utf8'
  );
  assert.match(
    routeSource,
    /'\/users\/:userId\/audit-logs'[\s\S]*allowPermission\('audit\.view'\)/
  );
  const middleware = allowPermission('audit.view');
  let statusCode = 200;
  let continued = false;
  middleware(
    { auth: { permissions: ['team.view'] } } as unknown as Request,
    {
      status(value: number) {
        statusCode = value;
        return this;
      },
      json() { return this; }
    } as unknown as Response,
    () => { continued = true; }
  );
  assert.equal(statusCode, 403);
  assert.equal(continued, false);
});

test('audit pagination and filters remain tenant and actor scoped', async () => {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const responses = [
    { rows: [{ id: 'event-1', result: 'SUCCESS' }], rowCount: 1 },
    { rows: [{ total: 21 }], rowCount: 1 },
    {
      rows: [{
        total: 21,
        last24Hours: 3,
        accessEvents: 2,
        securityEvents: 1,
        internalEvents: 10,
        securitySectionEvents: 5,
        adminEvents: 6,
        systemEvents: 0,
        actions: ['CLIENT_UPDATED'],
        entityTypes: ['client'],
        branches: [{ id: 'branch-1', name: 'Sucursal principal' }]
      }],
      rowCount: 1
    },
    { rows: [{ id: userId, name: 'Usuario', email: 'u@example.com' }], rowCount: 1 },
  ];
  const client = {
    async query(sql: string, params: unknown[]) {
      calls.push({ sql, params });
      return responses[calls.length - 1];
    }
  };

  const response = await findAuditLogs(client as never, tenantId, {
    page: 3,
    limit: 10,
    action: 'CLIENT_UPDATED',
    entityType: 'client',
    result: 'SUCCESS',
    actorId: '',
    search: 'documento',
    from: '2026-07-01T00:00:00.000Z',
    to: '2026-08-01T00:00:00.000Z',
    group: '',
    section: '',
    branchId: ''
  }, userId);

  assert.equal(calls.length, 4);
  assert.match(calls[0].sql, /a\.tenant_id = \$1/);
  assert.match(calls[0].sql, /a\.user_id = NULLIF\(\$4::text, ''\)::uuid/);
  assert.match(calls[0].sql, /ORDER BY a\.created_at DESC, a\.id DESC/);
  assert.match(calls[0].sql, /a\.branch_id = \$9::uuid/);
  assert.match(calls[0].sql, /LIMIT \$15 OFFSET \$16/);
  assert.deepEqual(calls[0].params, [
    tenantId,
    'CLIENT_UPDATED',
    'client',
    userId,
    'documento',
    '2026-07-01T00:00:00.000Z',
    '2026-08-01T00:00:00.000Z',
    'SUCCESS',
    null,
    '',
    '',
    ['INTERNAL', 'ADMIN'],
    null,
    null,
    10,
    20
  ]);
  /*
   * Las secciones permitidas viajan como parámetro y se aplican siempre, no
   * solo cuando se pide una. Sin esto, no elegir sección devolvía todo.
   */
  assert.match(calls[0].sql, /= ANY\(\$12::text\[\]\)/);
  assert.match(calls[2].sql, /WITH visible AS MATERIALIZED/);
  assert.match(calls[2].sql, /json_agg/);
  assert.deepEqual(calls[2].params, [tenantId, userId, null, ['INTERNAL', 'ADMIN'], null, '']);
  assert.deepEqual(response.pagination, {
    page: 3,
    limit: 10,
    total: 21,
    totalPages: 3
  });
  assert.deepEqual(response.options.entityTypes, ['client']);
  assert.deepEqual(response.options.actions, ['CLIENT_UPDATED']);
  assert.deepEqual(response.options.branches, [{ id: 'branch-1', name: 'Sucursal principal' }]);
});

test('tenant member lookup uses both tenantId and internal userId', async () => {
  let capturedSql = '';
  let capturedParams: unknown[] = [];
  const actor = await findTenantUser({
    async query(sql: string, params: unknown[]) {
      capturedSql = sql;
      capturedParams = params;
      return {
        rows: [{ id: userId, name: 'Usuario', email: 'u@example.com' }],
        rowCount: 1
      };
    }
  } as never, tenantId, userId);

  assert.match(capturedSql, /m\.tenant_id = \$1/);
  assert.match(capturedSql, /m\.user_id = \$2/);
  assert.deepEqual(capturedParams, [tenantId, userId]);
  assert.equal(actor.id, userId);
});

test('a foreign-tenant user identifier returns 404 before reading audit events', async () => {
  const originalWithTenant = auditRepository.withTenant.bind(auditRepository);
  let queryCount = 0;
  let statusCode = 200;
  let body: unknown;
  try {
    auditRepository.withTenant = async (_tenantId, work) => work({
      async query() {
        queryCount += 1;
        return { rows: [], rowCount: 0 };
      }
    } as never);
    await getUserAuditLogs(
      {
        params: { userId },
        query: {},
        auth: { tenantId, userId: '33333333-3333-4333-8333-333333333333' }
      } as unknown as Request,
      {
        status(value: number) {
          statusCode = value;
          return this;
        },
        json(value: unknown) {
          body = value;
          return this;
        }
      } as unknown as Response,
      (error?: unknown) => {
        if (error) throw error;
      }
    );
  } finally {
    auditRepository.withTenant = originalWithTenant;
  }

  assert.equal(statusCode, 404);
  assert.equal(queryCount, 1);
  assert.deepEqual(body, {
    code: 'TEAM_MEMBER_NOT_FOUND',
    message: 'El usuario no pertenece a esta empresa.'
  });
});

test('las tarjetas del resumen filtran por la misma lista que las cuenta', async () => {
  const tenantId = randomUUID();
  const calls: { sql: string; params: unknown[] }[] = [];
  const responses = [
    { rows: [], rowCount: 0 },
    { rows: [{ total: 0 }], rowCount: 1 },
    {
      rows: [{ total: 0, last24Hours: 0, accessEvents: 0, securityEvents: 0 }],
      rowCount: 1
    },
    { rows: [], rowCount: 0 },
    { rows: [], rowCount: 0 },
    { rows: [], rowCount: 0 },
    // La sexta consulta lista las sucursales que aparecen en los eventos.
    { rows: [], rowCount: 0 }
  ];
  const client = {
    async query(sql: string, params: unknown[]) {
      calls.push({ sql, params });
      return responses[calls.length - 1];
    }
  };

  await findAuditLogs(client as never, tenantId, {
    page: 1,
    limit: 25,
    action: '',
    entityType: '',
    result: '',
    actorId: '',
    search: '',
    from: '',
    to: '',
    group: 'ACCESS',
    section: '',
    branchId: ''
  });

  // El grupo viaja como parámetro, nunca interpolado desde la petición.
  assert.equal(calls[0].params[9], 'ACCESS');
  assert.match(calls[0].sql, /\$10::text = 'ACCESS'/);

  // La misma lista alimenta el filtro del listado y el conteo de la tarjeta:
  // si divergieran, la cifra no cuadraría con lo que se ve al pulsarla.
  for (const action of AUDIT_ACCESS_ACTIONS) {
    assert.ok(
      calls[0].sql.includes(`'${action}'`),
      `El filtro de accesos debe incluir ${action}.`
    );
    assert.ok(
      calls[2].sql.includes(`'${action}'`),
      `El resumen de accesos debe incluir ${action}.`
    );
  }
  for (const action of AUDIT_SECURITY_ACTIONS) {
    assert.ok(calls[0].sql.includes(`'${action}'`));
    assert.ok(calls[2].sql.includes(`'${action}'`));
  }

  // El resumen no lleva el grupo: las tarjetas conservan su cifra total
  // aunque una de ellas esté aplicada como filtro.
  assert.doesNotMatch(calls[2].sql, /\$10::text/);
});
