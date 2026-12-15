import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import express, { type NextFunction, type Request, type Response } from 'express';
import pg from 'pg';
import { seedCashTenant, type CashFixture } from './helpers/cash-fixture.js';
import { purgeTenant } from './helpers/purge-tenant.js';
import { insertAssignment } from '../src/modules/business-officers/business-officers.repository.js';
import { runWithClientActor } from '../src/core/security/client-access.js';

/*
 * Barrido de autorización sobre TODAS las rutas reales de la API (se leen de la
 * pila de `apiRouter`, no de una lista): una ruta nueva entra sola.
 *
 *  - Actor sin permisos: nunca debe obtener 2xx, salvo lo propio de su cuenta.
 *  - Otra institución: con identificadores reales ajenos, nunca debe obtener datos.
 *  - Cartera y sucursal: con todos los permisos de negocio pero limitado a su
 *    cartera, no debe leer préstamos ni clientes de otro gestor u otra sucursal.
 *
 * Se sustituye solo `requireAuth` (identidad ya probada en sus propias suites).
 */
const enabled = process.env.RUN_POSTGRES_TESTS === '1';

type Route = { method: string; path: string };

function collect(router: any, out: Route[] = []): Route[] {
  for (const layer of router.stack ?? []) {
    if (layer.route) {
      for (const method of Object.keys(layer.route.methods)) {
        if (layer.route.methods[method]) out.push({ method: method.toUpperCase(), path: layer.route.path });
      }
    } else if (layer.handle?.stack) collect(layer.handle, out);
  }
  return out;
}

export type Actor = { tenantId: string; userId: string; role: 'OWNER' | 'CUSTOM'; permissions: string[];
  membershipId: string; assignedPortfolioScope?: boolean };

