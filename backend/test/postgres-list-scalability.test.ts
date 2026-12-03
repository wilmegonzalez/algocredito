import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { seedCashTenant, withBranch } from './helpers/cash-fixture.js';
import { purgeAsOwner } from './helpers/owner-cleanup.js';
import { pool, withTenant } from '../src/core/database/database.js';
import { rolePeoplePage, teamMembers, teamRosterPage } from '../src/modules/users/users.repository.js';
import { getTeam } from '../src/modules/users/users.service.js';
import { getDetailedReport, getReportClients } from '../src/modules/reports/reports.service.js';
import type { Request, RequestHandler, Response } from 'express';
import {
  detailedReportData, detailedReportOptions, lookupReportClients
} from '../src/modules/reports/reports.repository.js';

test('PostgreSQL: directorios acotados y orden estable con volumen', {
  skip: process.env.RUN_POSTGRES_TESTS !== '1'
}, async t => {
  const setup = await pool.connect();
  const suffix = randomUUID().slice(0, 8);
  const tenants: string[] = [];
  const users: string[] = [];
  t.after(async () => {
    // Bulk fixture cleanup checks every foreign key for 5,000 clients.
    // Leave application statement deadlines in place for all measured queries.
    const cleanupPool = new pg.Pool({ connectionString: process.env.DATABASE_URL, statement_timeout: 120_000 });
    try {
      await purgeAsOwner(cleanupPool, tenants, users);
    } finally {
      await cleanupPool.end();
      await pool.end();
    }
  });
  const f = await seedCashTenant(setup, { label: 'Volumen' }).finally(() => setup.release());
  tenants.push(f.tenantId);
  users.push(f.ownerId, f.cashierId, f.officerId);
  const roleId = randomUUID();
  const ownerMembershipId = await withTenant(f.tenantId, async c => {
    await c.query(`INSERT INTO roles(id,tenant_id,code,name,permissions)
      VALUES($1,$2,'SYNTHETIC_ROLE','Volumen',ARRAY['clients.view'])`, [roleId, f.tenantId]);
    const batch = await c.query(`WITH accounts AS (
      INSERT INTO users(name,username,email,password_hash)
      SELECT 'Personal sintético', 'volume-' || $3 || '-' || n,
             'volume-' || $3 || '-' || n || '@example.test', 'integration-test'
      FROM generate_series(1,2000) n RETURNING id,username
    ), membership AS (
      INSERT INTO memberships(tenant_id,user_id,role,role_id,is_active)
      SELECT $1,id,'CUSTOM',$2, split_part(username,'-',3)::int % 2 = 0 FROM accounts
    ) SELECT id FROM accounts`, [f.tenantId, roleId, suffix]);
    users.push(...batch.rows.map(row => row.id));
    await c.query(`INSERT INTO clients(tenant_id,first_name,last_name,phone,created_by,status,
      policy_version_id,policy_snapshot)
      SELECT $1,'Volumen sintético','Cliente', '8095550101',$2,'INACTIVE',$3,'{}'::jsonb
      FROM generate_series(1,5000)`, [f.tenantId, f.ownerId, f.policyVersionId]);
    return (await c.query('SELECT id FROM memberships WHERE tenant_id=$1 AND user_id=$2',
      [f.tenantId, f.ownerId])).rows[0].id as string;
  });

  await t.test('2.000 usuarios: páginas estables, búsqueda y estado antes de hidratar', async () => {
    const query = { group: 'MEMBERS', status: 'ACTIVE', search: 'Personal sintético', page: 1 } as const;
    await withTenant(f.tenantId, async c => {
      const start = performance.now();
      const legacy = await teamMembers(c, f.tenantId);
      const legacyMs = performance.now() - start;
      const pageStart = performance.now();
      const first = await rolePeoplePage(c, f.tenantId, roleId, ownerMembershipId, ['*'], query);
      const pageMs = performance.now() - pageStart;
      const second = await rolePeoplePage(c, f.tenantId, roleId, ownerMembershipId, ['*'], { ...query, page: 2 });
      const repeated = await rolePeoplePage(c, f.tenantId, roleId, ownerMembershipId, ['*'], query);
      assert.equal(first.total, 1000);
      assert.equal(first.counts.ASSIGNED, 2000);
      assert.equal(first.items.length, 25);
      assert.deepEqual(first.items, repeated.items);
      assert.ok(second.items.every(row => !first.items.some(prior => prior.id === row.id)));
      assert.ok(first.items.every(row => row.isActive && row.roleId === roleId));
      t.diagnostic(JSON.stringify({ directory: 'users', legacyRows: legacy.length,
        pageRows: first.items.length, legacyBytes: Buffer.byteLength(JSON.stringify(legacy)),
        pageBytes: Buffer.byteLength(JSON.stringify(first)), legacyMs, pageMs }));
      const restricted = await rolePeoplePage(c, f.tenantId, roleId, ownerMembershipId, ['team.manage'],
        { group: 'AVAILABLE', status: 'ALL', search: '', page: 1 });
      assert.equal(restricted.total, 0);
    });
  });

  await t.test('Usuarios: 2.000 personas paginadas, búsqueda, filtros y conteos en el servidor', async () => {
    const page = (query: Partial<Parameters<typeof teamRosterPage>[2]>, tenantId = f.tenantId) =>
      withTenant(tenantId, c => teamRosterPage(c, tenantId, { filter: '', search: '', page: 1, pageSize: 25, ...query }));
    const legacyStart = performance.now();
    const legacy = await withTenant(f.tenantId, c => teamMembers(c, f.tenantId));
    const legacyMs = performance.now() - legacyStart;
    const pageStart = performance.now();
    const first = await page({});
    const pageMs = performance.now() - pageStart;
    assert.equal(first.total, legacy.length);
    assert.equal(first.counts.ALL, legacy.length);
    assert.equal(first.counts.ACTIVE, legacy.filter(row => row.isActive).length);
    assert.equal(first.counts.INACTIVE, legacy.filter(row => !row.isActive).length);
    assert.equal(first.items.length, 25);
    // La fila de la página es la canónica completa, igual que la del censo.
    assert.deepEqual(Object.keys(first.items[0]).sort(), Object.keys(legacy[0]).sort());
    assert.deepEqual((await page({})).items.map(row => row.id), first.items.map(row => row.id));
    const ids: string[] = [];
    for (let n = 1; n <= Math.ceil(legacy.length / 100); n++) ids.push(...(await page({ page: n, pageSize: 100 })).items.map(row => row.id));
    assert.equal(ids.length, legacy.length);
    assert.deepEqual(new Set(ids), new Set(legacy.map(row => row.id)));
    assert.deepEqual((await page({ page: 999 })).items, []);
    const active = await page({ filter: 'ACTIVE', pageSize: 100 });
    assert.equal(active.total, first.counts.ACTIVE);
    assert.ok(active.items.every(row => row.isActive));
    assert.ok((await page({ filter: 'INACTIVE' })).items.every(row => !row.isActive));
    const target = legacy.find(row => row.username.endsWith('-1999'))!;
    assert.equal((await page({ search: 'personal SINTÉTICO' })).total, 2000);
    for (const term of [target.username.toUpperCase(), target.email]) {
      const found = await page({ search: term, pageSize: 100 });
      assert.ok(found.items.some(row => row.id === target.id), term);
      assert.ok(found.items.every(row => [row.name, row.email, row.username].join(' ').toLowerCase()
        .includes(term.toLowerCase())), term);
    }
    assert.equal((await page({ search: 'Volumen' })).total, 2000, 'rol principal');
    assert.equal((await page({ search: 'sin coincidencias en esta empresa' })).total, 0);
    const pendingUser = target.userId;
    await withTenant(f.tenantId, c => c.query('UPDATE users SET must_change_password=true WHERE id=$1', [pendingUser]));
    const pending = await page({ filter: 'PENDING_PASSWORD', pageSize: 100 });
    assert.ok(pending.items.some(row => row.userId === pendingUser));
    assert.ok(pending.items.every(row => row.mustChangePassword));
    const foreign = await page({}, randomUUID());
    assert.equal(foreign.total, 0);
    assert.equal(foreign.counts.ALL, 0);
    t.diagnostic(JSON.stringify({ directory: 'users-roster', legacyRows: legacy.length,
      pageRows: first.items.length, legacyBytes: Buffer.byteLength(JSON.stringify(legacy)),
      pageBytes: Buffer.byteLength(JSON.stringify(first)), legacyMs, pageMs }));
  });

  await t.test('5.000 clientes: nombres paginados y solo la selección en las opciones del reporte', async () => {
    await withBranch(f, () => withTenant(f.tenantId, async c => {
      const scope = { assignedOnly: false, readArchivedClients: false, userId: f.ownerId };
      const start = performance.now();
      const legacy = await detailedReportOptions(c, f.tenantId, {}, scope);
      const legacyMs = performance.now() - start;
      const selectedStart = performance.now();
      const selected = await detailedReportOptions(c, f.tenantId, { clientId: '' }, scope);
      const selectedMs = performance.now() - selectedStart;
      const first = await lookupReportClients(c, f.tenantId, scope, 'Volumen sintético', 1);
      const second = await lookupReportClients(c, f.tenantId, scope, 'Volumen sintético', 2);
      const assigned = await lookupReportClients(c, f.tenantId, { ...scope, assignedOnly: true }, 'Volumen sintético', 1);
      assert.equal(legacy.clients.length, 5000);
      assert.deepEqual(selected.clients, []);
      assert.deepEqual(await detailedReportOptions(c, f.tenantId, {
        products: false, users: false, clientId: '', branches: false
      }, scope), { products: [], users: [], clients: [], branches: [] });
      assert.equal(first.items.length, 25);
      assert.equal(first.hasMore, true);
      assert.ok(second.items.every(row => !first.items.some(prior => prior.id === row.id)));
      assert.deepEqual(assigned.items, []);
      assert.deepEqual((await lookupReportClients(c, randomUUID(), scope, 'Volumen sintético', 1)).items, []);
      const one = await detailedReportOptions(c, f.tenantId, { clientId: first.items[0].id }, scope);
      assert.deepEqual(one.clients, [first.items[0]]);
      t.diagnostic(JSON.stringify({ directory: 'clients', legacyRows: legacy.clients.length,
        selectedRows: selected.clients.length, lookupRows: first.items.length,
        legacyBytes: Buffer.byteLength(JSON.stringify(legacy)),
        selectedBytes: Buffer.byteLength(JSON.stringify(selected)), legacyMs, selectedMs }));
    }));
  });

  await t.test('Préstamos: orden permitido, desempate entre páginas y resultado completo', async () => {
    await withBranch(f, () => withTenant(f.tenantId, async c => {
      await c.query(`INSERT INTO loans(tenant_id,client_id,loan_number,currency,principal,
        annual_interest_rate,installment_count,frequency,planned_first_payment_date,total_interest,
        total_payable,status,created_by,policy_version_id,policy_snapshot,created_at)
        SELECT $1, cliente.id, 'VOLUME-' || n, 'DOP',1000,12,1,'MONTHLY',DATE '2026-12-10',0,
          1000,'DRAFT',$2,$3,'{}'::jsonb,'2026-11-15T12:00:00Z'
        FROM generate_series(1,35) n CROSS JOIN LATERAL
          (SELECT id FROM clients WHERE tenant_id=$1 ORDER BY id LIMIT 1) cliente`,
      [f.tenantId, f.ownerId, f.policyVersionId]);
      const query = { from: '2026-11-01', to: '2026-11-30', operationalDate: '2026-11-30',
        productId: '', clientId: '', status: 'DRAFT', search: 'VOLUME-', branchId: '',
        userId: '', assignedOnly: false, currentUserId: f.ownerId, sortBy: 'loanNumber',
        sortDirection: 'desc' } as const;
      const full = await detailedReportData(c, f.tenantId, query, 'LOANS', 1, null);
      const pages = await Promise.all([1,2,3,4].map(page =>
        detailedReportData(c, f.tenantId, query, 'LOANS', page, 10)));
      assert.equal(full.total, 35);
      assert.deepEqual(pages.flatMap(page => page.rows), full.rows);
      const numbers = full.rows.map(row => row.loanNumber);
      assert.deepEqual(numbers, [...numbers].sort().reverse());
      const tied = { ...query, sortBy: 'clientName' };
      const tiedFull = await detailedReportData(c, f.tenantId, tied, 'LOANS', 1, null);
      const tiedPage = await detailedReportData(c, f.tenantId, tied, 'LOANS', 2, 10);
      assert.deepEqual(tiedPage.rows, tiedFull.rows.slice(10, 20));
    }));
  });

  await t.test('El directorio excluye clientes de otras sucursales y de fuera del alcance', async () => {
    const north = await withBranch(f, () => withTenant(f.tenantId, async c => {
      const row = (await c.query(`INSERT INTO branches(tenant_id, code, name, currency, timezone, status)
        VALUES($1,'VOL_NORTE','Norte','DOP','America/Santo_Domingo','ACTIVE') RETURNING id`, [f.tenantId])).rows[0];
      await c.query(`INSERT INTO clients(tenant_id,first_name,last_name,phone,created_by,status,
        policy_version_id,policy_snapshot,servicing_branch_id)
        VALUES($1,'Fuera del alcance','Sucursal','8095550120',$2,'INACTIVE',$3,'{}'::jsonb,$4)`,
      [f.tenantId, f.ownerId, f.policyVersionId, row.id]);
      return row.id as string;
    }));
    const rls = {
      ...f,
      branchContext: { ...f.branchContext, mode: 'BRANCH' as const, branchId: f.branchId, canViewAll: false, allowedBranchIds: [f.branchId] }
    };
    const scope = { assignedOnly: false, readArchivedClients: false, userId: f.ownerId };
    const query = () => withTenant(f.tenantId, c => lookupReportClients(c, f.tenantId, scope, 'Fuera del alcance', 1));
    assert.ok(north);
    assert.equal((await withBranch(f, query)).items.length, 1);
    assert.deepEqual((await withBranch(rls, query)).items, []);
  });

  await t.test('Los contratos rechazan candidatos no autorizados, rol ajeno y orden inválido', async () => {
    const request = (handler: RequestHandler, query: Request['query'], permissions: string[]) =>
      withBranch(f, () => new Promise((resolve, reject) => {
        const req = { query, params: { reportCode: 'LOANS' }, auth: {
          tenantId: f.tenantId, userId: f.ownerId, membershipId: ownerMembershipId,
          role: 'CUSTOM', permissions
        } } as unknown as Request;
        const response = { json: resolve } as unknown as Response;
        void Promise.resolve(handler(req, response, reject)).catch(reject);
      }));
    await assert.rejects(request(getTeam, { roleId, group: 'AVAILABLE' }, ['team.view']), { status: 403 });
    await assert.rejects(request(getTeam, { roleId: randomUUID() }, ['team.view']), { status: 404 });
    const roster = await request(getTeam, { page: '2', pageSize: '10', search: 'Personal', filter: 'ACTIVE' }, ['team.view']) as { items: unknown[]; page: number; total: number };
    assert.equal(roster.page, 2);
    assert.equal(roster.items.length, 10);
    await assert.rejects(request(getTeam, { page: '1', pageSize: '1000' }, ['team.view']));
    await assert.rejects(request(getTeam, { page: '1', tenantId: randomUUID() }, ['team.view']));
    await assert.rejects(request(getTeam, { page: '1', filter: 'OWNER' }, ['team.view']));
    assert.deepEqual(await request(getTeam, { userId: randomUUID() }, ['team.view']), []);
    const own = await request(getTeam, { userId: f.cashierId }, ['team.view']) as { userId: string }[];
    assert.deepEqual(own.map(row => row.userId), [f.cashierId]);
    await assert.rejects(request(getReportClients, { search: 'Volumen' }, ['reports.view']), { status: 403 });
    await assert.rejects(request(getDetailedReport, { sortBy: 'constructor' }, ['reports.view']), {
      status: 400, code: 'REPORT_SORT_INVALID'
    });
  });
});