test('PostgreSQL: barrido de autorización sobre todas las rutas', { skip: !enabled }, async (t) => {
  const { pool } = await import('../src/core/database/database.js');
  const { apiRouter } = await import('../src/modules/api.routes.js');
  const { PERMISSION_KEYS } = await import('../src/core/security/permissions.js');
  const { activeAuthorizedBranchContext } = await import('../src/modules/branches/branches.repository.js');
  const { withTenant } = await import('../src/core/database/database.js');
  const { errorHandler } = await import('../src/core/http/error.middleware.js');
  const admin = process.env.SECURITY_SWEEP_ADMIN_URL
    ? new pg.Pool({ connectionString: process.env.SECURITY_SWEEP_ADMIN_URL }) : pool;

  const setup = await admin.connect();
  let a!: CashFixture; let b!: CashFixture; let north = '';
  const real: Record<string, string> = {};
  const actors: Record<string, Actor> = {};
  try {
    a = await seedCashTenant(setup, { label: 'Barrido A' });
    b = await seedCashTenant(setup, { label: 'Barrido B' });
    await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [a.tenantId]);
    north = (await setup.query(
      `INSERT INTO branches (tenant_id, code, name, currency, timezone, is_main, status)
       SELECT tenant_id, 'NORTE', 'Norte', currency, timezone, false, 'ACTIVE' FROM branches WHERE id = $1 RETURNING id`,
      [a.branchId])).rows[0].id;
    await setup.query(`INSERT INTO subscriptions(tenant_id,plan_id,status,billing_authority) SELECT $1,id,'ACTIVE','LOCAL_LEGACY' FROM plans WHERE code='ADVANCED'`, [a.tenantId]);
    const memberships = new Map<string, string>((await setup.query(
      'SELECT id, user_id FROM memberships WHERE tenant_id = $1', [a.tenantId])).rows.map((r) => [r.user_id, r.id]));
    for (const officerUserId of [a.officerId, a.cashierId]) {
      await insertAssignment(setup, { tenantId: a.tenantId, officerUserId, reason: 'Fixture del barrido',
        effectiveFrom: null, effectiveUntil: null, assignedBy: a.ownerId });
    }
    const seedLoan = async (key: string, assignedTo: string | null, branch: string) => {
      const clientId = randomUUID(); const loanId = randomUUID();
      await setup.query(
        `INSERT INTO clients (id, tenant_id, client_code, first_name, last_name, phone, status, approval_status,
           created_by, reviewed_by, reviewed_at, assigned_to, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
         VALUES ($1,$2,$3,$4,'Barrido','8095550100','ACTIVE','APPROVED',$5,$5,CURRENT_TIMESTAMP,$6,$7,'{}'::jsonb,$8,$8)`,
        [clientId, a.tenantId, `CLI-${clientId.slice(0, 8)}`, `SWEEP${key}`, a.ownerId, assignedTo, a.policyVersionId, branch]);
      await setup.query(
        `INSERT INTO loans (id, tenant_id, client_id, loan_number, currency, principal, annual_interest_rate,
           installment_count, frequency, planned_first_payment_date, total_interest, total_payable, status,
           created_by, assigned_to, policy_version_id, policy_snapshot, origin_branch_id, servicing_branch_id)
         VALUES ($1,$2,$3,$4,'DOP',100,0,1,'MONTHLY',CURRENT_DATE+30,0,100,'ACTIVE',$5,$6,$7,'{}'::jsonb,$8,$8)`,
        [loanId, a.tenantId, clientId, `SWEEP-${key}`, a.ownerId, assignedTo, a.policyVersionId, branch]);
      real[`client${key}`] = clientId; real[`loan${key}`] = loanId;
    };
    await seedLoan('Theirs', a.cashierId, a.branchId);
    await seedLoan('North', null, north);
    actors.none = { tenantId: a.tenantId, userId: a.officerId, role: 'CUSTOM', permissions: [], membershipId: memberships.get(a.officerId)! };
    actors.portfolio = { tenantId: a.tenantId, userId: a.officerId, role: 'CUSTOM', membershipId: memberships.get(a.officerId)!,
      assignedPortfolioScope: true,
      permissions: [...PERMISSION_KEYS].filter((key) => !['branches.view-all', 'audit.view'].includes(key)
        && !key.endsWith('.view-all') && !key.includes('.all') && !key.startsWith('clients.scope.'))
        .concat('portfolio.assigned', 'clients.scope.portfolio') };
    const bMember = (await setup.query(`SELECT set_config('app.tenant_id', $1, false)`, [b.tenantId]), (await setup.query(
      'SELECT id FROM memberships WHERE tenant_id = $1 AND user_id = $2', [b.tenantId, b.ownerId])).rows[0].id);
    actors.otherTenant = { tenantId: b.tenantId, userId: b.ownerId, role: 'OWNER', permissions: [...PERMISSION_KEYS], membershipId: bMember };
    await setup.query(`INSERT INTO subscriptions(tenant_id,plan_id,status,billing_authority) SELECT $1,id,'ACTIVE','LOCAL_LEGACY' FROM plans WHERE code='ADVANCED'`, [b.tenantId]);
    await setup.query(`SELECT set_config('app.tenant_id', '', false)`);
  } finally { setup.release(); }

  const app = express();
  app.use(express.json({ limit: '100kb' }));
  app.use(async (req: Request, res: Response, next: NextFunction) => {
    const actor = actors[String(req.headers['x-sweep-actor'])]!;
    const auth = { ...actor, sessionId: randomUUID(), authVersion: 1, roleCode: actor.role, roleName: actor.role, roleId: randomUUID(),
      isTenantOwner: actor.role === 'OWNER', email: 'sweep@example.test', requiresPasswordChange: false,
      sessionDurationMinutes: 60, cnf: { jkt: 'x' } };
    Object.assign(req, { auth });
    res.locals.authorizedBranches = await withTenant(actor.tenantId, (client) => activeAuthorizedBranchContext(client, {
      tenantId: actor.tenantId, userId: actor.userId, viewAll: actor.role === 'OWNER' || actor.permissions.includes('branches.view-all')
    }));
    runWithClientActor(auth, next);
  });
  for (const layer of (apiRouter as any).stack) {
    if (layer.handle?.name === 'requireAuth') continue;
    app.use(layer.handle);
  }
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const routes = collect(apiRouter);
  const fill = (path: string, values: { loan: string; client: string }) => path.replace(/:([A-Za-z]+)/g, (_m, name: string, offset: number) => {
    const before = path.slice(0, offset);
    if (/loan/i.test(name) || (name === 'id' && /\/loans?\/$/.test(before))) return values.loan;
    if (/client/i.test(name) || (name === 'id' && /\/clients?\/$/.test(before))) return values.client;
    return randomUUID();
  });
  const hit = async (actor: string, route: Route, url: string) => {
    const response = await fetch(base + url, { method: route.method, headers: { 'x-sweep-actor': actor, 'content-type': 'application/json' },
      ...(route.method === 'GET' ? {} : { body: '{}' }) });
    const text = await response.text().catch(() => '');
    return { actor, method: route.method, path: route.path, status: response.status, code: /"code":"([^"]+)"/.exec(text)?.[1] ?? null, size: text.length, leak: text.includes('SWEEP') };
  };
  const report: Awaited<ReturnType<typeof hit>>[] = [];
  // Lo propio de la cuenta, listas filtradas por permiso y datos públicos: no exigen permiso.
  const open = new Set(['/plans', '/platform/config', '/branches/context', '/operations/pending-work', '/operations/work-inbox',
    '/operations/tasks', '/operations/tasks/summary', '/operations/approvals', '/operations/documents', '/exports', '/me',
    '/dashboard/context', '/me/accounts', '/me/conflict-declaration']);
  // Contabilidad es de empresa: su permiso no se limita a una cartera.
  const companyWide = /^\/accounting\//;
  try {
    await t.test('recorrido', async () => {
      assert.ok(routes.length > 500, `rutas leídas: ${routes.length}`);
      for (const route of routes) {
        report.push(await hit('none', route, fill(route.path, { loan: real.loanTheirs!, client: real.clientTheirs! })));
        if (route.method !== 'GET' && /:(clientId|loanId|id)\b/.test(route.path) && /clients|loans/.test(route.path)) {
          report.push(await hit('portfolio', route, fill(route.path, { loan: real.loanTheirs!, client: real.clientTheirs! })));
        }
        if (route.method === 'GET' && route.path.includes(':')) {
          report.push(await hit('otherTenant', route, fill(route.path, { loan: real.loanTheirs!, client: real.clientTheirs! })));
          report.push(await hit('portfolio', route, fill(route.path, { loan: real.loanTheirs!, client: real.clientTheirs! })));
          report.push(await hit('portfolio', { ...route, path: `${route.path}#norte` }, fill(route.path, { loan: real.loanNorth!, client: real.clientNorth! })));
        }
      }
    });
    await t.test('sin permisos: ninguna ruta de negocio responde 2xx', () => {
      const none = report.filter((row) => row.actor === 'none');
      assert.deepEqual(none.filter((row) => row.status < 300 && !open.has(row.path)).map((row) => `${row.method} ${row.path}`), []);
      assert.ok(none.filter((row) => row.status === 403).length > 600);
    });
    await t.test('otra institución: ningún dato ajeno con identificadores reales', () => {
      assert.deepEqual(report.filter((row) => row.actor === 'otherTenant' && row.leak).map((row) => `${row.method} ${row.path}`), []);
    });
    await t.test('cartera y sucursal: ningún dato de otro gestor u otra sucursal', () => {
      assert.deepEqual(report.filter((row) => row.actor === 'portfolio' && row.leak && !companyWide.test(row.path))
        .map((row) => `${row.method} ${row.path}`), []);
    });
    await t.test('una entrada inválida o inexistente nunca es un error del servidor', () => {
      assert.deepEqual(report.filter((row) => row.status >= 500).map((row) => `${row.actor} ${row.method} ${row.path}`), []);
    });
    await t.test('la matriz de acceso de un miembro real responde', async () => {
      const response = await fetch(`${base}/users/${actors.portfolio!.membershipId}/access-matrix`, { headers: { 'x-sweep-actor': 'portfolio' } });
      assert.equal(response.status, 200, await response.clone().text());
    });
  } finally {
    if (process.env.SECURITY_SWEEP_OUT) writeFileSync(process.env.SECURITY_SWEEP_OUT, JSON.stringify(report, null, 1));
    server.close();
    const cleanup = await admin.connect();
    try {
      for (const fixture of [a, b]) {
        // El recorrido puede inicializar contabilidad, que no se borra: la base es desechable.
        await purgeTenant(cleanup, fixture.tenantId).catch(() => undefined);
      }
    } finally { cleanup.release(); }
    if (admin !== pool) await admin.end();
  }
});
